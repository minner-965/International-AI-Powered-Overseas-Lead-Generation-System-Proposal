// Online checkouts and provider callbacks (migration 084).
//
// Safety rule: a checkout becomes PAID only through a provider callback whose signature verified (Stripe HMAC,
// Alipay RSA2) AND whose checkout reference, amount, currency and account match the stored row AND whose status
// says paid. The browser coming back from the provider (?billing=success) changes nothing; the page only polls.
// EXPIRED -> PAID is the same verified path (the buyer was charged after SIM's 30-minute marker).
import {effectiveMerchantStatus,fail,merchantUuid} from '../MerchantService.js';
import {paymentView} from './index.js';
import {addMonths,cents} from './money.js';
import {alipayDevice} from './alipay.js';

export const CHECKOUT_MINUTES=32; // Stripe needs at least 30 minutes between creating a session and its expiry.
const REUSE_MARGIN_MINUTES=10;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** PUBLIC_BASE_URL without a trailing slash, or null when it is not an http(s) origin. */
export function publicBaseUrl(env=process.env){
  const raw=String(env.PUBLIC_BASE_URL||'').trim().replace(/\/+$/,'');
  if(!raw)return null;
  try{const url=new URL(raw);return /^https?:$/.test(url.protocol)&&!url.search&&!url.hash?raw:null;}catch{return null;}
}
export const checkoutView=row=>row&&({id:row.id,merchant_id:row.merchant_id,plan_code:row.plan_code,months:Number(row.months),amount:Number(row.amount),
  currency:String(row.currency).trim(),provider:row.provider,status:row.status,created_at:row.created_at,expires_at:row.expires_at,finished_at:row.finished_at,
  failure_code:row.failure_code||null,payment_id:row.payment_id||null,
  ...(row.paid_until!==undefined?{paid_until:row.paid_until}:{}),...(row.company_name!==undefined?{company_name:row.company_name}:{})});

export class CheckoutService{
  constructor({pool,plans,payments,providers,env=process.env,now=()=>new Date(),onPaid=null,logger=console}){
    Object.assign(this,{pool,plans,payments,providers,env,now,onPaid,logger});
  }

