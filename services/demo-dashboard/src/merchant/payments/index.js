// Merchant payments (migration 082) and online payment (migration 084). SIM records payments by hand, or a
// verified provider callback records one (checkouts.js); recording one marks the merchant paid (ACTIVE) until
// the chosen day, never shortening an existing paid period.
// Providers: PAYMENT_PROVIDERS=stripe,alipay (the older single PAYMENT_PROVIDER still works). A listed provider
// counts as connected only when all its keys are set; otherwise it cannot start checkouts and its webhook
// route answers 404.
import {fail,merchantUuid} from '../MerchantService.js';
import {PaymentProvider} from './provider.js';
import {StripeProvider} from './stripe.js';
import {AlipayProvider} from './alipay.js';

export {PaymentProvider};
export const PAYMENT_METHODS=Object.freeze(['MANUAL','BANK','ALIPAY','WECHAT','STRIPE','OTHER']);
export const ONLINE_PROVIDERS=Object.freeze(['STRIPE','ALIPAY']);
const DAY=86_400_000;

const FACTORIES=Object.freeze({stripe:(env,deps)=>new StripeProvider(env,deps),alipay:(env,deps)=>new AlipayProvider(env,deps)});
/** Provider names listed in PAYMENT_PROVIDERS (or the older PAYMENT_PROVIDER), known ones only, in order. */
export function listedProviderNames(env=process.env){
  const raw=String(env.PAYMENT_PROVIDERS??'').trim()||String(env.PAYMENT_PROVIDER??'').trim();
  return [...new Set(raw.split(',').map(part=>part.trim().toLowerCase()).filter(name=>FACTORIES[name]))];
}
/** Every known provider with whether it is listed and connected (missing setting names, never values). */
export function paymentProvidersFrom(env=process.env,deps={}){
  const listed=listedProviderNames(env);
  const all=Object.keys(FACTORIES).map(name=>{const provider=FACTORIES[name](env,deps);provider.listed=listed.includes(name);return provider;});
  return{
    all,
    get:name=>all.find(provider=>provider.name===String(name||'').toLowerCase()||provider.code===String(name||'').toUpperCase())||null,
    /** Listed and connected: may start checkouts and receive callbacks. */
    usable:name=>{const provider=all.find(item=>item.code===String(name||'').toUpperCase()||item.name===String(name||'').toLowerCase());return provider?.listed&&provider.connected?provider:null;},
    status:()=>all.map(provider=>({code:provider.code,listed:provider.listed,connected:provider.listed&&provider.connected,missing:provider.missing}))
  };
}
/** The first configured provider, or null when none is listed (kept for the 082 callers and tests). */
export function paymentProviderFrom(env=process.env,deps={}){
  const [name]=listedProviderNames(env);
  return name?FACTORIES[name](env,deps):null;
}

/** Validated payment fields; paid_until is a calendar day (end of that day, UTC) not in the past. */
export function paymentInput(body={},now=new Date(),{maxYears=5}={}){
  const amount=Number(body.amount);
  if(!Number.isFinite(amount)||amount<=0||amount>=1e10)throw fail('PAYMENT_AMOUNT_INVALID','Amount must be a positive number',422,{field:'amount'});
  const currency=String(body.currency||'').trim().toUpperCase();
  if(!/^[A-Z]{3}$/.test(currency))throw fail('PAYMENT_CURRENCY_INVALID','Currency must be a 3-letter code such as CNY',422,{field:'currency'});
  const method=String(body.method||'MANUAL').trim().toUpperCase();
  if(!PAYMENT_METHODS.includes(method))throw fail('PAYMENT_METHOD_INVALID','Unsupported payment method',422,{field:'method'});
  const day=String(body.paid_until||'').slice(0,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||Number.isNaN(Date.parse(day)))throw fail('PAYMENT_PAID_UNTIL_INVALID','Choose the date the payment covers until',422,{field:'paid_until'});
  const paidUntil=new Date(`${day}T23:59:59.000Z`);
  if(paidUntil.getTime()<now.getTime()||paidUntil.getTime()>now.getTime()+maxYears*366*DAY)
    throw fail('PAYMENT_PAID_UNTIL_INVALID','The covered date must be today or later, within five years',422,{field:'paid_until'});
  const text=(value,max,field)=>{const t=String(value??'').trim();if(!t)return null;if(t.length>max)throw fail('PAYMENT_TEXT_TOO_LONG',`${field} is too long`,422,{field});return t;};
  return{amount:Math.round(amount*100)/100,currency,method,paid_until:paidUntil.toISOString(),
    external_reference:text(body.external_reference,200,'external_reference'),note:text(body.note,500,'note')};
}

export class MerchantPaymentService{
  constructor({pool,now=()=>new Date()}){Object.assign(this,{pool,now});}

  /**
   * Records the payment and marks the merchant paid in one transaction.
   * Options: provider (MANUAL by default); client = an open transaction to run inside (the caller commits);
   * keepDisabled = a DISABLED merchant stays disabled (online callbacks); maxYears = furthest covered date.
   */
  async record(merchantId,body={},actor,{provider='MANUAL',client:outer=null,keepDisabled=false,maxYears=5}={}){
    const id=merchantUuid(merchantId);
    const input=paymentInput(body,this.now(),{maxYears});
    const client=outer||await this.pool.connect();
    try{
      if(!outer)await client.query('BEGIN');
      const merchant=(await client.query('SELECT id,status,paid_until FROM leadgen.merchants WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if(!merchant)throw fail('MERCHANT_NOT_FOUND','Merchant not found',404);
      if(input.external_reference&&(await client.query('SELECT 1 FROM leadgen.merchant_payments WHERE provider=$1 AND external_reference=$2',[provider,input.external_reference])).rowCount)
        throw fail('PAYMENT_DUPLICATE','This payment reference is already recorded',409,{field:'external_reference'});
      const payment=(await client.query(`INSERT INTO leadgen.merchant_payments(merchant_id,amount,currency,method,provider,external_reference,paid_until,note,recorded_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [id,input.amount,input.currency,input.method,provider,input.external_reference,input.paid_until,input.note,actor])).rows[0];
      // Same effect as "mark paid" on the merchants page (status ACTIVE, paid_until), never shortening a later date.
      const updated=(await client.query(`UPDATE leadgen.merchants SET status=CASE WHEN $3 AND status='DISABLED' THEN status ELSE 'ACTIVE' END,
        paid_until=greatest(coalesce(paid_until,$2::timestamptz),$2::timestamptz),updated_at=now()
        WHERE id=$1 RETURNING id,status,paid_until`,[id,input.paid_until,keepDisabled===true])).rows[0];
      if(!outer)await client.query('COMMIT');
      return{payment:paymentView(payment),merchant:updated};
    }catch(error){if(!outer)await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{if(!outer)client.release();}
  }

  async list(merchantId){
    const id=merchantUuid(merchantId);
    const rows=(await this.pool.query('SELECT * FROM leadgen.merchant_payments WHERE merchant_id=$1 ORDER BY paid_at DESC,created_at DESC LIMIT 100',[id])).rows;
    return{items:rows.map(paymentView)};
  }
}
export const paymentView=row=>({id:row.id,merchant_id:row.merchant_id,amount:Number(row.amount),currency:row.currency,method:row.method,provider:row.provider,
  external_reference:row.external_reference,paid_at:row.paid_at,paid_until:row.paid_until,note:row.note,recorded_by:row.recorded_by});
