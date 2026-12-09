// Alipay open platform (RSA2) without the SDK (migration 084): sign string, signed page/wap URLs, Shanghai
// timestamps, key formats and notify verification. Zero network: key pairs are generated here.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {AlipayProvider,alipayDevice,alipayKey,alipaySign,alipaySignContent,alipayTimestamp,alipayVerify,outTradeNo,parseAlipayNotify} from '../src/merchant/payments/alipay.js';
import {planInput} from '../src/merchant/payments/plans.js';

const app=crypto.generateKeyPairSync('rsa',{modulusLength:2048});        // the merchant application's key pair
const alipay=crypto.generateKeyPairSync('rsa',{modulusLength:2048});     // stands in for Alipay's key pair
const pem=(key,type,format='pem')=>key.export({type,format});
const bare=(key,type)=>pem(key,type,'der').toString('base64');
const env={PAYMENT_PROVIDERS:'alipay',ALIPAY_APP_ID:'2021000000000001',ALIPAY_PRIVATE_KEY:bare(app.privateKey,'pkcs8'),ALIPAY_PUBLIC_KEY:bare(alipay.publicKey,'spki'),
  ALIPAY_GATEWAY:'https://openapi-sandbox.dl.alipaydev.com/gateway.do'};
const checkout={id:'0b6f3a5e-1111-4222-8333-944445555666',merchant_id:'1a2b3c4d-1111-4222-8333-944445555666',plan_code:'YEAR_CNY',months:12,amount:1999,currency:'CNY',expires_at:'2026-12-09T10:32:00Z'};
const plan={code:'YEAR_CNY',name_zh:'一年',name_en:'One year'};
const now=new Date('2026-12-09T16:30:05Z');

/** A notify body as Alipay sends it: form-encoded, signed with Alipay's private key over everything but sign/sign_type. */
function notify(fields,{key=alipay.privateKey}={}){
  const params={notify_time:'2026-12-10 00:31:00',notify_type:'trade_status_sync',notify_id:'ac05099524730693a8b330c5ecf72da9786',charset:'utf-8',version:'1.0',
    sign_type:'RSA2',app_id:env.ALIPAY_APP_ID,trade_no:'2026121022001400000000000001',out_trade_no:outTradeNo(checkout.id),trade_status:'TRADE_SUCCESS',
    total_amount:'1999.00',receipt_amount:'1999.00',subject:'SIM外贸获客系统 一年',gmt_payment:'2026-12-10 00:30:59',...fields};
  params.sign=alipaySign(alipaySignContent(params,['sign','sign_type']),key);
  return Buffer.from(new URLSearchParams(params).toString());
}

test('timestamp is Asia/Shanghai wall time; device from the parameter or the browser',()=>{
  assert.equal(alipayTimestamp(now),'2026-12-10 00:30:05');
  assert.equal(alipayTimestamp(new Date('2026-07-01T00:00:00Z')),'2026-07-01 08:00:00','no daylight saving');
  assert.equal(alipayDevice('mobile'),'mobile');assert.equal(alipayDevice('desktop','iPhone'),'desktop');
  assert.equal(alipayDevice('','Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148'),'mobile');
  assert.equal(alipayDevice(undefined,'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'),'desktop');
});

test('sign string: sorted by name, empty values and sign left out, values not encoded',()=>{
  assert.equal(alipaySignContent({b:'2',a:'1',sign:'x',empty:'',none:null,c:'a b&c'}),'a=1&b=2&c=a b&c');
  assert.equal(alipaySignContent({sign_type:'RSA2',app_id:'1',sign:'x'},['sign','sign_type']),'app_id=1');
  const signature=alipaySign('a=1&b=2',app.privateKey);
  assert.equal(alipayVerify('a=1&b=2',signature,app.publicKey),true);
  assert.equal(alipayVerify('a=1&b=3',signature,app.publicKey),false);
  assert.equal(alipayVerify('a=1&b=2','not-base64!!',app.publicKey),false);
});

