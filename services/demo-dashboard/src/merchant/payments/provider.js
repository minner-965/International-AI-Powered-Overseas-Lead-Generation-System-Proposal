// Base class every online payment provider extends (migration 084). No provider SDK: each one talks to its
// gateway with Node fetch / node:crypto (docs/REUSE_CANDIDATE_REGISTRY.md, "Online payment").
import {fail} from '../MerchantService.js';

/**
 * Interface every online provider implements.
 *   name / code              'stripe' / 'STRIPE'
 *   connected / missing      true only when every key is set; missing lists the absent setting names (never values)
 *   createCheckout({checkout, plan, baseUrl, device}) -> {url, external_session_id}
 *   verifyWebhook({headers, rawBody}) -> parsed callback, or throws PAYMENT_WEBHOOK_INVALID (400) when the
 *     signature (or the body) cannot be trusted. Parsed callback:
 *     {event_id, event_type, kind: PAID | EXPIRED | FAILED | IGNORE, checkout_id, amount_cents, currency,
 *      external_session_id, external_payment_id, problem: null | 'ACCOUNT_MISMATCH' | 'REFERENCE_CONFLICT' | ...}
 *   acknowledge(res, {ok, status, body}) writes the reply the provider expects.
 */
export class PaymentProvider{
  constructor(name){this.name=name;this.code=String(name).toUpperCase();}
  get connected(){return false;}
  get missing(){return [];}
  async createCheckout(){throw fail('PAYMENT_PROVIDER_NOT_CONNECTED','Online payment is not connected yet',503);}
  async verifyWebhook(){throw fail('PAYMENT_PROVIDER_NOT_CONNECTED','Online payment is not connected yet',503);}
  acknowledge(res,{ok,status=ok?200:400,body={}}={}){res.status(status).json(body);}
  requireConnected(){if(!this.connected)throw fail('PAYMENT_PROVIDER_NOT_CONNECTED','Online payment is not connected yet',503);}
}

export const webhookInvalid=(reason,message='The payment callback could not be verified')=>fail('PAYMENT_WEBHOOK_INVALID',message,400,{reason});
export const providerError=(provider,reason,status=502)=>fail('PAYMENT_PROVIDER_ERROR','The payment provider did not accept the request; please try again',status,{provider,reason});
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const checkoutIdOrNull=value=>{
  const text=String(value??'').trim();
  if(UUID.test(text))return text.toLowerCase();
  // Alipay out_trade_no: the checkout id without dashes.
  if(/^[0-9a-f]{32}$/i.test(text))return `${text.slice(0,8)}-${text.slice(8,12)}-${text.slice(12,16)}-${text.slice(16,20)}-${text.slice(20)}`.toLowerCase();
  return null;
};
