// Alipay open platform (RSA2) without the SDK (migration 084).
//   createCheckout: a signed GET URL on ALIPAY_GATEWAY for alipay.trade.page.pay (computer) or
//                   alipay.trade.wap.pay (phone); nothing is sent to Alipay until the buyer opens it.
//   verifyWebhook:  the asynchronous notify (form-encoded POST): RSA-SHA256 with the Alipay public key over all
//                   parameters except sign and sign_type, sorted by name, "k=v" joined with "&" (decoded values).
//                   The reply is plain text "success" (Alipay retries anything else).
// Keys: ALIPAY_APP_ID, ALIPAY_PRIVATE_KEY(_FILE), ALIPAY_PUBLIC_KEY(_FILE); ALIPAY_GATEWAY (default production).
import crypto from 'node:crypto';
import {readFileSync} from 'node:fs';
import {PaymentProvider,checkoutIdOrNull,webhookInvalid} from './provider.js';
import {cents,decimalText} from './money.js';

export const ALIPAY_GATEWAY='https://openapi.alipay.com/gateway.do';
export const ALIPAY_SANDBOX_GATEWAY='https://openapi-sandbox.dl.alipaydev.com/gateway.do';
const PAID=new Set(['TRADE_SUCCESS','TRADE_FINISHED']);

/** "yyyy-MM-dd HH:mm:ss" in Asia/Shanghai (UTC+8 all year, no daylight saving). */
export function alipayTimestamp(date=new Date()){
  const shifted=new Date(new Date(date).getTime()+8*3600_000).toISOString();
  return `${shifted.slice(0,10)} ${shifted.slice(11,19)}`;
}
/** The string Alipay signs: parameters sorted by name, empty values and the excluded names left out. */
export function alipaySignContent(params,exclude=['sign']){
  return Object.keys(params).filter(key=>!exclude.includes(key)&&params[key]!==undefined&&params[key]!==null&&String(params[key])!=='')
    .sort().map(key=>`${key}=${params[key]}`).join('&');
}
export const alipaySign=(content,privateKey)=>crypto.sign('RSA-SHA256',Buffer.from(content,'utf8'),privateKey).toString('base64');
export const alipayVerify=(content,signature,publicKey)=>{
  try{return crypto.verify('RSA-SHA256',Buffer.from(content,'utf8'),publicKey,Buffer.from(String(signature||''),'base64'));}catch{return false;}
};

/** A key from PEM text or bare base64 (PKCS#8 / PKCS#1 private, SPKI / PKCS#1 public). Throws when unusable. */
export function alipayKey(text,kind){
  const value=String(text||'').trim();
  if(!value)return null;
  if(value.includes('-----BEGIN'))return kind==='private'?crypto.createPrivateKey(value):crypto.createPublicKey(value);
  const der=Buffer.from(value.replace(/\s+/g,''),'base64');
  const types=kind==='private'?['pkcs8','pkcs1']:['spki','pkcs1'];
  for(const type of types){
    try{return kind==='private'?crypto.createPrivateKey({key:der,format:'der',type}):crypto.createPublicKey({key:der,format:'der',type});}catch{/* next */}
  }
  throw new Error(`ALIPAY_${kind.toUpperCase()}_KEY is not a valid RSA key`);
}
const setting=(env,name)=>{
  if(env[name])return String(env[name]);
  if(env[`${name}_FILE`]){try{return readFileSync(String(env[`${name}_FILE`]),'utf8');}catch{return '';}}
  return '';
};
const MOBILE=/Mobi|Android|iPhone|iPad|iPod|HarmonyOS/i;
export const alipayDevice=(device,userAgent='')=>{
  const value=String(device||'').toLowerCase();
  if(value==='mobile'||value==='phone'||value==='wap')return 'mobile';
  if(value==='desktop'||value==='pc')return 'desktop';
  return MOBILE.test(String(userAgent||''))?'mobile':'desktop';
};
export const outTradeNo=checkoutId=>String(checkoutId).replaceAll('-','');

