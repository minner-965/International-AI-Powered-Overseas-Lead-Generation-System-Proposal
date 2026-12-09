// Billing card (merchant 我的) and payment plans card (Settings) markup, migration 084.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {billingMarkup,billingReturn,billingStatus,resultState,resultMarkup,billingErrorText} from '../public/ui/v4/billing.js';
import {planBody,providerStatusMarkup,plansTableMarkup,planFormMarkup} from '../public/ui/v4/payment-plans.js';

const plans=[{code:'YEAR_CNY',name_zh:'一年',name_en:'One year',months:12,amount:1999,currency:'CNY',providers:['STRIPE','ALIPAY'],available_providers:['STRIPE','ALIPAY'],enabled:true},
  {code:'MONTH_USD',name_zh:'一个月',name_en:'One month',months:1,amount:29,currency:'USD',providers:['STRIPE'],available_providers:['STRIPE'],enabled:true}];
const data={merchant:{status:'TRIAL',trial_ends_at:'2026-12-16T00:00:00Z',paid_until:null},online_available:true,plans,payments:[],checkouts:[]};

test('billing card: status words, plans, one button per connected method with tooltips, history',()=>{
  const now=new Date('2026-12-09T00:00:00Z');
  assert.match(billingStatus(data.merchant,now)[0],/试用中/);
  assert.deepEqual(billingStatus({status:'ACTIVE',paid_until:'2027-12-09T23:59:59Z'},now).slice(0,1),['已付费到 2027-12-09']);
  assert.equal(billingStatus({status:'EXPIRED'},now)[0],'已到期');
  const html=billingMarkup(data);
  assert.match(html,/name="plan_code" value="YEAR_CNY" checked/);
  assert.equal((html.match(/data-pay="/g)||[]).length,2);
  assert.match(html,/data-pay="STRIPE"[^>]*data-tip=[\s\S]*银行卡[\s\S]*data-pay="ALIPAY"[^>]*data-tip=[\s\S]*支付宝/);
  assert.match(html,/¥1,999/);assert.match(html,/还没有付款记录/);
  const usd=billingMarkup(data,{selected:'MONTH_USD'});
  assert.equal((usd.match(/data-pay="/g)||[]).length,1,'USD plan: Stripe only');
  const off=billingMarkup({...data,online_available:false,plans:plans.map(plan=>({...plan,available_providers:[]}))});
  assert.match(off,/在线支付暂未开通，请联系 SIM 付款/);assert.doesNotMatch(off,/data-pay=|<button|<input/);
  const history=billingMarkup({...data,payments:[{paid_at:'2026-12-09',method:'ALIPAY',amount:1999,currency:'CNY',paid_until:'2027-12-09'}],checkouts:[{status:'EXPIRED',provider:'STRIPE',amount:29,currency:'USD',created_at:'2026-12-08'}]});
  assert.match(history,/支付宝[\s\S]*¥1,999[\s\S]*2027-12-09/);assert.match(history,/已过期/);
});

test('coming back: only ?billing=success|cancel with a checkout id; result states',()=>{
  assert.deepEqual(billingReturn('?billing=success&checkout=0B6F3A5E-1111-4222-8333-944445555666'),{kind:'success',checkout:'0b6f3a5e-1111-4222-8333-944445555666'});
  assert.equal(billingReturn('?billing=paid&checkout=x'),null);assert.equal(billingReturn(''),null);
  assert.equal(resultState({status:'PAID'}),'PAID');assert.equal(resultState({status:'CREATED'}),'WAITING');
  assert.equal(resultState({status:'CREATED'},{timedOut:true}),'PROCESSING');assert.equal(resultState({status:'EXPIRED'}),'UNFINISHED');
  assert.match(resultMarkup('PAID',{paid_until:'2027-12-09T23:59:59Z'}),/付款成功[\s\S]*2027-12-09/);
  assert.match(resultMarkup('PROCESSING'),/处理中/);assert.match(resultMarkup('UNFINISHED'),/未完成/);
  assert.match(billingErrorText('PAYMENT_PUBLIC_URL_MISSING')[0],/暂未开通/);
});

test('plans card: provider status shows setting names only, table, form checks',()=>{
  const status=providerStatusMarkup([{code:'STRIPE',listed:true,connected:true,missing:[]},{code:'ALIPAY',listed:true,connected:false,missing:['ALIPAY_PUBLIC_KEY']}],false);
  assert.match(status,/已连接/);assert.match(status,/缺少：ALIPAY_PUBLIC_KEY/);assert.match(status,/PUBLIC_BASE_URL/);
  assert.match(plansTableMarkup(plans),/YEAR_CNY[\s\S]*data-plan-edit="YEAR_CNY"[^>]*data-tip=/);
  const html=planFormMarkup(plans[0]);
  assert.match(html,/name="code" value="YEAR_CNY"[^>]*readonly/);assert.match(html,/type="submit"[^>]*data-tip=/);
  const form=fields=>({...Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,{value:v}])),enabled:{checked:true},
    querySelectorAll:()=>(fields.providers||[]).map(value=>({value}))});
  const good={code:'year_cny',name_zh:'一年',name_en:'One year',months:'12',amount:'1999',currency:'cny',sort_order:'',providers:['STRIPE','ALIPAY']};
  assert.deepEqual(planBody(form(good)).body,{code:'YEAR_CNY',name_zh:'一年',name_en:'One year',months:12,amount:'1999',currency:'CNY',providers:['STRIPE','ALIPAY'],enabled:true,sort_order:0});
  assert.match(planBody(form({...good,currency:'USD'})).problem[0],/人民币/);
  assert.match(planBody(form({...good,months:'40'})).problem[0],/1–36/);
  assert.match(planBody(form({...good,providers:[]})).problem[0],/至少/);
});

test('index.html mounts the plans card in Settings; me.js mounts billing for merchants',async()=>{
  const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
  assert.match(html,/id="payment-plans-root"/);assert.match(html,/src="\/ui\/v4\/payment-plans\.js"/);
  const me=await readFile(new URL('../public/ui/v4/me.js',import.meta.url),'utf8');
  assert.match(me,/mountBilling/);
});
