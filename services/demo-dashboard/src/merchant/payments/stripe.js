// Stripe Checkout without the SDK (migration 084).
//   createCheckout: POST https://api.stripe.com/v1/checkout/sessions (form-encoded, Idempotency-Key = checkout id)
//   verifyWebhook:  Stripe-Signature "t=…,v1=…[,v1=…]" = HMAC-SHA256(STRIPE_WEBHOOK_SECRET, `${t}.${rawBody}`), 300 s tolerance
// Keys: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET; optional STRIPE_PAYMENT_METHOD_TYPES (card,alipay,wechat_pay).
import crypto from 'node:crypto';
import {PaymentProvider,checkoutIdOrNull,providerError,webhookInvalid} from './provider.js';
import {centsFromStripe,stripeMinorUnits} from './money.js';

export const STRIPE_API='https://api.stripe.com/v1';
export const STRIPE_TOLERANCE_SECONDS=300;
// Checkout Session events this integration acts on (register exactly these for the endpoint).
export const STRIPE_EVENTS=Object.freeze(['checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed','checkout.session.expired']);

/** Stripe's form encoding: nested objects and arrays as a[b][0]=… (keys in insertion order). */
export function stripeForm(value,prefix='',out=new URLSearchParams()){
  if(value===undefined||value===null)return out;
  if(Array.isArray(value)){value.forEach((item,index)=>stripeForm(item,`${prefix}[${index}]`,out));return out;}
  if(typeof value==='object'){for(const [key,item] of Object.entries(value))stripeForm(item,prefix?`${prefix}[${key}]`:key,out);return out;}
  out.append(prefix,String(value));
  return out;
}

/** "t=…,v1=…,v1=…" → {t, v1:[…]}; unknown entries are ignored (Stripe may add debug entries). */
export function parseStripeSignature(header){
  const result={t:null,v1:[]};
  for(const part of String(header||'').split(',')){
    const at=part.indexOf('=');if(at<1)continue;
    const key=part.slice(0,at).trim(),value=part.slice(at+1).trim();
    if(key==='t'&&/^\d{1,12}$/.test(value))result.t=Number(value);
    else if(key==='v1'&&/^[0-9a-f]{64}$/i.test(value))result.v1.push(value.toLowerCase());
  }
  return result;
}
export const stripeSignature=(secret,timestamp,rawBody)=>crypto.createHmac('sha256',secret).update(`${timestamp}.`).update(Buffer.isBuffer(rawBody)?rawBody:Buffer.from(String(rawBody),'utf8')).digest('hex');

/** True when one v1 entry matches and the timestamp is within the tolerance; otherwise throws PAYMENT_WEBHOOK_INVALID. */
export function verifyStripeSignature({header,rawBody,secret,nowSeconds=Math.floor(Date.now()/1000),tolerance=STRIPE_TOLERANCE_SECONDS}){
  if(!secret)throw webhookInvalid('SECRET_MISSING');
  if(!Buffer.isBuffer(rawBody)&&typeof rawBody!=='string')throw webhookInvalid('RAW_BODY_MISSING');
  const {t,v1}=parseStripeSignature(header);
  if(t===null||!v1.length)throw webhookInvalid('SIGNATURE_HEADER_INVALID');
  if(Math.abs(nowSeconds-t)>tolerance)throw webhookInvalid('TIMESTAMP_OUT_OF_TOLERANCE');
  const expected=Buffer.from(stripeSignature(secret,t,rawBody),'hex');
  if(!v1.some(value=>{const given=Buffer.from(value,'hex');return given.length===expected.length&&crypto.timingSafeEqual(given,expected);}))
    throw webhookInvalid('SIGNATURE_MISMATCH');
  return true;
}

const listOf=value=>String(value||'').split(',').map(part=>part.trim().toLowerCase()).filter(Boolean);
const KNOWN_METHOD=/^[a-z_]{2,40}$/;

export class StripeProvider extends PaymentProvider{
  constructor(env=process.env,{fetchImpl=globalThis.fetch,now=()=>new Date(),timeoutMs=15_000}={}){
    super('stripe');
    this.secretKey=String(env.STRIPE_SECRET_KEY||'').trim();
    this.webhookSecret=String(env.STRIPE_WEBHOOK_SECRET||'').trim();
    this.methodTypes=listOf(env.STRIPE_PAYMENT_METHOD_TYPES).filter(type=>KNOWN_METHOD.test(type));
    Object.assign(this,{fetchImpl,now,timeoutMs});
  }
  get missing(){return [...(this.secretKey?[]:['STRIPE_SECRET_KEY']),...(this.webhookSecret?[]:['STRIPE_WEBHOOK_SECRET'])];}
  get connected(){return this.missing.length===0;}
  get liveKey(){return /^(sk|rk)_live_/.test(this.secretKey);}

