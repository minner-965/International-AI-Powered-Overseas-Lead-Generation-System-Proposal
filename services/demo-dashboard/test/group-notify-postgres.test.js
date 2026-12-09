// WeCom group alerts and WhatsApp chat numbers against a throwaway PostgreSQL database built from every migration.
// Every WeCom request goes to an injected fetch double; the global fetch must never be used.
//   CRM_PIPELINE_TEST_ADMIN_URL / MERCHANT_TEST_ADMIN_URL=postgresql://postgres@127.0.0.1:55432/postgres
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {readdir,readFile} from 'node:fs/promises';
import express from 'express';
import pg from 'pg';
import {GroupNotifyService} from '../src/notify/groupNotify.js';
import {ChatChannelService} from '../src/crm/chatChannels.js';
import {createChatNotifyRouter} from '../src/crm/chatNotifyRouter.js';
import {createSecretBox} from '../src/merchant/secretBox.js';
import {MerchantService} from '../src/merchant/MerchantService.js';

const adminUrl=process.env.CRM_PIPELINE_TEST_ADMIN_URL||process.env.MERCHANT_TEST_ADMIN_URL||process.env.GLOBAL_MARKETS_TEST_ADMIN_URL||'';
const migrations=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../database/migrations');
const uuid=()=>crypto.randomUUID();
const hex=value=>crypto.createHash('sha256').update(String(value)).digest('hex');
const SIM=Object.freeze({admin:true,merchantId:null,restrict:false});
const scopeOf=merchantId=>Object.freeze({admin:false,merchantId,restrict:true});
const hookFor=key=>`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${key}`;
const KEYS={A:'aaaaaaaa-1111-4bc4-97a0-0ec2aaaa0001',B:'bbbbbbbb-2222-4bc4-97a0-0ec2bbbb0002',SIM:'cccccccc-3333-4bc4-97a0-0ec2cccc0003'};

async function withDatabase(run){
  const name=`group_notify_it_${crypto.randomBytes(4).toString('hex')}`;
  const admin=new pg.Client({connectionString:adminUrl});await admin.connect();
  try{await admin.query(`CREATE DATABASE ${name}`);}finally{await admin.end();}
  const url=new URL(adminUrl);url.pathname=`/${name}`;
  const pool=new pg.Pool({connectionString:url.toString(),max:6});
  // The forced DROP at cleanup can reach a client that is still closing; that notice is not a test failure.
  pool.on('error',()=>{});
  const realFetch=globalThis.fetch;
  globalThis.fetch=()=>{throw new Error('global fetch must not be used');};
  try{
    for(const file of (await readdir(migrations)).filter(file=>/^\d{3}_.*\.sql$/.test(file)).sort())
      await pool.query(await readFile(path.join(migrations,file),'utf8'));
    return await run(pool);
  }finally{
    globalThis.fetch=realFetch;
    await pool.end();
    const cleanup=new pg.Client({connectionString:adminUrl});await cleanup.connect();
    try{await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);}finally{await cleanup.end();}
  }
}

/** fetch double: per robot key, answers {errcode:0} unless told otherwise; records every call. */
function robotDouble(){
  const calls=[];const failing=new Map();
  const fetchImpl=async(url,init)=>{
    const key=new URL(url).searchParams.get('key');
    const content=JSON.parse(init.body).markdown.content;
    calls.push({key,content});
    const errcode=failing.get(key)||0;
    return{status:200,ok:true,json:async()=>({errcode,errmsg:errcode?'invalid webhook url':'ok'})};
  };
  return{calls,failing,fetchImpl,take(){return calls.splice(0,calls.length);}};
}