export class AlipayProvider extends PaymentProvider{
  constructor(env=process.env,{now=()=>new Date()}={}){
    super('alipay');
    this.appId=String(env.ALIPAY_APP_ID||'').trim();
    this.gateway=String(env.ALIPAY_GATEWAY||'').trim()||ALIPAY_GATEWAY;
    this.problems=[];
    const load=(name,kind)=>{try{return alipayKey(setting(env,name),kind);}catch{this.problems.push(name);return null;}};
    this.privateKey=load('ALIPAY_PRIVATE_KEY','private');
    this.publicKey=load('ALIPAY_PUBLIC_KEY','public');
    this.now=now;
  }
  get missing(){return [...(this.appId?[]:['ALIPAY_APP_ID']),...(this.privateKey?[]:['ALIPAY_PRIVATE_KEY']),...(this.publicKey?[]:['ALIPAY_PUBLIC_KEY'])];}
  get connected(){return this.missing.length===0&&/^https:\/\//.test(this.gateway);}

  /** Signed request parameters for page.pay / wap.pay. */
  requestParams({checkout,plan,baseUrl,device='desktop'}){
    const mobile=device==='mobile';
    const amount=cents(checkout.amount);
    const returnUrl=`${baseUrl}/?billing=success&checkout=${checkout.id}#me`;
    const biz={out_trade_no:outTradeNo(checkout.id),total_amount:decimalText(amount),
      subject:`SIM外贸获客系统 ${plan?.name_zh||checkout.plan_code}`.slice(0,120),
      product_code:mobile?'QUICK_WAP_WAY':'FAST_INSTANT_TRADE_PAY',timeout_express:'30m',
      ...(mobile?{quit_url:`${baseUrl}/?billing=cancel&checkout=${checkout.id}#me`}:{})};
    const params={app_id:this.appId,method:mobile?'alipay.trade.wap.pay':'alipay.trade.page.pay',format:'JSON',charset:'utf-8',sign_type:'RSA2',
      timestamp:alipayTimestamp(this.now()),version:'1.0',notify_url:`${baseUrl}/api/webhooks/payments/alipay`,return_url:returnUrl,
      biz_content:JSON.stringify(biz)};
    params.sign=alipaySign(alipaySignContent(params),this.privateKey);
    return params;
  }

  async createCheckout({checkout,plan,baseUrl,device}){
    this.requireConnected();
    if(String(checkout.currency).trim()!=='CNY')throw Object.assign(new Error('Alipay takes CNY plans only'),{code:'PAYMENT_CURRENCY_NOT_SUPPORTED',status:409});
    const params=this.requestParams({checkout,plan,baseUrl,device});
    return{url:`${this.gateway}?${new URLSearchParams(params).toString()}`,external_session_id:outTradeNo(checkout.id)};
  }

  async verifyWebhook({rawBody}){
    this.requireConnected();
    if(!Buffer.isBuffer(rawBody)&&typeof rawBody!=='string')throw webhookInvalid('RAW_BODY_MISSING');
    const params=Object.fromEntries(new URLSearchParams(Buffer.isBuffer(rawBody)?rawBody.toString('utf8'):rawBody));
    return parseAlipayNotify(params,{publicKey:this.publicKey,appId:this.appId});
  }
  acknowledge(res,{ok}){res.status(ok?200:400).type('text/plain').send(ok?'success':'failure');}
}

/** Verified notify parameters → the provider-neutral callback shape; throws PAYMENT_WEBHOOK_INVALID when unsigned. */
export function parseAlipayNotify(params,{publicKey,appId}){
  if(!params.sign)throw webhookInvalid('SIGNATURE_MISSING');
  if(params.sign_type&&params.sign_type!=='RSA2')throw webhookInvalid('SIGN_TYPE_UNSUPPORTED');
  if(!alipayVerify(alipaySignContent(params,['sign','sign_type']),params.sign,publicKey))throw webhookInvalid('SIGNATURE_MISMATCH');
  const eventId=String(params.notify_id||'').trim();
  if(!eventId)throw webhookInvalid('EVENT_ID_MISSING');
  const status=String(params.trade_status||'');
  const parsed={event_id:eventId.slice(0,200),event_type:`trade_status.${status||'UNKNOWN'}`.slice(0,100),kind:'IGNORE',
    checkout_id:checkoutIdOrNull(params.out_trade_no),amount_cents:cents(params.total_amount),
    // The notify carries no currency for a CNY trade; trans_currency appears only for foreign-currency trades.
    currency:String(params.trans_currency||'CNY').toUpperCase(),
    external_session_id:params.out_trade_no?String(params.out_trade_no).slice(0,200):null,
    external_payment_id:params.trade_no?String(params.trade_no).slice(0,200):null,
    problem:params.app_id!==appId?'ACCOUNT_MISMATCH':null,detail:{trade_status:status||null}};
  if(PAID.has(status))parsed.kind='PAID';
  else if(status==='TRADE_CLOSED')parsed.kind='EXPIRED';
  return parsed;
}