test('keys: PEM, bare base64 PKCS#8 / PKCS#1 / SPKI, *_FILE settings; bad keys are not connected',async()=>{
  for(const text of [pem(app.privateKey,'pkcs8'),pem(app.privateKey,'pkcs1'),bare(app.privateKey,'pkcs8'),bare(app.privateKey,'pkcs1')])
    assert.equal(alipayKey(text,'private').asymmetricKeyType,'rsa');
  for(const text of [pem(alipay.publicKey,'spki'),bare(alipay.publicKey,'spki'),bare(alipay.publicKey,'pkcs1')])
    assert.equal(alipayKey(text,'public').asymmetricKeyType,'rsa');
  assert.throws(()=>alipayKey('bm90IGEga2V5','private'));
  const dir=await mkdtemp(path.join(os.tmpdir(),'alipay-keys-'));
  try{
    await writeFile(path.join(dir,'app.pem'),pem(app.privateKey,'pkcs1'));await writeFile(path.join(dir,'alipay.pem'),pem(alipay.publicKey,'spki'));
    const fromFiles=new AlipayProvider({ALIPAY_APP_ID:'1',ALIPAY_PRIVATE_KEY_FILE:path.join(dir,'app.pem'),ALIPAY_PUBLIC_KEY_FILE:path.join(dir,'alipay.pem')});
    assert.equal(fromFiles.connected,true);
  }finally{await rm(dir,{recursive:true,force:true});}
  const broken=new AlipayProvider({...env,ALIPAY_PRIVATE_KEY:'bm90IGEga2V5'});
  assert.equal(broken.connected,false);assert.deepEqual(broken.missing,['ALIPAY_PRIVATE_KEY']);
  assert.deepEqual(new AlipayProvider({}).missing,['ALIPAY_APP_ID','ALIPAY_PRIVATE_KEY','ALIPAY_PUBLIC_KEY']);
  await assert.rejects(new AlipayProvider({}).createCheckout({checkout,plan,baseUrl:'https://x'}),{code:'PAYMENT_PROVIDER_NOT_CONNECTED'});
});

test('page pay (computer) and wap pay (phone): signed GET URL with the common and business parameters',async()=>{
  const provider=new AlipayProvider(env,{now:()=>now});
  assert.equal(provider.connected,true);
  const {url,external_session_id}=await provider.createCheckout({checkout,plan,baseUrl:'https://sim.example',device:'desktop'});
  assert.equal(external_session_id,outTradeNo(checkout.id));
  const parsed=new URL(url);
  assert.equal(`${parsed.origin}${parsed.pathname}`,env.ALIPAY_GATEWAY);
  const params=Object.fromEntries(parsed.searchParams);
  assert.equal(params.app_id,env.ALIPAY_APP_ID);assert.equal(params.method,'alipay.trade.page.pay');assert.equal(params.format,'JSON');
  assert.equal(params.charset,'utf-8');assert.equal(params.sign_type,'RSA2');assert.equal(params.version,'1.0');assert.equal(params.timestamp,'2026-12-10 00:30:05');
  assert.equal(params.notify_url,'https://sim.example/api/webhooks/payments/alipay');
  assert.equal(params.return_url,`https://sim.example/?billing=success&checkout=${checkout.id}#me`);
  const biz=JSON.parse(params.biz_content);
  assert.deepEqual(biz,{out_trade_no:outTradeNo(checkout.id),total_amount:'1999.00',subject:'SIM外贸获客系统 一年',product_code:'FAST_INSTANT_TRADE_PAY',timeout_express:'30m'});
  assert.ok(biz.out_trade_no.length<=64&&/^[0-9a-f]{32}$/.test(biz.out_trade_no));
  // The signature covers every parameter except sign, sorted, unencoded.
  assert.equal(alipayVerify(alipaySignContent(params),params.sign,app.publicKey),true);
  const phone=Object.fromEntries(new URL((await provider.createCheckout({checkout:{...checkout,amount:'99.5'},plan,baseUrl:'https://sim.example',device:'mobile'})).url).searchParams);
  assert.equal(phone.method,'alipay.trade.wap.pay');
  const phoneBiz=JSON.parse(phone.biz_content);
  assert.equal(phoneBiz.product_code,'QUICK_WAP_WAY');assert.equal(phoneBiz.total_amount,'99.50');assert.match(phoneBiz.quit_url,/billing=cancel/);
  await assert.rejects(provider.createCheckout({checkout:{...checkout,currency:'USD'},plan,baseUrl:'https://sim.example'}),{code:'PAYMENT_CURRENCY_NOT_SUPPORTED'});
});

