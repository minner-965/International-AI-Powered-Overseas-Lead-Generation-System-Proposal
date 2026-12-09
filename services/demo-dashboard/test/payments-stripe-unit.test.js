// Stripe Checkout without the SDK (migration 084): form encoding, smallest-unit amounts, signature checks and
// event parsing. Zero network: fetch is a test double and signatures are computed here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {StripeProvider,parseStripeEvent,parseStripeSignature,stripeForm,stripeSignature,verifyStripeSignature,STRIPE_EVENTS} from '../src/merchant/payments/stripe.js';
import {addMonths,centsFromStripe,stripeMinorUnits,sameAmount} from '../src/merchant/payments/money.js';
import {paymentProvidersFrom,paymentProviderFrom,listedProviderNames} from '../src/merchant/payments/index.js';

const SECRET='whsec_test_secret_value';
const env={PAYMENT_PROVIDERS:'stripe',STRIPE_SECRET_KEY:'sk_test_example',STRIPE_WEBHOOK_SECRET:SECRET};
const checkout={id:'0b6f3a5e-1111-4222-8333-944445555666',merchant_id:'1a2b3c4d-1111-4222-8333-944445555666',plan_code:'YEAR_CNY',months:12,amount:1999,currency:'CNY',
  expires_at:'2026-12-09T10:32:00Z'};
const plan={code:'YEAR_CNY',name_zh:'一年',name_en:'One year'};
const signed=(body,t,secret=SECRET)=>({'stripe-signature':`t=${t},v1=${stripeSignature(secret,t,body)}`});

test('form encoding: nested objects and arrays become a[b][0]=… in order',()=>{
  const form=stripeForm({mode:'payment',line_items:[{price_data:{currency:'cny',unit_amount:199900},quantity:1}],metadata:{checkout_id:'x'},payment_method_types:['card','alipay'],skip:null});
  assert.equal(form.toString(),'mode=payment&line_items%5B0%5D%5Bprice_data%5D%5Bcurrency%5D=cny&line_items%5B0%5D%5Bprice_data%5D%5Bunit_amount%5D=199900&line_items%5B0%5D%5Bquantity%5D=1&metadata%5Bcheckout_id%5D=x&payment_method_types%5B0%5D=card&payment_method_types%5B1%5D=alipay');
});

test('amounts in the smallest unit: two-, zero- and three-decimal currencies, special cases',()=>{
  assert.equal(stripeMinorUnits(1999,'CNY'),199900);assert.equal(stripeMinorUnits('19.99','usd'),1999);assert.equal(stripeMinorUnits(0.1+0.2,'USD'),30);
  assert.equal(stripeMinorUnits(5000,'JPY'),5000);assert.equal(stripeMinorUnits(50000,'krw'),50000);
  assert.throws(()=>stripeMinorUnits('10.50','JPY'),{code:'PAYMENT_AMOUNT_FRACTION'});
  assert.equal(stripeMinorUnits(5,'ISK'),500);assert.throws(()=>stripeMinorUnits('5.5','ISK'),{code:'PAYMENT_AMOUNT_FRACTION'});
  assert.equal(stripeMinorUnits('12.34','KWD'),12340);
  assert.throws(()=>stripeMinorUnits(0,'USD'),{code:'PAYMENT_AMOUNT_INVALID'});
  assert.equal(centsFromStripe(5000,'JPY'),500000);assert.equal(centsFromStripe(199900,'CNY'),199900);assert.equal(centsFromStripe(12340,'KWD'),1234);
  assert.equal(sameAmount('1999.00',1999),true);assert.equal(sameAmount('1999.01',1999),false);
  assert.equal(addMonths(new Date('2027-01-31T23:59:59Z'),1).toISOString(),'2027-02-28T23:59:59.000Z');
  assert.equal(addMonths(new Date('2026-12-09T08:00:00Z'),12).toISOString(),'2027-12-09T08:00:00.000Z');
});