async function company(pool,{name,country='AE',merchantId=null}){
  const id=uuid();
  await pool.query(`INSERT INTO leadgen.companies(id,company_name,normalized_domain,country_code) VALUES($1,$2,$3,$4)`,[id,name,`${id.slice(0,8)}.example`,country]);
  if(merchantId)await pool.query(`INSERT INTO leadgen.merchant_companies(merchant_id,company_id,source,assigned_by) VALUES($1,$2,'ADMIN','test')`,[merchantId,id]);
  return id;
}
// Reply rows are seeded with triggers and foreign keys off; only the columns the notifier reads matter.
async function reply(pool,{companyId,merchantId=null,at,subject,intent=null,category='HUMAN_POSITIVE'}){
  const thread=uuid();const id=uuid();
  await pool.query(`INSERT INTO leadgen.outreach_threads(id,company_id,thread_token,first_touch_reservation_id,merchant_id) VALUES($1,$2,$3,$4,$5)`,[thread,companyId,hex(thread),uuid(),merchantId]);
  await pool.query(`INSERT INTO leadgen.inbound_messages(id,thread_id,provider,provider_message_id,correlation_status,from_address_hash,received_at,subject_sanitized,merchant_id)
    VALUES($1,$2,'IMAP',$3,'MATCHED',$4,$5,$6,$7)`,[id,thread,`<${id}@x>`,hex(id),at,subject,merchantId]);
  if(intent)await pool.query(`INSERT INTO leadgen.reply_classifications(inbound_message_id,intent,review_status,classifier_version,reason_codes,reply_category,classification_revision)
    VALUES($1,$2,'PENDING_REVIEW','test',ARRAY[]::text[],$3,1)`,[id,intent,category]);
  return id;
}