test('notify: verified paid trade, decoded values, app id, statuses, forged and tampered bodies',async()=>{
  const provider=new AlipayProvider(env,{now:()=>now});
  const paid=await provider.verifyWebhook({rawBody:notify({})});
  assert.deepEqual({kind:paid.kind,checkout_id:paid.checkout_id,amount_cents:paid.amount_cents,currency:paid.currency,external_payment_id:paid.external_payment_id,problem:paid.problem,event_id:paid.event_id},
    {kind:'PAID',checkout_id:checkout.id,amount_cents:199900,currency:'CNY',external_payment_id:'2026121022001400000000000001',problem:null,event_id:'ac05099524730693a8b330c5ecf72da9786'});
  assert.equal((await provider.verifyWebhook({rawBody:notify({trade_status:'TRADE_FINISHED'})})).kind,'PAID');
  assert.equal((await provider.verifyWebhook({rawBody:notify({trade_status:'WAIT_BUYER_PAY'})})).kind,'IGNORE');
  assert.equal((await provider.verifyWebhook({rawBody:notify({trade_status:'TRADE_CLOSED'})})).kind,'EXPIRED');
  // Amount differs from the checkout: parsed as is; the checkout service compares it with the stored row.
  assert.equal((await provider.verifyWebhook({rawBody:notify({total_amount:'1.00'})})).amount_cents,100);
  assert.equal((await provider.verifyWebhook({rawBody:notify({trans_currency:'USD'})})).currency,'USD');
  assert.equal((await provider.verifyWebhook({rawBody:notify({app_id:'2021999999999999'})})).problem,'ACCOUNT_MISMATCH');
  // Spaces and Chinese text survive form decoding and still verify.
  assert.equal((await provider.verifyWebhook({rawBody:notify({subject:'SIM 外贸 + 获客 & 年费'})})).kind,'PAID');
  const forged=notify({},{key:app.privateKey});
  await assert.rejects(provider.verifyWebhook({rawBody:forged}),{code:'PAYMENT_WEBHOOK_INVALID',reason:'SIGNATURE_MISMATCH'});
  const tampered=Buffer.from(notify({}).toString().replace('total_amount=1999.00','total_amount=1.00'));
  await assert.rejects(provider.verifyWebhook({rawBody:tampered}),{code:'PAYMENT_WEBHOOK_INVALID',reason:'SIGNATURE_MISMATCH'});
  const unsigned=Buffer.from(new URLSearchParams({notify_id:'x',trade_status:'TRADE_SUCCESS',out_trade_no:outTradeNo(checkout.id),total_amount:'1999.00'}).toString());
  await assert.rejects(provider.verifyWebhook({rawBody:unsigned}),{code:'PAYMENT_WEBHOOK_INVALID',reason:'SIGNATURE_MISSING'});
  assert.throws(()=>parseAlipayNotify({sign:'x',sign_type:'RSA'},{publicKey:alipay.publicKey,appId:'1'}),{reason:'SIGN_TYPE_UNSUPPORTED'});
  // The reply Alipay expects.
  const reply={};const res={status(code){reply.status=code;return this;},type(t){reply.type=t;return this;},send(text){reply.text=text;return this;}};
  provider.acknowledge(res,{ok:true});assert.deepEqual(reply,{status:200,type:'text/plain',text:'success'});
  provider.acknowledge(res,{ok:false});assert.deepEqual(reply,{status:400,type:'text/plain',text:'failure'});
});

test('plans: Alipay only with CNY, whole-unit currencies, months 1–36, codes',()=>{
  const base={code:'year_cny',name_zh:'一年',name_en:'One year',months:12,amount:'1999',currency:'cny',providers:['stripe','alipay']};
  const plan=planInput(base);
  assert.deepEqual({code:plan.code,amount:plan.amount,currency:plan.currency,providers:plan.providers,enabled:plan.enabled},{code:'YEAR_CNY',amount:1999,currency:'CNY',providers:['STRIPE','ALIPAY'],enabled:true});
  assert.throws(()=>planInput({...base,currency:'USD'}),{code:'PAYMENT_PLAN_ALIPAY_CNY_ONLY'});
  assert.equal(planInput({...base,currency:'USD',providers:'STRIPE'}).currency,'USD');
  assert.throws(()=>planInput({...base,currency:'JPY',providers:['STRIPE'],amount:'10.5'}),{code:'PAYMENT_PLAN_INVALID',field:'amount'});
  for(const [field,value] of [['months',0],['months',37],['months',1.5],['amount','0'],['amount','1.234'],['amount','1000000'],['code','a'],['providers',[]],['providers',['PAYPAL']],['name_zh','']])
    assert.throws(()=>planInput({...base,[field]:value}),{field},`${field}=${value}`);
});