  /** Starts (or reuses) a checkout for the signed-in merchant and returns the provider page to open. */
  async start(merchantId,body={},{actor,userAgent=''}={}){
    const id=merchantUuid(merchantId);
    const plan=await this.plans.get(body.plan_code);
    if(!plan||!plan.enabled)throw fail('PAYMENT_PLAN_NOT_FOUND','This plan is not available',404,{field:'plan_code'});
    const code=String(body.provider||'').trim().toUpperCase();
    if(!plan.providers.includes(code))throw fail('PAYMENT_PROVIDER_NOT_ALLOWED','This payment method is not offered for this plan',409,{field:'provider'});
    const provider=this.providers.usable(code);
    if(!provider)throw fail('PAYMENT_PROVIDER_UNAVAILABLE','This payment method is not connected yet',409,{field:'provider'});
    if(code==='ALIPAY'&&plan.currency!=='CNY')throw fail('PAYMENT_PLAN_ALIPAY_CNY_ONLY','Alipay takes CNY prices only',409,{field:'provider'});
    const baseUrl=publicBaseUrl(this.env);
    if(!baseUrl)throw fail('PAYMENT_PUBLIC_URL_MISSING','Online payment is not set up yet (public address missing)',503);
    const device=alipayDevice(body.device,userAgent);
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      // One open checkout per merchant + plan + provider: a double click waits here and reuses the first one.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`sim-checkout:${id}:${plan.code}:${code}`]);
      const merchant=(await client.query('SELECT id,status,trial_ends_at,paid_until FROM leadgen.merchants WHERE id=$1',[id])).rows[0];
      if(!merchant)throw fail('MERCHANT_NOT_FOUND','Merchant not found',404);
      if(effectiveMerchantStatus(merchant,this.now())==='DISABLED')throw fail('MERCHANT_DISABLED','This account is disabled',403);
      let row=(await client.query(`SELECT * FROM leadgen.merchant_payment_checkouts WHERE merchant_id=$1 AND plan_code=$2 AND provider=$3 AND status='CREATED'
        AND months=$4 AND amount=$5 AND currency=$6 AND expires_at>now()+make_interval(mins=>$7) ORDER BY created_at DESC LIMIT 1`,
        [id,plan.code,code,plan.months,plan.amount,plan.currency,REUSE_MARGIN_MINUTES])).rows[0];
      let result=null;
      if(row){
        // Same request again: Stripe answers from its idempotency record, Alipay accepts the same trade number.
        try{result=await provider.createCheckout({checkout:checkoutView(row),plan,baseUrl,device});}
        catch(error){this.logger?.warn?.(`[payments] reusing checkout ${row.id} failed (${error.code||error.message}); starting a new one`);row=null;}
      }
      const reused=Boolean(row);
      if(!row){
        row=(await client.query(`INSERT INTO leadgen.merchant_payment_checkouts(merchant_id,plan_code,months,amount,currency,provider,created_by,expires_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,now()+make_interval(mins=>$8)) RETURNING *`,
          [id,plan.code,plan.months,plan.amount,plan.currency,code,String(actor||'merchant').slice(0,320),CHECKOUT_MINUTES])).rows[0];
        // A provider refusal rolls the new row back: nothing was opened for the buyer.
        result=await provider.createCheckout({checkout:checkoutView(row),plan,baseUrl,device});
      }
      if(!row.external_session_id&&result.external_session_id)
        await client.query('UPDATE leadgen.merchant_payment_checkouts SET external_session_id=$2 WHERE id=$1 AND external_session_id IS NULL',[row.id,result.external_session_id]);
      await client.query('COMMIT');
      return{checkout_id:row.id,url:result.url,provider:code,plan_code:plan.code,amount:Number(row.amount),currency:String(row.currency).trim(),expires_at:row.expires_at,reused};
    }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
  }

  /** CREATED checkouts past expires_at become EXPIRED (run lazily on reads; a late verified payment still counts). */
  async expireStale({merchantId=null,checkoutId=null}={}){
    const result=await this.pool.query(`UPDATE leadgen.merchant_payment_checkouts SET status='EXPIRED',failure_code='TIMEOUT',finished_at=now()
      WHERE status='CREATED' AND expires_at<now() AND ($1::uuid IS NULL OR merchant_id=$1) AND ($2::uuid IS NULL OR id=$2)`,[merchantId,checkoutId]);
    return result.rowCount;
  }

  /** One checkout for polling; a merchant only sees its own (others answer 404). */
  async get(checkoutId,merchantId=null){
    const id=String(checkoutId||'').trim();
    if(!UUID.test(id))throw fail('PAYMENT_CHECKOUT_NOT_FOUND','Checkout not found',404);
    await this.expireStale({checkoutId:id});
    const row=(await this.pool.query(`SELECT c.*,p.paid_until FROM leadgen.merchant_payment_checkouts c LEFT JOIN leadgen.merchant_payments p ON p.id=c.payment_id
      WHERE c.id=$1 AND ($2::uuid IS NULL OR c.merchant_id=$2)`,[id,merchantId])).rows[0];
    if(!row)throw fail('PAYMENT_CHECKOUT_NOT_FOUND','Checkout not found',404);
    return{checkout:checkoutView(row)};
  }

  /** What the merchant's billing card shows. */
  async overview(merchantId){
    const id=merchantUuid(merchantId);
    await this.expireStale({merchantId:id});
    const [merchant,plans,payments,checkouts]=await Promise.all([
      this.pool.query('SELECT id,status,trial_ends_at,paid_until FROM leadgen.merchants WHERE id=$1',[id]).then(r=>r.rows[0]),
      this.plans.list({enabledOnly:true}),
      this.pool.query('SELECT * FROM leadgen.merchant_payments WHERE merchant_id=$1 ORDER BY paid_at DESC,created_at DESC LIMIT 20',[id]).then(r=>r.rows.map(paymentView)),
      this.pool.query('SELECT * FROM leadgen.merchant_payment_checkouts WHERE merchant_id=$1 ORDER BY created_at DESC LIMIT 20',[id]).then(r=>r.rows.map(checkoutView))]);
    if(!merchant)throw fail('MERCHANT_NOT_FOUND','Merchant not found',404);
    const ready=Boolean(publicBaseUrl(this.env));
    const connected=this.providers.status().filter(item=>item.connected).map(item=>item.code);
    const offered=plans.map(plan=>({...plan,available_providers:ready?plan.providers.filter(code=>connected.includes(code)&&(code!=='ALIPAY'||plan.currency==='CNY')):[]}))
      .map(({updated_by,...plan})=>plan);
    return{merchant:{status:effectiveMerchantStatus(merchant,this.now()),trial_ends_at:merchant.trial_ends_at,paid_until:merchant.paid_until},
      online_available:offered.some(plan=>plan.available_providers.length>0),
      providers:this.providers.status().map(item=>({code:item.code,connected:ready&&item.connected})),
      plans:offered,payments,checkouts};
  }

  /** Administrator: recent checkouts (optionally one merchant) and recent callbacks. */
  async adminList({merchantId=null,limit=50}={}){
    const id=merchantId?merchantUuid(merchantId):null;
    await this.expireStale({merchantId:id});
    const [checkouts,events]=await Promise.all([
      this.pool.query(`SELECT c.*,m.company_name,p.paid_until FROM leadgen.merchant_payment_checkouts c JOIN leadgen.merchants m ON m.id=c.merchant_id
        LEFT JOIN leadgen.merchant_payments p ON p.id=c.payment_id WHERE ($1::uuid IS NULL OR c.merchant_id=$1) ORDER BY c.created_at DESC LIMIT $2`,[id,Math.min(200,Math.max(1,Number(limit)||50))]).then(r=>r.rows.map(checkoutView)),
      this.pool.query(`SELECT e.provider,e.event_type,e.outcome,e.checkout_id,e.detail->>'reason' AS reason,e.received_at FROM leadgen.payment_webhook_events e
        LEFT JOIN leadgen.merchant_payment_checkouts c ON c.id=e.checkout_id WHERE ($1::uuid IS NULL OR c.merchant_id=$1) ORDER BY e.received_at DESC LIMIT 20`,[id]).then(r=>r.rows)]);
    return{checkouts,webhook_events:events};
  }

  /**
   * A provider callback. Returns {notFound} for an unconfigured provider, {ok:false,outcome:'REJECTED'} when the
   * signature cannot be trusted (nothing is stored), otherwise {ok:true,outcome} after one transaction.
   */
  async handleWebhook(name,{headers={},rawBody=null}={}){
    const provider=this.providers.usable(name);
    if(!provider)return{notFound:true};
    let parsed;
    try{parsed=await provider.verifyWebhook({headers,rawBody});}
    catch(error){
      if(error.code!=='PAYMENT_WEBHOOK_INVALID')throw error;
      // Not stored: an unverified body could carry a real event id and block the genuine delivery later.
      this.logger?.warn?.(`[payments] ${provider.code} callback rejected: ${error.reason||'INVALID'}`);
      return{provider,ok:false,outcome:'REJECTED',reason:error.reason||'INVALID'};
    }
    const result=await this.applyCallback(provider,parsed);
    if(result.paid&&typeof this.onPaid==='function'){
      try{await this.onPaid(result.paid);}catch(error){this.logger?.error?.(`[payments] onPaid hook failed: ${error?.message||error}`);}
    }
    return{provider,ok:true,outcome:result.outcome,reason:result.reason||null};
  }

  async applyCallback(provider,parsed){
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      if((await client.query('SELECT 1 FROM leadgen.payment_webhook_events WHERE provider=$1 AND event_id=$2',[provider.code,parsed.event_id])).rowCount){
        await client.query('ROLLBACK');return{outcome:'DUPLICATE'};
      }
      const row=parsed.checkout_id?(await client.query('SELECT * FROM leadgen.merchant_payment_checkouts WHERE id=$1 FOR UPDATE',[parsed.checkout_id])).rows[0]:null;
      let outcome='IGNORED',reason=null,paid=null;
      if(!row){if(parsed.kind!=='IGNORE'){outcome='REJECTED';reason='UNKNOWN_CHECKOUT';}}
      else if(row.provider!==provider.code){outcome='REJECTED';reason='PROVIDER_MISMATCH';}
      else if(parsed.problem){outcome='REJECTED';reason=parsed.problem;}
      else if(parsed.kind==='IGNORE')reason='NOT_PAID';
      else if(row.external_session_id&&parsed.external_session_id&&row.external_session_id!==parsed.external_session_id){outcome='MISMATCH';reason='SESSION_MISMATCH';}
      else if(parsed.kind==='PAID'){
        if(row.status==='PAID')reason='ALREADY_PAID';
        else if(parsed.amount_cents===null||parsed.amount_cents!==cents(row.amount)){outcome='MISMATCH';reason='AMOUNT_MISMATCH';}
        else if(parsed.currency!==String(row.currency).trim()){outcome='MISMATCH';reason='CURRENCY_MISMATCH';}
        else if(!['CREATED','EXPIRED'].includes(row.status)){outcome='MISMATCH';reason=`CHECKOUT_${row.status}`;}
        else{
          const recorded=await this.recordPaid(client,provider,row,parsed);
          if(recorded.duplicate){outcome='MISMATCH';reason='DUPLICATE_REFERENCE';}
          else{outcome='RECORDED';paid=recorded;}
        }
      }else if(row.status==='CREATED'){
        await client.query(`UPDATE leadgen.merchant_payment_checkouts SET status=$2,failure_code=$3,finished_at=now() WHERE id=$1`,
          [row.id,parsed.kind,String(parsed.event_type).slice(0,80)]);
        outcome='RECORDED';
      }else reason=`CHECKOUT_${row.status}`;
      const detail={reason,kind:parsed.kind,amount_cents:parsed.amount_cents,currency:parsed.currency,
        external_payment_id:parsed.external_payment_id,...(parsed.detail||{})};
      const inserted=await client.query(`INSERT INTO leadgen.payment_webhook_events(provider,event_id,event_type,checkout_id,outcome,detail)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(provider,event_id) DO NOTHING RETURNING id`,
        [provider.code,parsed.event_id,parsed.event_type||null,row?.id||null,outcome,JSON.stringify(detail)]);
      if(!inserted.rowCount){await client.query('ROLLBACK');return{outcome:'DUPLICATE'};}
      await client.query('COMMIT');
      if(outcome==='MISMATCH'||outcome==='REJECTED')this.logger?.warn?.(`[payments] ${provider.code} callback ${outcome}: ${reason}`);
      return{outcome,reason,paid};
    }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
  }

  /** Inside the callback transaction: payment row, merchant paid period extended by the plan's months, checkout PAID. */
  async recordPaid(client,provider,row,parsed){
    const merchant=(await client.query('SELECT paid_until FROM leadgen.merchants WHERE id=$1 FOR UPDATE',[row.merchant_id])).rows[0];
    const now=this.now();
    const current=merchant?.paid_until?new Date(merchant.paid_until):null;
    const base=current&&current.getTime()>now.getTime()?current:now;
    const until=addMonths(base,Number(row.months)).toISOString().slice(0,10);
    let recorded;
    try{
      recorded=await this.payments.record(row.merchant_id,{amount:Number(row.amount),currency:String(row.currency).trim(),method:provider.code,paid_until:until,
        external_reference:parsed.external_payment_id||`checkout:${row.id}`,note:`${row.plan_code} · ${row.months} 个月 / months`},
        `payment:${provider.name}`,{provider:provider.code,client,keepDisabled:true,maxYears:10});
    }catch(error){if(error.code==='PAYMENT_DUPLICATE')return{duplicate:true};throw error;}
    const updated=(await client.query(`UPDATE leadgen.merchant_payment_checkouts SET status='PAID',payment_id=$2,external_payment_id=coalesce($3,external_payment_id),
      external_session_id=coalesce(external_session_id,$4),failure_code=NULL,finished_at=now() WHERE id=$1 RETURNING *`,
      [row.id,recorded.payment.id,parsed.external_payment_id,parsed.external_session_id])).rows[0];
    return{merchant_id:row.merchant_id,payment:recorded.payment,checkout:checkoutView({...updated,paid_until:recorded.payment.paid_until}),merchant:recorded.merchant};
  }
}