test('group alerts: encrypted webhook, per-owner replies, dedupe, retry and give-up, daily digest, history kept',{skip:!adminUrl},async()=>{
  await withDatabase(async pool=>{
    const robot=robotDouble();
    const box=createSecretBox(crypto.randomBytes(32).toString('hex'));
    let clock=new Date('2026-12-07T04:00:00Z');
    const service=new GroupNotifyService({pool,secretBox:box,fetchImpl:robot.fetchImpl,now:()=>clock});
    const merchants=new MerchantService({pool,env:{}});
    const alpha=(await merchants.createMerchant({company_name:'Alpha Textiles',contact_name:'Anna',login_email:'anna@alpha.example'},'admin')).merchant;
    const beta=(await merchants.createMerchant({company_name:'Beta Home',contact_name:'Ben',login_email:'ben@beta.example'},'admin')).merchant;
    const A=scopeOf(alpha.id),B=scopeOf(beta.id);

    // Settings: the key must be configured; the webhook is validated, encrypted and never returned.
    const noKey=new GroupNotifyService({pool,secretBox:createSecretBox(''),fetchImpl:robot.fetchImpl});
    await assert.rejects(noKey.save({webhook_url:hookFor(KEYS.A)},'anna',A),{code:'MERCHANT_SECRET_KEY_MISSING',status:503});
    assert.deepEqual(await noKey.run(),{status:'SKIPPED',code:'MERCHANT_SECRET_KEY_MISSING',channels:0});
    await assert.rejects(service.save({},'anna',A),{code:'GROUP_NOTIFY_WEBHOOK_REQUIRED'});
    await assert.rejects(service.save({webhook_url:'https://evil.example/cgi-bin/webhook/send?key=aaaaaaaaaa'},'anna',A),{code:'WECOM_WEBHOOK_INVALID'});
    await assert.rejects(service.save({webhook_url:hookFor(KEYS.A),events:['APPLICATION']},'anna',A),{code:'GROUP_NOTIFY_EVENTS_INVALID'},'merchants get no trial applications');
    await assert.rejects(service.save({webhook_url:hookFor(KEYS.A),timezone:'Mars/Base'},'anna',A),{code:'GROUP_NOTIFY_TIMEZONE_INVALID'});
    await assert.rejects(service.save({webhook_url:hookFor(KEYS.A),digest_hour:24},'anna',A),{code:'GROUP_NOTIFY_DIGEST_HOUR_INVALID'});
    const savedA=await service.save({webhook_url:hookFor(KEYS.A),events:['REPLY']},'anna',A);
    assert.equal(savedA.webhook_hint,'…0001');assert.deepEqual(savedA.events,['REPLY']);assert.equal(savedA.enabled,true);
    assert.deepEqual(savedA.available_events,['REPLY','TASK_DIGEST','QUOTE_STATUS']);
    assert.ok(!JSON.stringify(await service.get(A)).includes(KEYS.A.slice(0,8)),'get never returns the address');
    const stored=(await pool.query('SELECT webhook_encrypted FROM leadgen.crm_group_notify_channels WHERE merchant_id=$1',[alpha.id])).rows[0].webhook_encrypted;
    assert.match(stored,/^v1:/);assert.ok(!stored.includes(KEYS.A.slice(0,8)));
    assert.equal(box.decrypt(stored,'wecom-webhook'),hookFor(KEYS.A));
    assert.throws(()=>box.decrypt(stored,'merchant-mailbox'),{code:'MERCHANT_SECRET_INVALID'},'bound to its own purpose');
    // Update without a webhook keeps it; settings history never holds the address.
    const updated=await service.save({events:['REPLY','QUOTE_STATUS'],digest_hour:8},'anna',A);
    assert.equal(updated.webhook_hint,'…0001');assert.deepEqual(updated.events,['REPLY','QUOTE_STATUS']);assert.equal(updated.digest_hour,8);
    await service.save({events:['REPLY']},'anna',A);
    await service.save({webhook_url:hookFor(KEYS.B),events:['REPLY','TASK_DIGEST'],timezone:'Asia/Dubai',digest_hour:9},'ben',B);
    await service.save({webhook_url:hookFor(KEYS.SIM),events:['REPLY','APPLICATION']},'simon',SIM);
    assert.deepEqual((await service.get(SIM)).available_events,['REPLY','TASK_DIGEST','QUOTE_STATUS','APPLICATION']);
    const history=(await pool.query('SELECT action,detail::text detail FROM leadgen.crm_group_notify_channel_events ORDER BY changed_at')).rows;
    assert.ok(history.length>=5);
    for(const key of Object.values(KEYS))assert.ok(history.every(row=>!row.detail.includes(key.slice(0,8))),'no webhook in the settings history');
    await pool.query(`UPDATE leadgen.crm_group_notify_channels SET active_since='2026-12-06T00:00:00Z'`);

    // Data: each owner's replies, an automatic reply (skipped), a reply not classified yet, a trial application.
    const cA=await company(pool,{name:'Al Noor Trading',merchantId:alpha.id});
    const cB=await company(pool,{name:'Bravo <b>Imports</b> *Ltd*',merchantId:beta.id});
    const cS=await company(pool,{name:'Sierra Retail',country:'MX'});
    await pool.query('SET session_replication_role=replica');
    let rS1;
    try{
      await reply(pool,{companyId:cA,merchantId:alpha.id,at:'2026-12-07T01:00:00Z',subject:'Re: Price list',intent:'QUOTATION'});
      await reply(pool,{companyId:cA,merchantId:alpha.id,at:'2026-12-07T02:00:00Z',subject:'Re: Samples\nplease',intent:'SAMPLE'});
      await reply(pool,{companyId:cA,merchantId:alpha.id,at:'2026-12-07T02:30:00Z',subject:'Out of office',intent:'AUTO_REPLY',category:'AUTO_REPLY'});
      await reply(pool,{companyId:cA,merchantId:alpha.id,at:'2026-12-07T03:55:00Z',subject:'Re: Catalogue'});
      await reply(pool,{companyId:cA,merchantId:alpha.id,at:'2026-12-05T03:00:00Z',subject:'Before the robot was connected',intent:'MEETING'});
      await reply(pool,{companyId:cB,merchantId:beta.id,at:'2026-12-07T01:30:00Z',subject:'Re: [urgent] `order`',intent:'MEETING'});
      rS1=await reply(pool,{companyId:cS,at:'2026-12-07T01:45:00Z',subject:'Re: Hola',intent:'CATALOGUE'});
    }finally{await pool.query('RESET session_replication_role');}
    const app=(await pool.query(`INSERT INTO leadgen.merchant_applications(company_name,contact_name,email,country,created_at) VALUES('Gamma Exports','Gina','gina@gamma.example','Viet Nam','2026-12-07T02:00:00Z') RETURNING id`)).rows[0].id;
    // Tasks of Beta: one overdue, one due later today (Dubai), one tomorrow, one closed; Alpha has none.
    for(const [title,due,status] of [['Send revised price','2026-12-06T09:00:00Z','OPEN'],['Call buyer','2026-12-07T15:00:00Z','IN_PROGRESS'],
      ['Next week','2026-12-09T09:00:00Z','OPEN'],['Done already','2026-12-06T08:00:00Z','COMPLETED']])
      await pool.query(`INSERT INTO leadgen.sales_tasks(company_id,task_type,task_status,due_at,details,merchant_id) VALUES($1,'FOLLOW_UP',$2,$3,$4::jsonb,$5)`,
        [cB,status,due,JSON.stringify({title}),beta.id]);
    robot.failing.set(KEYS.SIM,93000);

    // Run 1, 04:00Z (08:00 in Dubai): Alpha's two classified replies, Beta's reply, SIM's robot fails once.
    const run1=await service.run();
    assert.equal(run1.status,'COMPLETED');assert.equal(run1.channels,3);
    let calls=robot.take();
    const of=key=>calls.filter(call=>call.key===key);
    assert.equal(of(KEYS.A).length,2,'two classified replies; automatic, unclassified and older ones wait or are skipped');
    assert.match(of(KEYS.A)[0].content,/Al Noor Trading/);assert.match(of(KEYS.A)[0].content,/询价 Price inquiry/);
    assert.match(of(KEYS.A)[0].content,/2026\/12\/07 09:00/,'received time in the channel time zone (Shanghai)');
    assert.match(of(KEYS.A)[1].content,/Re: Samples please/,'line breaks in a subject are flattened');
    assert.equal(of(KEYS.B).length,1,'Beta: its reply only; no digest before 09:00 Dubai');
    assert.match(of(KEYS.B)[0].content,/Bravo b Imports \/b Ltd/,'markdown and tags stripped from the company name');
    assert.match(of(KEYS.B)[0].content,/Re: urgent order/);
    for(const call of of(KEYS.A))assert.doesNotMatch(call.content,/Bravo|Sierra/,'Alpha never gets another owner\'s replies');
    for(const call of of(KEYS.B))assert.doesNotMatch(call.content,/Al Noor|Sierra/);
    assert.equal(of(KEYS.SIM).length,1,'one attempt, then the run stops for that robot');
    let sim=await service.get(SIM);
    assert.equal(sim.last_error_code,'WECOM_ERRCODE_93000');assert.equal(sim.last_sent_at,null);
    assert.ok((await service.get(A)).last_sent_at);

    // Run 2, 06:00Z (10:00 Dubai): nothing repeats; the reply that waited for its reading goes out; Beta's digest.
    clock=new Date('2026-12-07T06:00:00Z');
    await service.run();
    calls=robot.take();
    assert.equal(of(KEYS.A).length,1);assert.match(of(KEYS.A)[0].content,/Re: Catalogue/);assert.match(of(KEYS.A)[0].content,/待判断 To review/);
    assert.equal(of(KEYS.B).length,1);
    const digest=of(KEYS.B)[0].content;
    assert.match(digest,/今日待办 \/ Today's tasks · 2026-12-07/);
    assert.match(digest,/已逾期 Overdue：<font color="warning">1<\/font>/);assert.match(digest,/今天到期 Due today：<font color="info">1<\/font>/);
    assert.match(digest,/1\. Send revised price/);assert.match(digest,/2\. Call buyer/);assert.doesNotMatch(digest,/Next week|Done already/);
    assert.equal(of(KEYS.SIM).length,1,'SIM retries the same reply');

    // Run 3: the digest is sent once per local day; SIM's third failure.
    clock=new Date('2026-12-07T07:00:00Z');
    await service.run();
    calls=robot.take();
    assert.equal(of(KEYS.A).length+of(KEYS.B).length,0);assert.equal(of(KEYS.SIM).length,1);
    const failures=(await pool.query(`SELECT count(*)::int n FROM leadgen.crm_group_notify_sends WHERE merchant_id IS NULL AND event_kind='REPLY' AND event_key=$1 AND status='FAILED'`,[rS1])).rows[0].n;
    assert.equal(failures,3);

    // Run 4: that reply is given up after three failures; the next message (the application) is tried.
    await service.run();
    calls=robot.take();
    assert.equal(of(KEYS.SIM).length,1);assert.match(of(KEYS.SIM)[0].content,/新的试用申请/);assert.match(of(KEYS.SIM)[0].content,/Gamma Exports/);
    assert.doesNotMatch(of(KEYS.SIM)[0].content,/gina@/,'no applicant email in the group');
    // The robot works again: the application goes out, the given-up reply stays given up.
    robot.failing.delete(KEYS.SIM);
    await service.run();
    calls=robot.take();
    assert.equal(of(KEYS.SIM).length,1);assert.match(of(KEYS.SIM)[0].content,/Gamma Exports/);
    sim=await service.get(SIM);assert.equal(sim.last_error_code,null);assert.ok(sim.last_sent_at);
    await service.run();
    assert.equal(robot.take().length,0,'nothing left to send');
    const sent=(await pool.query(`SELECT event_kind,event_key FROM leadgen.crm_group_notify_sends WHERE status='SENT' AND merchant_id IS NULL`)).rows;
    assert.deepEqual(sent,[{event_kind:'APPLICATION',event_key:app}]);

    // Next local day in Dubai: a new digest (the overdue task is still open).
    clock=new Date('2026-12-08T06:00:00Z');
    await service.run();
    calls=robot.take();
    assert.equal(of(KEYS.B).length,1);assert.match(of(KEYS.B)[0].content,/2026-12-08/);
    assert.equal(of(KEYS.A).length,0);

    // A SENT row is unique per owner, kind and key; the send log and settings history cannot be changed.
    await assert.rejects(pool.query(`INSERT INTO leadgen.crm_group_notify_sends(merchant_id,provider,event_kind,event_key,status) VALUES($1,'WECOM','TASK_DIGEST','2026-12-08','SENT')`,[beta.id]),/duplicate/);
    await assert.rejects(pool.query(`UPDATE leadgen.crm_group_notify_sends SET status='SENT'`),/CRM_HISTORY_APPEND_ONLY/);
    await assert.rejects(pool.query(`DELETE FROM leadgen.crm_group_notify_sends`),/CRM_HISTORY_APPEND_ONLY/);
    await assert.rejects(pool.query(`DELETE FROM leadgen.crm_group_notify_channel_events`),/CRM_HISTORY_APPEND_ONLY/);

    // Quote status: Beta hears about its own accepted quote only.
    await service.save({events:['REPLY','TASK_DIGEST','QUOTE_STATUS']},'ben',B);
    await pool.query(`UPDATE leadgen.crm_group_notify_channels SET active_since='2026-12-06T00:00:00Z' WHERE merchant_id=$1`,[beta.id]);
    for(const [merchantId,companyId,no,event] of [[beta.id,cB,'Q-2026-0007','ACCEPTED'],[alpha.id,cA,'Q-2026-0001','DECLINED'],[beta.id,cB,'Q-2026-0008','ISSUED']]){
      const quote=(await pool.query(`INSERT INTO leadgen.crm_quotes(company_id,merchant_id,doc_type,doc_no,currency,total,created_by,updated_by) VALUES($1,$2,'QUOTE',$3,'USD',12500,'x','x') RETURNING id`,[companyId,merchantId,no])).rows[0].id;
      await pool.query(`INSERT INTO leadgen.crm_quote_events(quote_id,company_id,merchant_id,event,actor,created_at) VALUES($1,$2,$3,$4,'x','2026-12-08T05:00:00Z')`,[quote,companyId,merchantId,event]);
    }
    await service.run();
    calls=robot.take();
    assert.equal(of(KEYS.B).length,1);assert.match(of(KEYS.B)[0].content,/报价单 Quote 已接受 \/ Accepted/);
    assert.match(of(KEYS.B)[0].content,/Q-2026-0007/);assert.match(of(KEYS.B)[0].content,/USD 12,500\.00/);
    await service.run();assert.equal(robot.take().length,0);

    // Test message, pause, remove.
    const tested=await service.test('anna',A);
    assert.equal(tested.ok,true);assert.equal(robot.take()[0].key,KEYS.A);
    robot.failing.set(KEYS.A,93000);
    const failedTest=await service.test('anna',A);
    assert.equal(failedTest.ok,false);assert.equal(failedTest.code,'WECOM_ERRCODE_93000');assert.equal(failedTest.last_error_code,'WECOM_ERRCODE_93000');
    robot.take();
    assert.equal((await pool.query(`SELECT count(*)::int n FROM leadgen.crm_group_notify_channel_events WHERE merchant_id=$1 AND action='TESTED'`,[alpha.id])).rows[0].n,2);
    await service.save({enabled:false},'anna',A);
    assert.equal((await service.get(A)).enabled,false);
    const removed=await service.remove('anna',A);
    assert.equal(removed.removed,true);assert.equal(removed.configured,false);
    await assert.rejects(service.test('anna',A),{code:'GROUP_NOTIFY_NOT_FOUND'});
    assert.deepEqual((await pool.query(`SELECT action FROM leadgen.crm_group_notify_channel_events WHERE merchant_id=$1 ORDER BY changed_at`,[alpha.id])).rows.map(row=>row.action),
      ['SAVED','SAVED','SAVED','TESTED','TESTED','SAVED','DISABLED','REMOVED']);
    assert.equal(robot.calls.length,0);
  });
});

test('chat numbers per owner and the HTTP routes (hint only, test once per 10 s)',{skip:!adminUrl},async()=>{
  await withDatabase(async pool=>{
    const merchants=new MerchantService({pool,env:{}});
    const alpha=(await merchants.createMerchant({company_name:'Alpha Textiles',contact_name:'Anna',login_email:'anna@alpha.example'},'admin')).merchant;
    const cA=await company(pool,{name:'Al Noor Trading',merchantId:alpha.id});
    const other=await company(pool,{name:'Not Alpha'});
    const maker=(await pool.query(`INSERT INTO leadgen.decision_makers(company_id,department_name,normalized_role,market_code,verification_status) VALUES($1,'Sales','UNKNOWN','AE','REVIEW') RETURNING id`,[cA])).rows[0].id;
    for(const [type,value,status] of [['BUSINESS_PHONE','04 123 4567','PUBLICLY_OBSERVED'],['BUSINESS_WHATSAPP','+971 50 123 4567','BUSINESS_WHATSAPP_OBSERVED'],
      ['BUSINESS_PHONE','+971 55 000 0000','INVALID']])
      await pool.query(`INSERT INTO leadgen.decision_maker_contacts(decision_maker_id,company_id,contact_type,contact_value_raw,contact_value_normalized,evidence_origin,verification_status,source_url,is_generic,is_department)
        VALUES($1,$2,$3,$4,$4,'OFFICIAL_SITE_OBSERVED',$5,'https://alnoor.example/contact',false,false)`,[maker,cA,type,value,status]);
    await pool.query(`INSERT INTO leadgen.opportunity_activities(company_id,activity_type,details,idempotency_key,occurred_at,recorded_by,merchant_id,channel_address)
      VALUES($1,'WHATSAPP','{"summary":"Chat"}','t1','2026-12-01T10:00:00Z','anna',$2,'+971559876543'),
            ($1,'WHATSAPP','{"summary":"SIM chat"}','t2','2026-12-02T10:00:00Z','simon',NULL,'+971521112222')`,[cA,alpha.id]);
    await assert.rejects(pool.query(`INSERT INTO leadgen.opportunity_activities(company_id,activity_type,details,idempotency_key,channel_address) VALUES($1,'WHATSAPP','{}','t3','0501234567')`,[cA]),/check/,'only E.164 is stored');
    const chat=new ChatChannelService({pool});
    const forAlpha=await chat.numbers(cA,scopeOf(alpha.id));
    assert.deepEqual(forAlpha.items.map(item=>[item.e164,item.source]),[['+971501234567','WHATSAPP'],['+971559876543','USED'],['+97141234567','PHONE']]);
    assert.ok(!forAlpha.items.some(item=>item.e164==='+971521112222'),'SIM\'s chats are not Alpha\'s');
    assert.deepEqual((await chat.numbers(cA,SIM)).items.map(item=>item.source),['WHATSAPP','USED','PHONE']);
    await assert.rejects(chat.numbers(other,scopeOf(alpha.id)),{code:'CRM_COMPANY_NOT_FOUND',status:404});

    const robot=robotDouble();
    const groupNotify=new GroupNotifyService({pool,secretBox:createSecretBox(crypto.randomBytes(32).toString('hex')),fetchImpl:robot.fetchImpl});
    let clock=1_000_000;
    const app=express();app.use(express.json());
    app.use('/api/crm',createChatNotifyRouter({chatChannels:chat,groupNotify,env:{},now:()=>clock}));
    app.use((error,req,res,_next)=>res.status(error.status||500).json({code:error.code}));
    const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base=`http://127.0.0.1:${server.address().port}`;
    const call=async(method,url,body)=>{
      const response=await new Promise((resolve,reject)=>{
        const request=http.request(`${base}${url}`,{method,headers:{'content-type':'application/json'}},res=>{let text='';res.on('data',chunk=>text+=chunk);res.on('end',()=>resolve({status:res.statusCode,text}));});
        request.on('error',reject);if(body)request.write(JSON.stringify(body));request.end();
      });
      return{status:response.status,body:response.text?JSON.parse(response.text):null,text:response.text};
    };
    try{
      assert.equal((await call('GET','/api/crm/group-notify')).body.configured,false);
      assert.equal((await call('PUT','/api/crm/group-notify',{webhook_url:hookFor(KEYS.SIM)})).status,200);
      const read=await call('GET','/api/crm/group-notify');
      assert.equal(read.body.webhook_hint,'…0003');assert.ok(!read.text.includes(KEYS.SIM.slice(0,8)));
      assert.equal((await call('POST','/api/crm/group-notify/test')).body.ok,true);
      const again=await call('POST','/api/crm/group-notify/test');
      assert.equal(again.status,429);assert.equal(again.body.code,'GROUP_NOTIFY_TEST_TOO_SOON');
      clock+=10_001;
      assert.equal((await call('POST','/api/crm/group-notify/test')).status,200);
      assert.equal(robot.calls.length,2);
      const numbers=await call('GET',`/api/crm/companies/${cA}/chat-numbers?check=${encodeURIComponent('055 987 6543')}`);
      assert.equal(numbers.status,200);assert.deepEqual(numbers.body.check,{ok:true,e164:'+971559876543',display:'+971 55 987 6543'});
      assert.equal((await call('GET','/api/crm/companies/not-a-uuid/chat-numbers')).status,400);
      assert.equal((await call('DELETE','/api/crm/group-notify')).body.removed,true);
    }finally{await new Promise(resolve=>server.close(resolve));}
  });
});
