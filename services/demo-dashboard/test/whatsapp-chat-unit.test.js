// WhatsApp click-to-chat: number normalisation, wa.me links (server and page agree), activity input rules
// and the not-connected provider slot. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {callingCodeOf,channelAddressInput,displayNumber,normalizeWhatsAppNumber,waLink,waText,WA_TEXT_MAX,ChatChannelService} from '../src/crm/chatChannels.js';
import {waLink as pageWaLink,numbersMarkup,greeting} from '../public/ui/v4/whatsapp-chat.js';
import {whatsappProviderFrom,WhatsAppProvider} from '../src/crm/whatsappProvider.js';
import {CrmService} from '../src/crm/service.js';

test('normalises international and local numbers to E.164, UAE included',()=>{
  assert.equal(normalizeWhatsAppNumber('+971 50 123 4567'),'+971501234567');
  assert.equal(normalizeWhatsAppNumber('050 123 4567','AE'),'+971501234567','UAE mobile with trunk 0');
  assert.equal(normalizeWhatsAppNumber('50-123-4567','ae'),'+971501234567','lower-case country hint');
  assert.equal(normalizeWhatsAppNumber('00971501234567'),'+971501234567','00 international prefix');
  assert.equal(normalizeWhatsAppNumber('04 123 4567','AE'),'+97141234567','Dubai landline');
  assert.equal(normalizeWhatsAppNumber('(202) 555-0143','US'),'+12025550143');
  assert.equal(normalizeWhatsAppNumber('+44 20 7946 0958','AE'),'+442079460958','explicit country code wins over the hint');
  for(const bad of ['','12','050 123 4567','abc','+971 50 123 4567 ext','+0 123 456 789','x'.repeat(50),'+971<script>'])
    assert.throws(()=>normalizeWhatsAppNumber(bad,bad==='050 123 4567'?undefined:'AE'),{code:'CRM_PHONE_INVALID'},bad);
  assert.throws(()=>normalizeWhatsAppNumber('050 123 4567','XX'),{code:'CRM_PHONE_INVALID'},'unknown country is no hint');
  assert.equal(displayNumber('+971501234567'),'+971 50 123 4567');
  assert.equal(callingCodeOf('AE'),'+971');assert.equal(callingCodeOf('XX'),null);assert.equal(callingCodeOf(''),null);
});

test('wa.me link: digits only, message encoded and capped; the page builds the same link',()=>{
  assert.equal(waLink('+971501234567'),'https://wa.me/971501234567');
  const message='Hello Al Noor & Sons team, 你好 👋\nPrice? 50% off #1';
  const link=waLink('+971501234567',message);
  assert.equal(link,`https://wa.me/971501234567?text=${encodeURIComponent(message)}`);
  assert.equal(new URL(link).searchParams.get('text'),message,'round-trips through URL parsing');
  assert.equal(pageWaLink('+971501234567',message),link);
  const long='🙂'.repeat(WA_TEXT_MAX+20);
  assert.equal(Array.from(waText(long)).length,WA_TEXT_MAX,'whole characters, no half surrogate');
  assert.equal(pageWaLink('+971501234567',long),waLink('+971501234567',long));
  assert.throws(()=>waLink('971501234567','x'),{code:'CRM_PHONE_INVALID'});
  assert.equal(pageWaLink('0501234567','x'),null);
  assert.equal(greeting('Al Noor'),'Hello Al Noor team, ');
});