test('checkout session request: form body, bearer key, idempotency key, return URLs, expiry, payment methods',async()=>{
  const calls=[];
  const fetchImpl=async(url,init)=>{calls.push({url,init});return new Response(JSON.stringify({id:'cs_test_1',url:'https://checkout.stripe.com/c/pay/cs_test_1'}),{status:200,headers:{'content-type':'application/json'}});};
  const provider=new StripeProvider({...env,STRIPE_PAYMENT_METHOD_TYPES:'card, wechat_pay ,alipay'},{fetchImpl});
  assert.equal(provider.connected,true);assert.deepEqual(provider.missing,[]);
  const result=await provider.createCheckout({checkout,plan,baseUrl:'https://sim.example'});
  assert.deepEqual(result,{url:'https://checkout.stripe.com/c/pay/cs_test_1',external_session_id:'cs_test_1'});
  assert.equal(calls.length,1);assert.equal(calls[0].url,'https://api.stripe.com/v1/checkout/sessions');
  const {headers,body,method}=calls[0].init;
  assert.equal(method,'POST');assert.equal(headers.authorization,'Bearer sk_test_example');assert.equal(headers['content-type'],'application/x-www-form-urlencoded');
  assert.equal(headers['idempotency-key'],`sim-checkout-${checkout.id}`);
  const form=new URLSearchParams(body);
  assert.equal(form.get('mode'),'payment');assert.equal(form.get('client_reference_id'),checkout.id);
  assert.equal(form.get('line_items[0][price_data][currency]'),'cny');assert.equal(form.get('line_items[0][price_data][unit_amount]'),'199900');
  assert.equal(form.get('line_items[0][quantity]'),'1');assert.match(form.get('line_items[0][price_data][product_data][name]'),/一年.*One year/);
  assert.equal(form.get('metadata[checkout_id]'),checkout.id);assert.equal(form.get('metadata[merchant_id]'),checkout.merchant_id);
  assert.equal(form.get('success_url'),`https://sim.example/?billing=success&checkout=${checkout.id}#me`);
  assert.equal(form.get('cancel_url'),`https://sim.example/?billing=cancel&checkout=${checkout.id}#me`);
  assert.equal(form.get('expires_at'),String(Date.parse(checkout.expires_at)/1000));
  assert.deepEqual(form.getAll('payment_method_types[0]'),['card']);assert.equal(form.get('payment_method_types[1]'),'wechat_pay');
  assert.equal(form.get('payment_method_options[wechat_pay][client]'),'web');
  // Without the option, Stripe chooses the payment methods from the dashboard settings.
  const plain=new StripeProvider(env,{fetchImpl:async()=>new Response('{}')}).sessionParams({checkout,plan,baseUrl:'https://sim.example'});
  assert.equal(plain.payment_method_types,undefined);assert.equal(plain.payment_method_options,undefined);
  const jpy=new StripeProvider(env).sessionParams({checkout:{...checkout,amount:5000,currency:'JPY'},plan,baseUrl:'https://sim.example'});
  assert.equal(jpy.line_items[0].price_data.unit_amount,5000);assert.equal(jpy.line_items[0].price_data.currency,'jpy');
});

test('provider errors are reported without key material; missing keys mean not connected',async()=>{
  const refusing=new StripeProvider(env,{fetchImpl:async()=>new Response(JSON.stringify({error:{type:'invalid_request_error',code:'parameter_invalid_integer'}}),{status:400})});
  await assert.rejects(refusing.createCheckout({checkout,plan,baseUrl:'https://sim.example'}),error=>error.code==='PAYMENT_PROVIDER_ERROR'&&error.reason==='parameter_invalid_integer'&&!JSON.stringify(error).includes('sk_test'));
  const offline=new StripeProvider(env,{fetchImpl:async()=>{throw new TypeError('fetch failed');}});
  await assert.rejects(offline.createCheckout({checkout,plan,baseUrl:'https://sim.example'}),{code:'PAYMENT_PROVIDER_ERROR',reason:'NETWORK'});
  const half=new StripeProvider({STRIPE_SECRET_KEY:'sk_test_x'});
  assert.equal(half.connected,false);assert.deepEqual(half.missing,['STRIPE_WEBHOOK_SECRET']);
  await assert.rejects(half.createCheckout({checkout,plan,baseUrl:'https://x'}),{code:'PAYMENT_PROVIDER_NOT_CONNECTED'});
});

test('provider selection: PAYMENT_PROVIDERS list, older PAYMENT_PROVIDER, connected only with every key',()=>{
  assert.deepEqual(listedProviderNames({PAYMENT_PROVIDERS:'Stripe, alipay,paypal,stripe'}),['stripe','alipay']);
  assert.deepEqual(listedProviderNames({PAYMENT_PROVIDER:'alipay'}),['alipay']);
  assert.deepEqual(listedProviderNames({}),[]);
  const registry=paymentProvidersFrom({...env,PAYMENT_PROVIDERS:'stripe,alipay'});
  assert.ok(registry.usable('stripe'));assert.equal(registry.usable('ALIPAY'),null);
  const status=registry.status();
  assert.deepEqual(status.find(item=>item.code==='STRIPE'),{code:'STRIPE',listed:true,connected:true,missing:[]});
  assert.deepEqual(status.find(item=>item.code==='ALIPAY'),{code:'ALIPAY',listed:true,connected:false,missing:['ALIPAY_APP_ID','ALIPAY_PRIVATE_KEY','ALIPAY_PUBLIC_KEY']});
  assert.ok(!JSON.stringify(status).includes('sk_test_example'),'never key values');
  assert.equal(paymentProvidersFrom({STRIPE_SECRET_KEY:'sk',STRIPE_WEBHOOK_SECRET:'wh'}).usable('stripe'),null,'keys alone do not list it');
  assert.equal(paymentProviderFrom({PAYMENT_PROVIDERS:'alipay'}).name,'alipay');
});

