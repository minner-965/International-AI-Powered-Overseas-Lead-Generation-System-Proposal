// WhatsApp click-to-chat (migration 083). Nothing is sent by the server: the page opens
// https://wa.me/<number>?text=<message> in the user's own WhatsApp, and the chat is then logged as a
// normal WHATSAPP activity with the number used (opportunity_activities.channel_address, E.164).
// Numbers are normalised with libphonenumber-js (already a dependency, see src/platform/PhoneService.js).
import {getCountryCallingCode,parsePhoneNumberFromString} from 'libphonenumber-js';
import {companyVisible} from '../merchant/scope.js';
import {crmUuid} from './repository.js';

export const WA_TEXT_MAX=1000;
export const E164=/^\+[1-9][0-9]{6,14}$/;
const fail=(code,message,status=400,extra={})=>Object.assign(new Error(message),{code,status,...extra});

/** Two-letter ISO country (not XX), or undefined. */
export function countryHint(value){
  const code=String(value??'').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code)&&code!=='XX'?code:undefined;
}

/** "+971" for AE, or null when the country is unknown to the phone metadata. */
export function callingCodeOf(country){
  const code=countryHint(country);
  if(!code)return null;
  try{return `+${getCountryCallingCode(code)}`;}catch{return null;}
}

/**
 * Raw input ("050 123 4567", "+971 50 123 4567", "00971501234567") -> E.164 ("+971501234567").
 * A number without + or 00 needs the company's country. Throws CRM_PHONE_INVALID.
 */
export function normalizeWhatsAppNumber(raw,countryCode=undefined){
  const text=String(raw??'').replace(/[\u0000-\u001f\u007f]/g,'').trim();
  const invalid=()=>fail('CRM_PHONE_INVALID','Enter a valid phone number with the country code, for example +971 50 123 4567',400,{field:'channel_address'});
  if(!text||text.length>40||!/^[+0-9()\s.\-/]+$/.test(text))throw invalid();
  const input=text.startsWith('00')?`+${text.slice(2)}`:text;
  const country=countryHint(countryCode);
  if(!input.startsWith('+')&&!country)throw invalid();
  let parsed=null;
  try{parsed=country?parsePhoneNumberFromString(input,country):parsePhoneNumberFromString(input);}catch{parsed=null;}
  if(!parsed||!parsed.isValid()||!E164.test(parsed.number))throw invalid();
  return parsed.number;
}

/** "+971 50 123 4567" for display; falls back to the E.164 form. */
export function displayNumber(e164){
  try{return parsePhoneNumberFromString(e164)?.formatInternational()||e164;}catch{return e164;}
}

/** Prefilled message, at most WA_TEXT_MAX characters (whole characters, never half a surrogate pair). */
export function waText(text){
  const chars=Array.from(String(text??'').replace(/\r\n/g,'\n'));
  return chars.length>WA_TEXT_MAX?chars.slice(0,WA_TEXT_MAX).join(''):chars.join('');
}

/** https://wa.me/<digits>?text=<encoded>; same result as waLink() in public/ui/v4/whatsapp-chat.js. */
export function waLink(e164,text=''){
  if(!E164.test(String(e164||'')))throw fail('CRM_PHONE_INVALID','The number must be in international format',400,{field:'channel_address'});
  const message=waText(text);
  return `https://wa.me/${e164.slice(1)}${message?`?text=${encodeURIComponent(message)}`:''}`;
}

// Contact statuses that may be used to reach the company (same as the contact queue, src/phase7/repository.js).
const USABLE_CONTACTS_SQL=`((dc.contact_type='BUSINESS_WHATSAPP' AND dc.verification_status IN('VALID','PUBLICLY_OBSERVED','BUSINESS_WHATSAPP_OBSERVED'))
  OR (dc.contact_type='BUSINESS_PHONE' AND dc.verification_status IN('VALID','PUBLICLY_OBSERVED','FORMAT_VALID')))`;