test('chat number attaches to WhatsApp activities only',async()=>{
  assert.equal(channelAddressInput(undefined,'CALL','AE'),null);
  assert.equal(channelAddressInput('','WHATSAPP','AE'),null);
  assert.equal(channelAddressInput('050 123 4567','whatsapp','AE'),'+971501234567');
  for(const type of ['CALL','NOTE','MEETING','EMAIL_MANUAL'])
    assert.throws(()=>channelAddressInput('+971501234567',type,'AE'),{code:'CRM_CHANNEL_ADDRESS_NOT_ALLOWED'},type);
  // Service: rejected before anything is written; a WhatsApp number is normalised with the company's country.
  const writes=[];
  const pool={query:async()=>({rows:[{country_code:'AE'}]})};
  const repository={addActivity:async(id,input)=>{writes.push(input);return{id:'a1',...input};}};
  const service=new CrmService({pool,repository,env:{}});
  const user={identity:'anna@alpha.example'};
  const opp='5f0f3d9e-8c4b-4c1e-9a55-2b8c6f1d7e01';
  await assert.rejects(service.addActivity(opp,{activity_type:'CALL',summary:'Called',channel_address:'+971501234567'},user),{code:'CRM_CHANNEL_ADDRESS_NOT_ALLOWED'});
  await assert.rejects(service.addActivity(opp,{activity_type:'WHATSAPP',summary:'Chat',channel_address:'12'},user),{code:'CRM_PHONE_INVALID'});
  await service.addActivity(opp,{activity_type:'WHATSAPP',summary:'Chat',channel_address:'050 123 4567'},user);
  await service.addActivity(opp,{activity_type:'WHATSAPP',summary:'Plain log'},user);
  assert.deepEqual(writes.map(item=>item.channel_address),['+971501234567',null]);
});

test('known numbers: WhatsApp first, used numbers, phones; deduped; check normalises with the country',async()=>{
  const company='5f0f3d9e-8c4b-4c1e-9a55-2b8c6f1d7e01';
  const pool={query:async sql=>{
    if(/FROM leadgen.companies/.test(sql))return{rows:[{id:company,company_name:'Al Noor',country_code:'AE'}]};
    if(/decision_maker_contacts/.test(sql))return{rows:[
      {contact_type:'BUSINESS_WHATSAPP',contact_value_normalized:'+971501234567'},
      {contact_type:'BUSINESS_PHONE',contact_value_normalized:'04 123 4567'},
      {contact_type:'BUSINESS_PHONE',contact_value_normalized:'050 123 4567'},
      {contact_type:'BUSINESS_PHONE',contact_value_normalized:'not a number'}]};
    if(/opportunity_activities/.test(sql))return{rows:[{channel_address:'+971559876543',last_used_at:'2026-12-01T10:00:00Z'},{channel_address:'+971501234567',last_used_at:'2026-11-01T10:00:00Z'}]};
    throw new Error(sql);
  }};
  const result=await new ChatChannelService({pool}).numbers(company,null,{check:'055 987 6543'});
  assert.deepEqual(result.items.map(item=>[item.e164,item.source]),[['+971501234567','WHATSAPP'],['+971559876543','USED'],['+97141234567','PHONE']]);
  assert.equal(result.items[0].last_used_at,'2026-11-01T10:00:00Z');
  assert.equal(result.calling_code,'+971');
  assert.deepEqual(result.check,{ok:true,e164:'+971559876543',display:'+971 55 987 6543'});
  assert.equal((await new ChatChannelService({pool}).numbers(company,null,{check:'12'})).check.ok,false);
  await assert.rejects(new ChatChannelService({pool}).numbers('nope'),{code:'CRM_INVALID_ID'});
  const markup=numbersMarkup(result);
  assert.match(markup,/value="\+971501234567" checked/);assert.match(markup,/placeholder="\+971 …"/);
  assert.match(numbersMarkup({items:[],calling_code:null}),/id="v4-wa-n-other" value="" checked/);
});

test('WhatsApp Business provider slot: none unless chosen, and not connected',async()=>{
  assert.equal(whatsappProviderFrom({}),null);
  assert.equal(whatsappProviderFrom({WHATSAPP_PROVIDER:'unofficial'}),null);
  const provider=whatsappProviderFrom({WHATSAPP_PROVIDER:'cloud_api'});
  assert.ok(provider instanceof WhatsAppProvider);assert.equal(provider.connected,false);
  await assert.rejects(provider.sendTemplate({to:'+971501234567',template:'hello'}),{code:'WHATSAPP_PROVIDER_NOT_CONNECTED'});
  await assert.rejects(provider.verifyWebhook({}),{code:'WHATSAPP_PROVIDER_NOT_CONNECTED'});
});