test('signature: valid, several v1 values, tolerance, tampered body, wrong secret, malformed header',()=>{
  const body=Buffer.from(JSON.stringify({id:'evt_1',type:'checkout.session.completed'}));
  const t=1_800_000_000;
  assert.equal(verifyStripeSignature({header:signed(body,t)['stripe-signature'],rawBody:body,secret:SECRET,nowSeconds:t+10}),true);
  // A rolled secret: Stripe signs with every active secret; one match is enough, unknown entries are ignored.
  const header=`t=${t},v1=${stripeSignature('whsec_old',t,body)},v0=abc,v1=${stripeSignature(SECRET,t,body)},destination=we_1`;
  assert.deepEqual(parseStripeSignature(header).v1.length,2);
  assert.equal(verifyStripeSignature({header,rawBody:body,secret:SECRET,nowSeconds:t}),true);
  const check=(extra,reason)=>assert.throws(()=>verifyStripeSignature({header:signed(body,t)['stripe-signature'],rawBody:body,secret:SECRET,nowSeconds:t,...extra}),{code:'PAYMENT_WEBHOOK_INVALID',reason});
  check({nowSeconds:t+301},'TIMESTAMP_OUT_OF_TOLERANCE');check({nowSeconds:t-301},'TIMESTAMP_OUT_OF_TOLERANCE');
  assert.equal(verifyStripeSignature({header:signed(body,t)['stripe-signature'],rawBody:body,secret:SECRET,nowSeconds:t+300}),true,'300 s is still inside');
  check({rawBody:Buffer.from(body.toString().replace('evt_1','evt_2'))},'SIGNATURE_MISMATCH');
  check({secret:'whsec_other'},'SIGNATURE_MISMATCH');
  check({header:'v1=abc'},'SIGNATURE_HEADER_INVALID');check({header:''},'SIGNATURE_HEADER_INVALID');
  check({header:`t=${t},v1=${'0'.repeat(64)}`},'SIGNATURE_MISMATCH');
  check({rawBody:{id:'parsed'}},'RAW_BODY_MISSING');
});

test('verified events: paid, unpaid, async outcomes, expiry, reference and mode checks',async()=>{
  const session={object:'checkout.session',id:'cs_test_1',client_reference_id:checkout.id,metadata:{checkout_id:checkout.id},amount_total:199900,currency:'cny',payment_status:'paid',payment_intent:'pi_1'};
  const event=(type,over={},top={})=>({id:`evt_${type}`,type,livemode:false,data:{object:{...session,...over}},...top});
  const paid=parseStripeEvent(event('checkout.session.completed'));
  assert.deepEqual({kind:paid.kind,checkout_id:paid.checkout_id,amount_cents:paid.amount_cents,currency:paid.currency,external_payment_id:paid.external_payment_id,external_session_id:paid.external_session_id,problem:paid.problem},
    {kind:'PAID',checkout_id:checkout.id,amount_cents:199900,currency:'CNY',external_payment_id:'pi_1',external_session_id:'cs_test_1',problem:null});
  assert.equal(parseStripeEvent(event('checkout.session.completed',{payment_status:'unpaid'})).kind,'IGNORE','delayed method: wait for async_payment_succeeded');
  assert.equal(parseStripeEvent(event('checkout.session.async_payment_succeeded')).kind,'PAID');
  assert.equal(parseStripeEvent(event('checkout.session.async_payment_failed',{payment_status:'unpaid'})).kind,'FAILED');
  assert.equal(parseStripeEvent(event('checkout.session.expired',{payment_status:'unpaid'})).kind,'EXPIRED');
  assert.equal(parseStripeEvent(event('payment_intent.succeeded',{object:'payment_intent'})).kind,'IGNORE');
  assert.equal(parseStripeEvent(event('checkout.session.completed',{metadata:{checkout_id:'1a2b3c4d-1111-4222-8333-944445555666'}})).problem,'REFERENCE_CONFLICT');
  assert.equal(parseStripeEvent(event('checkout.session.completed',{},{livemode:true})).problem,'ACCOUNT_MISMATCH','a live event for a test key');
  assert.equal(parseStripeEvent(event('checkout.session.completed',{amount_total:5000,currency:'jpy'})).amount_cents,500000);
  assert.deepEqual(STRIPE_EVENTS,['checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed','checkout.session.expired']);
  // Through the provider: signature first, then the JSON.
  const now=new Date('2026-12-09T10:00:00Z');const t=Math.floor(now.getTime()/1000);
  const provider=new StripeProvider(env,{now:()=>now});
  const raw=Buffer.from(JSON.stringify(event('checkout.session.completed')));
  assert.equal((await provider.verifyWebhook({headers:signed(raw,t),rawBody:raw})).kind,'PAID');
  await assert.rejects(provider.verifyWebhook({headers:signed(raw,t,'whsec_forged'),rawBody:raw}),{code:'PAYMENT_WEBHOOK_INVALID'});
  await assert.rejects(provider.verifyWebhook({headers:{},rawBody:raw}),{code:'PAYMENT_WEBHOOK_INVALID'});
  const notJson=Buffer.from('not json');
  await assert.rejects(provider.verifyWebhook({headers:signed(notJson,t),rawBody:notJson}),{code:'PAYMENT_WEBHOOK_INVALID',reason:'BODY_NOT_JSON'});
});