export class ChatChannelService{
  constructor({pool}){this.pool=pool;}

  /**
   * Known numbers for a company: its business WhatsApp numbers first, then numbers this owner used in
   * earlier WhatsApp chats (most recent first), then business phone numbers. Deduped by E.164.
   * `check` (optional raw input) is normalised with the company's country as a hint.
   */
  async numbers(companyId,scope=null,{check=undefined}={}){
    const id=crmUuid(companyId,'company_id');
    if(!await companyVisible(this.pool,scope,id))throw fail('CRM_COMPANY_NOT_FOUND','Company not found',404);
    const company=(await this.pool.query('SELECT id,company_name,country_code FROM leadgen.companies WHERE id=$1',[id])).rows[0];
    if(!company)throw fail('CRM_COMPANY_NOT_FOUND','Company not found',404);
    const country=countryHint(company.country_code);
    const owner=scope?.merchantId??null;
    const [contacts,used]=await Promise.all([
      this.pool.query(`SELECT dc.contact_type,dc.contact_value_normalized,dc.contact_value_raw
        FROM leadgen.decision_maker_contacts dc JOIN leadgen.decision_makers dm ON dm.id=dc.decision_maker_id
        WHERE dm.company_id=$1 AND dc.company_id=$1 AND dm.lifecycle_status='ACTIVE' AND ${USABLE_CONTACTS_SQL}
        ORDER BY (dc.contact_type='BUSINESS_WHATSAPP') DESC,dc.created_at LIMIT 50`,[id]),
      this.pool.query(`SELECT channel_address,max(coalesce(occurred_at,created_at)) last_used_at FROM leadgen.opportunity_activities
        WHERE company_id=$1 AND merchant_id IS NOT DISTINCT FROM $2::uuid AND activity_type='WHATSAPP' AND channel_address IS NOT NULL
        GROUP BY channel_address ORDER BY 2 DESC LIMIT 20`,[id,owner])]);
    const byNumber=new Map();
    for(const row of contacts.rows){
      let e164;
      try{e164=normalizeWhatsAppNumber(row.contact_value_normalized||row.contact_value_raw,country);}catch{continue;}
      if(!byNumber.has(e164))byNumber.set(e164,{e164,display:displayNumber(e164),source:row.contact_type==='BUSINESS_WHATSAPP'?'WHATSAPP':'PHONE',last_used_at:null});
    }
    for(const row of used.rows){
      const known=byNumber.get(row.channel_address);
      if(known){known.last_used_at=row.last_used_at;continue;}
      byNumber.set(row.channel_address,{e164:row.channel_address,display:displayNumber(row.channel_address),source:'USED',last_used_at:row.last_used_at});
    }
    const rank=item=>item.source==='WHATSAPP'?0:item.last_used_at?1:2;
    const items=[...byNumber.values()].sort((a,b)=>rank(a)-rank(b)||(new Date(b.last_used_at||0)-new Date(a.last_used_at||0)));
    const result={company_id:id,company_name:company.company_name,country_code:country||null,calling_code:callingCodeOf(country),items};
    if(check!==undefined&&check!==null&&String(check).trim()){
      try{const e164=normalizeWhatsAppNumber(check,country);result.check={ok:true,e164,display:displayNumber(e164)};}
      catch(error){result.check={ok:false,code:error.code||'CRM_PHONE_INVALID'};}
    }
    return result;
  }
}

/**
 * Optional channel_address of a manual activity: only for WHATSAPP, normalised to E.164 with the
 * company's country as a hint. undefined/empty -> null.
 */
export function channelAddressInput(value,activityType,countryCode){
  if(value===undefined||value===null||String(value).trim()==='')return null;
  if(String(activityType||'').toUpperCase()!=='WHATSAPP')
    throw fail('CRM_CHANNEL_ADDRESS_NOT_ALLOWED','A chat number can only be attached to a WhatsApp activity',400,{field:'channel_address'});
  return normalizeWhatsAppNumber(value,countryCode);
}
