// Online payment (migration 084) over real HTTP against a throwaway PostgreSQL database: plans and their history,
// checkouts (provider doubles, zero network), signed callbacks with the exact raw body, and the safety rule that only
// a verified, matching, paid callback records a payment.
//   MERCHANT_TEST_ADMIN_URL=postgresql://postgres@127.0.0.1:55432/postgres
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readdir,readFile} from 'node:fs/promises';
import express from 'express';
import pg from 'pg';
import {MerchantService} from '../src/merchant/MerchantService.js';
import {createSessionMiddleware,createWorkspaceGate} from '../src/merchant/auth.js';
import {createMerchantRouter} from '../src/merchant/router.js';
import {stripeSignature} from '../src/merchant/payments/stripe.js';
import {alipaySign,alipaySignContent,outTradeNo} from '../src/merchant/payments/alipay.js';
import {addMonths} from '../src/merchant/payments/money.js';

const adminUrl=process.env.MERCHANT_TEST_ADMIN_URL||process.env.GLOBAL_MARKETS_TEST_ADMIN_URL||process.env.CRM_PIPELINE_TEST_ADMIN_URL||'';
const migrations=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../database/migrations');

async function withDatabase(run){
  const name=`payments_it_${crypto.randomBytes(4).toString('hex')}`;
  const admin=new pg.Client({connectionString:adminUrl});await admin.connect();
  try{await admin.query(`CREATE DATABASE ${name}`);}finally{await admin.end();}
  const url=new URL(adminUrl);url.pathname=`/${name}`;
  const pool=new pg.Pool({connectionString:url.toString(),max:12});
  // The forced DROP at cleanup can reach a client that is still closing; that notice is not a test failure.
  pool.on('error',()=>{});
  try{
    for(const file of (await readdir(migrations)).filter(file=>/^\d{3}_.*\.sql$/.test(file)).sort())
      await pool.query(await readFile(path.join(migrations,file),'utf8'));
    return await run(pool);
  }finally{
    await pool.end();
    const cleanup=new pg.Client({connectionString:adminUrl});await cleanup.connect();
    try{await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);}finally{await cleanup.end();}
  }
}
/** The same middleware order as src/server.js: raw body for payment callbacks before express.json. */
async function serve(pool,env,options={}){
  const merchants=new MerchantService({pool,env});
  const app=express();
  app.use('/api/webhooks/payments',express.raw({type:()=>true,limit:'1mb'}));
  app.use(express.json());
  app.use('/api',createSessionMiddleware({pool,env}));
  app.use(createWorkspaceGate({merchants,env,pool}));
  app.use(createMerchantRouter({merchants,env,...options}));
  app.use((error,_req,res,_next)=>res.status(Number(error.status)||500).json({code:error.code,error:error.message}));
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  return{merchants,server,base:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(resolve=>server.close(resolve))};
}
function client(base,{userAgent}={}){
  let cookie='';
  const call=async(method,url,body)=>{
    const response=await fetch(base+url,{method,headers:{'content-type':'application/json',...(cookie?{cookie}:{}),...(userAgent?{'user-agent':userAgent}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    const set=response.headers.get('set-cookie');if(set)cookie=set.split(';')[0];
    let json=null;try{json=await response.json();}catch{}
    return{status:response.status,body:json};
  };
  call.cookie=()=>cookie;call.useCookie=value=>{cookie=value;};
  return call;
}
const post=async(base,url,body,headers)=>{
  const response=await fetch(base+url,{method:'POST',headers,body});
  return{status:response.status,text:await response.text(),type:response.headers.get('content-type')||''};
};

const STRIPE_WEBHOOK_SECRET='whsec_integration_test';
const alipayKeys=crypto.generateKeyPairSync('rsa',{modulusLength:2048}),appKeys=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const ALIPAY_APP_ID='2021000000000077';

test('online payment: plans, checkouts, verified callbacks only, once per event, months added, scoped reads',{skip:!adminUrl},async()=>{
  await withDatabase(async pool=>{
    const env={AUTH_REQUIRED:'true',ADMIN_2FA_REQUIRED:'false',SESSION_SECRET:'test-session-secret',MERCHANT_SECRET_KEY:crypto.randomBytes(32).toString('hex'),
      PAYMENT_PROVIDERS:'stripe,alipay',PUBLIC_BASE_URL:'https://sim.example/',STRIPE_SECRET_KEY:'sk_test_integration',STRIPE_WEBHOOK_SECRET,
      ALIPAY_APP_ID,ALIPAY_PRIVATE_KEY:appKeys.privateKey.export({type:'pkcs8',format:'pem'}),ALIPAY_PUBLIC_KEY:alipayKeys.publicKey.export({type:'spki',format:'der'}).toString('base64'),
      ALIPAY_GATEWAY:'https://openapi-sandbox.dl.alipaydev.com/gateway.do'};
    const stripeCalls=[];let sessionNo=0;
    const paymentFetch=async(url,init)=>{
      stripeCalls.push({url,init});
      // Stripe answers a repeated Idempotency-Key with the first response.
      const key=init.headers['idempotency-key'];const earlier=stripeCalls.find(call=>call.init.headers['idempotency-key']===key&&call.session);
      const session=earlier?.session||{id:`cs_test_${++sessionNo}`,url:`https://checkout.stripe.com/c/pay/cs_test_${sessionNo}`};
      stripeCalls.at(-1).session=session;
      return new Response(JSON.stringify(session),{status:200,headers:{'content-type':'application/json'}});
    };
    const paidHooks=[];
    const onPaid=async event=>{paidHooks.push(event);if(paidHooks.length===2)throw new Error('mail down');};
    const app=await serve(pool,env,{paymentFetch,onPaid});
    try{
      const {merchants,base}=app;
      await merchants.createAdmin({email:'simon@sim.example',password:'AdminPass2026',display_name:'Simon'});
      const a=await merchants.createMerchant({company_name:'Alpha Textiles',contact_name:'Anna',login_email:'anna@alpha.example'},'simon');
      const b=await merchants.createMerchant({company_name:'Beta Bags',contact_name:'Bob',login_email:'bob@beta.example'},'simon');
      await pool.query('UPDATE leadgen.workspace_users SET must_change_password=false');
      const simon=client(base),anna=client(base),bob=client(base);
      assert.equal((await simon('POST','/api/auth/login',{email:'simon@sim.example',password:'AdminPass2026'})).status,200);
      assert.equal((await anna('POST','/api/auth/login',{email:'anna@alpha.example',password:a.temporary_password})).status,200);
      assert.equal((await bob('POST','/api/auth/login',{email:'bob@beta.example',password:b.temporary_password})).status,200);
      const visitor=client(base);

      // ---- plans: administrator only; every save appended to the history ----
      assert.equal((await anna('PUT','/api/admin/payment-plans',{code:'X'})).status,403);
      const year={code:'year_cny',name_zh:'一年',name_en:'One year',months:12,amount:1999,currency:'CNY',providers:['STRIPE','ALIPAY'],sort_order:1};
      assert.equal((await simon('PUT','/api/admin/payment-plans',year)).body.plan.code,'YEAR_CNY');
      assert.equal((await simon('PUT','/api/admin/payment-plans',{...year,amount:'1888.00'})).body.plan.amount,1888);
      assert.equal((await simon('PUT','/api/admin/payment-plans',{...year,amount:1999})).status,200);
      assert.equal((await simon('PUT','/api/admin/payment-plans',{code:'MONTH_USD',name_zh:'一个月',name_en:'One month',months:1,amount:29,currency:'USD',providers:['STRIPE','ALIPAY']})).body.code,'PAYMENT_PLAN_ALIPAY_CNY_ONLY');
      assert.equal((await simon('PUT','/api/admin/payment-plans',{code:'MONTH_USD',name_zh:'一个月',name_en:'One month',months:1,amount:29,currency:'USD',providers:['STRIPE'],sort_order:2})).status,200);
      assert.equal((await simon('PUT','/api/admin/payment-plans',{code:'OLD',name_zh:'旧',name_en:'Old',months:3,amount:500,currency:'CNY',providers:['ALIPAY'],enabled:false})).body.plan.enabled,false);
      const events=(await pool.query(`SELECT plan_code,snapshot FROM leadgen.payment_plan_events ORDER BY changed_at`)).rows;
      assert.deepEqual(events.map(row=>row.plan_code),['YEAR_CNY','YEAR_CNY','YEAR_CNY','MONTH_USD','OLD']);
      assert.equal(events[1].snapshot.amount,1888);
      await assert.rejects(pool.query('DELETE FROM leadgen.payment_plan_events'),/HISTORY_APPEND_ONLY/);
      const settings=(await simon('GET','/api/admin/payment-plans')).body;
      assert.deepEqual(settings.plans.map(plan=>plan.code),['OLD','YEAR_CNY','MONTH_USD']);
      assert.deepEqual(settings.providers.map(item=>[item.code,item.connected,item.missing.length]),[['STRIPE',true,0],['ALIPAY',true,0]]);
      assert.equal(settings.public_url_set,true);
      assert.ok(!JSON.stringify(settings).includes('sk_test_integration')&&!JSON.stringify(settings).includes(STRIPE_WEBHOOK_SECRET),'never key values');

      // ---- merchant billing view ----
      const billing=(await anna('GET','/api/merchant/billing')).body;
      assert.equal(billing.merchant.status,'TRIAL');assert.equal(billing.online_available,true);
      assert.deepEqual(billing.plans.map(plan=>[plan.code,plan.available_providers]),[['YEAR_CNY',['STRIPE','ALIPAY']],['MONTH_USD',['STRIPE']]]);
      assert.equal(billing.plans[0].updated_by,undefined);

      // ---- start a Stripe checkout; a double click reuses the same one ----
      assert.equal((await anna('POST','/api/merchant/billing/checkout',{plan_code:'OLD',provider:'ALIPAY'})).body.code,'PAYMENT_PLAN_NOT_FOUND');
      assert.equal((await anna('POST','/api/merchant/billing/checkout',{plan_code:'MONTH_USD',provider:'ALIPAY'})).body.code,'PAYMENT_PROVIDER_NOT_ALLOWED');
      assert.equal((await simon('POST','/api/merchant/billing/checkout',{plan_code:'YEAR_CNY',provider:'STRIPE'})).body.code,'MERCHANT_SELF_SERVICE_ONLY');
      const [first,second]=await Promise.all([anna('POST','/api/merchant/billing/checkout',{plan_code:'YEAR_CNY',provider:'stripe'}),anna('POST','/api/merchant/billing/checkout',{plan_code:'YEAR_CNY',provider:'STRIPE'})]);
      assert.equal(first.status,201);assert.equal(second.status,201);
      assert.equal(first.body.checkout_id,second.body.checkout_id,'one open checkout per merchant, plan and provider');
      assert.equal(first.body.url,'https://checkout.stripe.com/c/pay/cs_test_1');assert.equal(second.body.url,first.body.url);
      const checkoutId=first.body.checkout_id;
      assert.ok(stripeCalls.every(call=>call.init.headers['idempotency-key']===`sim-checkout-${checkoutId}`));
      const form=new URLSearchParams(stripeCalls[0].init.body);
      assert.equal(form.get('success_url'),`https://sim.example/?billing=success&checkout=${checkoutId}#me`);
      assert.equal(form.get('line_items[0][price_data][unit_amount]'),'199900');
      let row=(await pool.query('SELECT * FROM leadgen.merchant_payment_checkouts WHERE id=$1',[checkoutId])).rows[0];
      assert.equal(row.status,'CREATED');assert.equal(row.external_session_id,'cs_test_1');
      assert.ok(new Date(row.expires_at)-new Date(row.created_at)>=30*60_000,'Stripe needs 30 minutes or more');
      assert.equal(Number((await pool.query('SELECT count(*) FROM leadgen.merchant_payment_checkouts')).rows[0].count),1);

      // ---- (4) the return URL alone changes nothing; the page only polls ----
      await fetch(`${base}/?billing=success&checkout=${checkoutId}`);
      const polled=(await anna('GET',`/api/merchant/billing/checkouts/${checkoutId}`)).body.checkout;
      assert.equal(polled.status,'CREATED');
      assert.equal(Number((await pool.query('SELECT count(*) FROM leadgen.merchant_payments')).rows[0].count),0);
      // Merchant B cannot read merchant A's checkout; an administrator can.
      assert.equal((await bob('GET',`/api/merchant/billing/checkouts/${checkoutId}`)).status,404);
      assert.equal((await simon('GET',`/api/merchant/billing/checkouts/${checkoutId}`)).body.checkout.id,checkoutId);
      assert.equal((await bob('GET','/api/admin/payment-checkouts')).status,403);

      // ---- Stripe callbacks over HTTP with the exact raw body ----
      const session=(over={})=>({object:'checkout.session',id:'cs_test_1',client_reference_id:checkoutId,metadata:{checkout_id:checkoutId,merchant_id:a.merchant.id},
        amount_total:199900,currency:'cny',payment_status:'paid',payment_intent:'pi_test_1',...over});
      const stripeEvent=(id,type,over={})=>Buffer.from(JSON.stringify({id,object:'event',type,livemode:false,created:Math.floor(Date.now()/1000),data:{object:session(over)}}));
      const deliver=(body,secret=STRIPE_WEBHOOK_SECRET,t=Math.floor(Date.now()/1000))=>post(base,'/api/webhooks/payments/stripe',body,
        {'content-type':'application/json; charset=utf-8','stripe-signature':`t=${t},v1=${stripeSignature(secret,t,body)}`});
      const paymentCount=async()=>Number((await pool.query('SELECT count(*) FROM leadgen.merchant_payments')).rows[0].count);
      const eventCount=async()=>Number((await pool.query('SELECT count(*) FROM leadgen.payment_webhook_events')).rows[0].count);

      // (1) forged: bad signature, no signature, stale timestamp -> 400, nothing stored
      const forgedBody=stripeEvent('evt_paid','checkout.session.completed');
      let reply=await deliver(forgedBody,'whsec_attacker');
      assert.equal(reply.status,400);assert.deepEqual(JSON.parse(reply.text),{status:'REJECTED'});
      assert.equal((await post(base,'/api/webhooks/payments/stripe',forgedBody,{'content-type':'application/json'})).status,400);
      assert.equal((await deliver(forgedBody,STRIPE_WEBHOOK_SECRET,Math.floor(Date.now()/1000)-600)).status,400);
      assert.equal(await paymentCount(),0);assert.equal(await eventCount(),0,'a forged event id never blocks the real one');
      // (2) valid signature but not paid
      reply=await deliver(stripeEvent('evt_unpaid','checkout.session.completed',{payment_status:'unpaid'}));
      assert.equal(reply.status,200);assert.equal(JSON.parse(reply.text).outcome,'IGNORED');
      assert.equal(await paymentCount(),0);
      // (3) valid signature, amount or currency differs -> MISMATCH, no payment
      assert.equal(JSON.parse((await deliver(stripeEvent('evt_cheap','checkout.session.completed',{amount_total:100}))).text).outcome,'MISMATCH');
      assert.equal(JSON.parse((await deliver(stripeEvent('evt_usd','checkout.session.completed',{currency:'usd'}))).text).outcome,'MISMATCH');
      assert.equal(JSON.parse((await deliver(stripeEvent('evt_other_session','checkout.session.completed',{id:'cs_test_999'}))).text).outcome,'MISMATCH');
      assert.equal(JSON.parse((await deliver(stripeEvent('evt_conflict','checkout.session.completed',{metadata:{checkout_id:crypto.randomUUID()}}))).text).outcome,'REJECTED');
      assert.equal(JSON.parse((await deliver(stripeEvent('evt_unknown','checkout.session.completed',{client_reference_id:crypto.randomUUID(),metadata:{}}))).text).outcome,'REJECTED');
      assert.equal(await paymentCount(),0);
      assert.equal((await pool.query('SELECT status FROM leadgen.merchant_payment_checkouts WHERE id=$1',[checkoutId])).rows[0].status,'CREATED');
      // the real payment, delivered twice and concurrently -> one payment
      const paidBody=stripeEvent('evt_paid','checkout.session.completed');
      const deliveries=await Promise.all([deliver(paidBody),deliver(paidBody)]);
      assert.deepEqual(deliveries.map(item=>item.status),[200,200]);
      assert.deepEqual(deliveries.map(item=>JSON.parse(item.text).outcome).sort(),['DUPLICATE','RECORDED']);
      assert.equal(JSON.parse((await deliver(paidBody)).text).outcome,'DUPLICATE');
      assert.equal(JSON.parse((await deliver(stripeEvent('evt_async','checkout.session.async_payment_succeeded'))).text).outcome,'IGNORED','already paid');
      assert.equal(await paymentCount(),1);
      const payment=(await pool.query('SELECT * FROM leadgen.merchant_payments')).rows[0];
      assert.deepEqual([Number(payment.amount),payment.currency,payment.method,payment.provider,payment.external_reference,payment.recorded_by],[1999,'CNY','STRIPE','STRIPE','pi_test_1','payment:stripe']);
      const expectedDay=addMonths(new Date(),12).toISOString().slice(0,10);
      assert.equal(new Date(payment.paid_until).toISOString().slice(0,10),expectedDay,'trial merchant: twelve calendar months from today');
      row=(await pool.query('SELECT * FROM leadgen.merchant_payment_checkouts WHERE id=$1',[checkoutId])).rows[0];
      assert.deepEqual([row.status,row.payment_id,row.external_payment_id],['PAID',payment.id,'pi_test_1']);
      const merchantA=(await pool.query('SELECT status,paid_until FROM leadgen.merchants WHERE id=$1',[a.merchant.id])).rows[0];
      assert.equal(merchantA.status,'ACTIVE');assert.equal(new Date(merchantA.paid_until).toISOString().slice(0,10),expectedDay);
      assert.equal(paidHooks.length,1);assert.equal(paidHooks[0].merchant_id,a.merchant.id);assert.equal(paidHooks[0].checkout.status,'PAID');
      const outcomes=(await pool.query(`SELECT event_id,outcome,detail->>'reason' AS reason FROM leadgen.payment_webhook_events ORDER BY received_at`)).rows;
      assert.deepEqual(outcomes.map(item=>[item.event_id,item.outcome,item.reason]),[['evt_unpaid','IGNORED','NOT_PAID'],['evt_cheap','MISMATCH','AMOUNT_MISMATCH'],
        ['evt_usd','MISMATCH','CURRENCY_MISMATCH'],['evt_other_session','MISMATCH','SESSION_MISMATCH'],['evt_conflict','REJECTED','REFERENCE_CONFLICT'],
        ['evt_unknown','REJECTED','UNKNOWN_CHECKOUT'],['evt_paid','RECORDED',null],['evt_async','IGNORED','ALREADY_PAID']]);
      await assert.rejects(pool.query('UPDATE leadgen.payment_webhook_events SET outcome=$1',['RECORDED']),/HISTORY_APPEND_ONLY/);
      await assert.rejects(pool.query('UPDATE leadgen.merchant_payment_checkouts SET amount=1 WHERE id=$1',[checkoutId]),/PAYMENT_CHECKOUT_FIXED/);

      // ---- a second purchase extends from the current paid date by the plan's months; a failing hook is swallowed ----
      const monthly=(await anna('POST','/api/merchant/billing/checkout',{plan_code:'MONTH_USD',provider:'STRIPE'})).body;
      assert.equal(new URLSearchParams(stripeCalls.at(-1).init.body).get('line_items[0][price_data][currency]'),'usd');
      const monthlyBody=Buffer.from(JSON.stringify({id:'evt_month',type:'checkout.session.completed',livemode:false,data:{object:{object:'checkout.session',id:'cs_test_2',
        client_reference_id:monthly.checkout_id,amount_total:2900,currency:'usd',payment_status:'paid',payment_intent:'pi_test_2'}}}));
      assert.equal(JSON.parse((await deliver(monthlyBody)).text).outcome,'RECORDED');
      assert.equal(paidHooks.length,2,'the hook ran and its error did not fail the callback');
      const extended=(await pool.query('SELECT paid_until FROM leadgen.merchants WHERE id=$1',[a.merchant.id])).rows[0].paid_until;
      assert.equal(new Date(extended).toISOString().slice(0,10),addMonths(new Date(merchantA.paid_until),1).toISOString().slice(0,10));

      // ---- Alipay: phone browser picks wap.pay; verified notify answered "success" ----
      const phone=client(base,{userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148'});phone.useCookie(bob.cookie());
      const ali=(await phone('POST','/api/merchant/billing/checkout',{plan_code:'YEAR_CNY',provider:'ALIPAY'})).body;
      const aliUrl=new URL(ali.url);
      assert.equal(`${aliUrl.origin}${aliUrl.pathname}`,env.ALIPAY_GATEWAY);assert.equal(aliUrl.searchParams.get('method'),'alipay.trade.wap.pay');
      assert.equal(aliUrl.searchParams.get('notify_url'),'https://sim.example/api/webhooks/payments/alipay');
      assert.equal((await pool.query('SELECT external_session_id FROM leadgen.merchant_payment_checkouts WHERE id=$1',[ali.checkout_id])).rows[0].external_session_id,outTradeNo(ali.checkout_id));
      const notify=(checkout,fields={},key=alipayKeys.privateKey)=>{
        const params={notify_id:`n_${crypto.randomBytes(6).toString('hex')}`,notify_type:'trade_status_sync',notify_time:'2026-12-10 00:31:00',charset:'utf-8',version:'1.0',sign_type:'RSA2',
          app_id:ALIPAY_APP_ID,out_trade_no:outTradeNo(checkout),trade_no:`2026${crypto.randomBytes(8).toString('hex')}`,trade_status:'TRADE_SUCCESS',total_amount:'1999.00',subject:'SIM外贸获客系统 一年',...fields};
        params.sign=alipaySign(alipaySignContent(params,['sign','sign_type']),key);
        return Buffer.from(new URLSearchParams(params).toString());
      };
      const aliDeliver=body=>post(base,'/api/webhooks/payments/alipay',body,{'content-type':'application/x-www-form-urlencoded; charset=utf-8'});
      reply=await aliDeliver(notify(ali.checkout_id,{},appKeys.privateKey));
      assert.deepEqual([reply.status,reply.text],[400,'failure'],'signed with the wrong key');
      reply=await aliDeliver(notify(ali.checkout_id,{total_amount:'0.01'}));
      assert.deepEqual([reply.status,reply.text],[200,'success'],'verified but mismatched: stored as MISMATCH, no retries');
      reply=await aliDeliver(notify(ali.checkout_id,{app_id:'2021000000009999'}));
      assert.equal(reply.text,'success');
      assert.equal((await pool.query(`SELECT count(*) FROM leadgen.merchant_payments WHERE merchant_id=$1`,[b.merchant.id])).rows[0].count,'0');
      const aliPaid=notify(ali.checkout_id);
      assert.deepEqual([(await aliDeliver(aliPaid)).text,(await aliDeliver(aliPaid)).text],['success','success']);
      const bobPayments=(await pool.query(`SELECT * FROM leadgen.merchant_payments WHERE merchant_id=$1`,[b.merchant.id])).rows;
      assert.equal(bobPayments.length,1);assert.equal(bobPayments[0].method,'ALIPAY');
      assert.equal((await bob('GET',`/api/merchant/billing/checkouts/${ali.checkout_id}`)).body.checkout.status,'PAID');

      // ---- late payment after the checkout was marked EXPIRED is still recorded (same verified path) ----
      const late=(await pool.query(`INSERT INTO leadgen.merchant_payment_checkouts(merchant_id,plan_code,months,amount,currency,provider,created_by,created_at,expires_at)
        VALUES($1,'YEAR_CNY',12,1999,'CNY','ALIPAY','bob@beta.example',now()-interval '2 hours',now()-interval '1 hour') RETURNING id`,[b.merchant.id])).rows[0].id;
      assert.equal((await bob('GET',`/api/merchant/billing/checkouts/${late}`)).body.checkout.status,'EXPIRED','marked lazily on read');
      assert.equal((await aliDeliver(notify(late))).text,'success');
      assert.equal((await pool.query('SELECT status FROM leadgen.merchant_payment_checkouts WHERE id=$1',[late])).rows[0].status,'PAID');
      assert.equal((await pool.query(`SELECT count(*) FROM leadgen.merchant_payments WHERE merchant_id=$1`,[b.merchant.id])).rows[0].count,'2');

      // ---- an expired merchant can still pay (read-only otherwise) ----
      await pool.query(`UPDATE leadgen.merchants SET status='EXPIRED' WHERE id=$1`,[b.merchant.id]);
      assert.equal((await bob('PUT','/api/merchant/scope',{})).body.code,'MERCHANT_READ_ONLY');
      assert.equal((await bob('POST','/api/merchant/billing/checkout',{plan_code:'MONTH_USD',provider:'STRIPE'})).status,201);

      // ---- administrator lists; unknown providers answer 404 ----
      const adminList=(await simon('GET',`/api/admin/payment-checkouts?merchant_id=${a.merchant.id}`)).body;
      assert.deepEqual(adminList.checkouts.map(item=>[item.plan_code,item.status,item.company_name]),[['MONTH_USD','PAID','Alpha Textiles'],['YEAR_CNY','PAID','Alpha Textiles']]);
      assert.ok(adminList.webhook_events.some(item=>item.reason==='AMOUNT_MISMATCH'));
      assert.equal((await post(base,'/api/webhooks/payments/paypal','{}',{'content-type':'application/json'})).status,404);
      void visitor;
    }finally{await app.close();}

    // ---- a provider that is not listed or lacks keys: webhook 404, no checkout; no public address: 503 ----
    const partial=await serve(pool,{...env,PAYMENT_PROVIDERS:'stripe',PUBLIC_BASE_URL:'',ALIPAY_PRIVATE_KEY:''},{paymentFetch});
    try{
      assert.equal((await post(partial.base,'/api/webhooks/payments/alipay','a=b',{'content-type':'application/x-www-form-urlencoded'})).status,404);
      const admin=client(partial.base);
      await admin('POST','/api/auth/login',{email:'simon@sim.example',password:'AdminPass2026'});
      const status=(await admin('GET','/api/admin/payment-plans')).body;
      assert.deepEqual(status.providers.map(item=>[item.code,item.listed,item.connected]),[['STRIPE',true,true],['ALIPAY',false,false]]);
      assert.equal(status.public_url_set,false);
      // Merchant A on this server: no public address -> 503, and the billing card shows nothing payable.
      await pool.query(`UPDATE leadgen.workspace_users SET password_hash=(SELECT password_hash FROM leadgen.workspace_users WHERE email='simon@sim.example') WHERE email='anna@alpha.example'`);
      const annaHere=client(partial.base);
      assert.equal((await annaHere('POST','/api/auth/login',{email:'anna@alpha.example',password:'AdminPass2026'})).status,200);
      assert.equal((await annaHere('POST','/api/merchant/billing/checkout',{plan_code:'YEAR_CNY',provider:'STRIPE'})).body.code,'PAYMENT_PUBLIC_URL_MISSING');
      assert.equal((await annaHere('GET','/api/merchant/billing')).body.online_available,false);
    }finally{await partial.close();}
    const none=await serve(pool,{...env,PAYMENT_PROVIDERS:''});
    try{
      assert.equal((await post(none.base,'/api/webhooks/payments/stripe','{}',{'content-type':'application/json'})).status,404);
    }finally{await none.close();}
  });
});