  /** Request body for POST /v1/checkout/sessions (exported for tests through the instance). */
  sessionParams({checkout,plan,baseUrl}){
    const currency=String(checkout.currency).trim().toLowerCase();
    const params={
      mode:'payment',
      client_reference_id:checkout.id,
      line_items:[{price_data:{currency,unit_amount:stripeMinorUnits(checkout.amount,checkout.currency),
        product_data:{name:`SIM外贸获客系统 · ${plan?.name_zh||checkout.plan_code} / SIM Overseas Prospecting · ${plan?.name_en||checkout.plan_code}`.slice(0,250)}},quantity:1}],
      metadata:{checkout_id:checkout.id,merchant_id:checkout.merchant_id,plan_code:checkout.plan_code},
      payment_intent_data:{metadata:{checkout_id:checkout.id,merchant_id:checkout.merchant_id}},
      success_url:`${baseUrl}/?billing=success&checkout=${checkout.id}#me`,
      cancel_url:`${baseUrl}/?billing=cancel&checkout=${checkout.id}#me`,
      expires_at:Math.floor(new Date(checkout.expires_at).getTime()/1000)
    };
    if(this.methodTypes.length){
      params.payment_method_types=this.methodTypes;
      if(this.methodTypes.includes('wechat_pay'))params.payment_method_options={wechat_pay:{client:'web'}};
    }
    return params;
  }

  async createCheckout({checkout,plan,baseUrl}){
    this.requireConnected();
    const body=stripeForm(this.sessionParams({checkout,plan,baseUrl}));
    let response,json=null;
    try{
      response=await this.fetchImpl(`${STRIPE_API}/checkout/sessions`,{method:'POST',
        headers:{authorization:`Bearer ${this.secretKey}`,'content-type':'application/x-www-form-urlencoded','idempotency-key':`sim-checkout-${checkout.id}`},
        body:body.toString(),signal:AbortSignal.timeout(this.timeoutMs)});
      try{json=await response.json();}catch{json=null;}
    }catch(error){throw providerError('STRIPE',error?.name==='TimeoutError'?'TIMEOUT':'NETWORK');}
    if(!response.ok)throw providerError('STRIPE',String(json?.error?.code||json?.error?.type||`HTTP_${response.status}`).slice(0,60));
    if(!json?.id||!/^https:\/\//.test(String(json.url||'')))throw providerError('STRIPE','NO_URL');
    return{url:json.url,external_session_id:String(json.id)};
  }

  async verifyWebhook({headers={},rawBody}){
    this.requireConnected();
    verifyStripeSignature({header:headers['stripe-signature'],rawBody,secret:this.webhookSecret,nowSeconds:Math.floor(this.now().getTime()/1000)});
    let event;
    try{event=JSON.parse(Buffer.isBuffer(rawBody)?rawBody.toString('utf8'):String(rawBody));}catch{throw webhookInvalid('BODY_NOT_JSON');}
    if(!event||typeof event!=='object'||typeof event.id!=='string'||!event.id)throw webhookInvalid('EVENT_ID_MISSING');
    return parseStripeEvent(event,{liveKey:this.liveKey});
  }
}

/** A verified Stripe event → the provider-neutral callback shape. */
export function parseStripeEvent(event,{liveKey=false}={}){
  const type=String(event.type||'');
  const session=event.data?.object||{};
  const base={event_id:String(event.id).slice(0,200),event_type:type.slice(0,100),kind:'IGNORE',checkout_id:null,amount_cents:null,currency:null,
    external_session_id:null,external_payment_id:null,problem:null,detail:{livemode:event.livemode===true}};
  if(!STRIPE_EVENTS.includes(type)||session.object!=='checkout.session')return base;
  const fromReference=checkoutIdOrNull(session.client_reference_id),fromMetadata=checkoutIdOrNull(session.metadata?.checkout_id);
  const currency=String(session.currency||'').toUpperCase();
  const parsed={...base,checkout_id:fromReference||fromMetadata,currency:currency||null,
    amount_cents:session.amount_total==null?null:centsFromStripe(session.amount_total,currency),
    external_session_id:typeof session.id==='string'?session.id.slice(0,200):null,
    external_payment_id:(typeof session.payment_intent==='string'?session.payment_intent:session.payment_intent?.id||null)?.slice(0,200)||null,
    detail:{...base.detail,payment_status:session.payment_status||null}};
  if(fromReference&&fromMetadata&&fromReference!==fromMetadata)parsed.problem='REFERENCE_CONFLICT';
  else if(event.livemode!==undefined&&Boolean(event.livemode)!==liveKey)parsed.problem='ACCOUNT_MISMATCH';
  if(type==='checkout.session.completed'||type==='checkout.session.async_payment_succeeded')
    parsed.kind=session.payment_status==='paid'?'PAID':'IGNORE';
  else if(type==='checkout.session.expired')parsed.kind='EXPIRED';
  else if(type==='checkout.session.async_payment_failed')parsed.kind='FAILED';
  return parsed;
}
