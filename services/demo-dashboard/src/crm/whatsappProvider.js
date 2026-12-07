// WhatsApp Business Platform (Cloud API) — provider slot, not connected.
//
// Today WhatsApp works as click-to-chat only (src/crm/chatChannels.js): the page opens wa.me in the
// user's own WhatsApp and the server sends nothing. Sending from the server would use the official
// WhatsApp Business Platform, which needs, before any code is switched on:
//   - a Meta business account (verified business) and a WhatsApp Business Account,
//   - a phone number registered to that account (not in use in the WhatsApp app) and its access token,
//   - message templates approved by Meta for any message outside the 24-hour customer-service window,
//   - a webhook endpoint with the app secret, to receive delivery status and incoming messages.
// Only the official platform may be used; unofficial clients that drive a personal WhatsApp account are
// against WhatsApp's terms and get numbers banned.
//
// WHATSAPP_PROVIDER selects the implementation (unset = none). Same pattern as src/merchant/payments/index.js.
const fail=(code,message,status=503)=>Object.assign(new Error(message),{code,status});

/**
 * Interface a connected provider implements.
 *   sendTemplate({to, template, language, parameters}) -> {message_id}
 *     to: E.164 number; template: an approved template name; parameters: body variables in order.
 *   verifyWebhook({headers, rawBody, query}) -> null (ignore) or
 *     {challenge} for the subscription handshake, or {events:[{type, message_id, from, status, at}]}
 */
export class WhatsAppProvider{
  constructor(name){this.name=name;}
  get connected(){return false;}
  async sendTemplate(){throw fail('WHATSAPP_PROVIDER_NOT_CONNECTED','WhatsApp sending is not connected yet');}
  async verifyWebhook(){throw fail('WHATSAPP_PROVIDER_NOT_CONNECTED','WhatsApp sending is not connected yet');}
}
/** Placeholder until the business account, number and templates above exist. */
class NotConnectedWhatsAppProvider extends WhatsAppProvider{}

const PROVIDERS=Object.freeze({cloud_api:name=>new NotConnectedWhatsAppProvider(name)});
/** The configured provider, or null when WHATSAPP_PROVIDER is unset or unknown. */
export function whatsappProviderFrom(env=process.env){
  const name=String(env.WHATSAPP_PROVIDER||'').trim().toLowerCase();
  return PROVIDERS[name]?PROVIDERS[name](name):null;
}
