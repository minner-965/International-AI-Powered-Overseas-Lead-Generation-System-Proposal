// System mailbox (migration 084) over real HTTP against a throwaway PostgreSQL database. Zero live SMTP:
// a transport double captures every message. Covers settings encrypted at rest, approval / rejection /
// receipt emails, resend (a new temporary password), the 3-per-24-hours receipt cap, SKIPPED without a
// mailbox, and the payment receipt. The temporary password must never be stored anywhere in the database.
//   MERCHANT_TEST_ADMIN_URL=postgresql://postgres@127.0.0.1:55432/postgres
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readdir,readFile} from 'node:fs/promises';
import express from 'express';
import pg from 'pg';
import {MerchantService} from '../src/merchant/MerchantService.js';
import {createSessionMiddleware,createWorkspaceGate} from '../src/merchant/auth.js';
import {createMerchantRouter} from '../src/merchant/router.js';
import {SystemMailService} from '../src/merchant/systemMail.js';
import {createSecretBox} from '../src/merchant/secretBox.js';

const adminUrl=process.env.MERCHANT_TEST_ADMIN_URL||process.env.CRM_PIPELINE_TEST_ADMIN_URL||'';
const migrations=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../database/migrations');

async function withDatabase(run){
  const name=`system_mail_it_${crypto.randomBytes(4).toString('hex')}`;
  const admin=new pg.Client({connectionString:adminUrl});await admin.connect();
  try{await admin.query(`CREATE DATABASE ${name}`);}finally{await admin.end();}
  const url=new URL(adminUrl);url.pathname=`/${name}`;
  const pool=new pg.Pool({connectionString:url.toString(),max:8});
  // The forced DROP at cleanup can reach a client that is still closing; that notice is not a test failure.
  pool.on('error',()=>{});
  try{
    for(const file of (await readdir(migrations)).filter(file=>/^\d{3}_.*\.sql$/.test(file)).sort())
      await pool.query(await readFile(path.join(migrations,file),'utf8'));
    return await run(pool);
  }finally{
    await pool.end();
    const cleanup=new pg.Client({connectionString:adminUrl});await cleanup.connect();
    try{await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);}finally{await cleanup.end();}
  }
}
function client(base){
  let cookie='';
  return async(method,url,body)=>{
    const response=await fetch(base+url,{method,headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    const set=response.headers.get('set-cookie');if(set)cookie=set.split(';')[0];
    let json=null;try{json=await response.json();}catch{}
    return{status:response.status,body:json};
  };
}
// Every table in leadgen whose row text contains `needle` (to prove a secret is stored nowhere).
async function tablesContaining(pool,needle){
  const tables=(await pool.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='leadgen' AND table_type='BASE TABLE'`)).rows.map(row=>row.table_name);
  const hits=[];
  for(const table of tables)if((await pool.query(`SELECT 1 FROM leadgen."${table}" t WHERE strpos(t::text,$1)>0 LIMIT 1`,[needle])).rowCount)hits.push(table);
  return hits;
}
async function until(check,label){
  for(let i=0;i<100;i++){const value=await check();if(value)return value;await new Promise(resolve=>setTimeout(resolve,30));}
  assert.fail(`timed out waiting for ${label}`);
}

test('system mailbox: encrypted settings, application emails, resend, receipt cap, payment receipt; the temporary password is never stored',{skip:!adminUrl},async()=>{
  await withDatabase(async pool=>{
    const key=crypto.randomBytes(32).toString('hex');
    const env={AUTH_REQUIRED:'true',ADMIN_2FA_REQUIRED:'false',SESSION_SECRET:'test-session-secret',MERCHANT_SECRET_KEY:key};
    const merchants=new MerchantService({pool,env});
    const outbox=[],transports=[];let failWith=null;
    const transportFactory=options=>{transports.push(options);return{sendMail:async message=>{if(failWith)throw failWith;outbox.push(message);return{messageId:`<m${outbox.length}@sim.example>`};},close(){}};};
    const systemMail=new SystemMailService({pool,secretBox:createSecretBox(key),transportFactory,publicBaseUrl:'https://app.sim.example',log:{warn(){}}});
    const app=express();app.use(express.json());
    app.use('/api',createSessionMiddleware({pool,env}));
    app.use(createWorkspaceGate({merchants,env,pool}));
    const router=createMerchantRouter({merchants,env,systemMail});
    assert.equal(router.systemMail,systemMail,'exposed for the payment hook');
    app.use(router);
    app.use((error,_req,res,_next)=>res.status(Number(error.status)||500).json({code:error.code,error:error.message}));
    const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
    const base=`http://127.0.0.1:${server.address().port}`;
    const log=async()=>(await pool.query('SELECT kind,recipient,ref_id,status,error_code FROM leadgen.system_mail_log ORDER BY created_at,id')).rows;
    try{
      await merchants.createAdmin({email:'simon@sim.example',password:'AdminPass2026',display_name:'Simon'});
      const visitor=client(base),simon=client(base);
      assert.equal((await simon('POST','/api/auth/login',{email:'simon@sim.example',password:'AdminPass2026'})).status,200);

      // ---- no mailbox yet: everything still works, attempts are SKIPPED ----
      assert.equal((await visitor('GET','/api/admin/system-mail')).status,401);
      assert.equal((await simon('GET','/api/admin/system-mail')).body.configured,false);
      assert.deepEqual(await visitor('POST','/api/merchant-applications',{company_name:'Alpha Textiles',contact_name:'Anna',email:'anna@alpha.example'}),{status:202,body:{status:'RECEIVED'}});
      const skipped=await until(async()=>(await log()).find(row=>row.kind==='APPLICATION_RECEIVED'),'skipped receipt');
      assert.deepEqual([skipped.status,skipped.error_code,skipped.recipient],['SKIPPED','SYSTEM_MAIL_NOT_CONFIGURED','anna@alpha.example']);
      const noKey=new SystemMailService({pool,env:{},transportFactory});
      await assert.rejects(noKey.save({smtp_host:'smtp.example.com',smtp_port:465,smtp_username:'n@sim.example',password:'x'},'simon'),error=>error.code==='MERCHANT_SECRET_KEY_MISSING'&&error.status===503);

      // ---- settings: validated, encrypted at rest, never returned ----
      const secret='Mailbox-Secret-2026';
      assert.equal((await simon('PUT','/api/admin/system-mail',{smtp_host:'10.0.0.5',smtp_port:465,smtp_username:'notice@sim.example',password:secret})).body.code,'SYSTEM_MAIL_HOST_PRIVATE');
      assert.equal((await simon('PUT','/api/admin/system-mail',{smtp_host:'smtp.exmail.qq.com',smtp_port:465,smtp_username:'notice@sim.example'})).body.code,'SYSTEM_MAIL_PASSWORD_REQUIRED');
      const saved=await simon('PUT','/api/admin/system-mail',{smtp_host:'smtp.exmail.qq.com',smtp_port:465,smtp_security:'TLS',smtp_username:'notice@sim.example',password:secret,
        from_address:'notice@sim.example',from_name:'SIM International',reply_to:'simon@sim.example'});
      assert.equal(saved.status,200);
      assert.deepEqual([saved.body.configured,saved.body.has_password,saved.body.enabled,saved.body.events.length],[true,true,true,4]);
      assert.doesNotMatch(JSON.stringify(saved.body),new RegExp(secret));assert.equal(saved.body.password_encrypted,undefined);
      const stored=(await pool.query('SELECT password_encrypted FROM leadgen.system_mail_settings')).rows[0].password_encrypted;
      assert.match(stored,/^v1:/);assert.equal(createSecretBox(key).decrypt(stored,'system-mail'),secret);
      assert.throws(()=>createSecretBox(key).decrypt(stored,'merchant-mailbox'),'bound to its own AAD');
      assert.deepEqual(await tablesContaining(pool,secret),[],'the mailbox password is stored nowhere in plain text');
      // Update without the password keeps it; a new password is recorded as replaced (never its value).
      await simon('PUT','/api/admin/system-mail',{smtp_host:'smtp.exmail.qq.com',smtp_port:465,smtp_username:'notice@sim.example',from_address:'notice@sim.example',from_name:'SIM International',reply_to:'simon@sim.example'});
      assert.equal((await pool.query('SELECT password_encrypted FROM leadgen.system_mail_settings')).rows[0].password_encrypted,stored);
      await simon('PUT','/api/admin/system-mail',{smtp_host:'smtp.exmail.qq.com',smtp_port:465,smtp_username:'notice@sim.example',password:'Second-Secret-2026',from_address:'notice@sim.example',from_name:'SIM International',reply_to:'simon@sim.example'});
      const actions=(await pool.query('SELECT action,detail::text FROM leadgen.system_mail_settings_events ORDER BY changed_at')).rows;
      assert.deepEqual(actions.map(row=>row.action),['SAVED','ENABLED','PASSWORD_REPLACED']);
      assert.doesNotMatch(actions.map(row=>row.detail).join(' '),/Secret-2026/);
      await assert.rejects(pool.query('DELETE FROM leadgen.system_mail_settings_events'),/HISTORY_APPEND_ONLY/);

      // ---- test email: to the administrator's own address by default; TLS on 465 with the timeouts ----
      const tested=await simon('POST','/api/admin/system-mail/test',{});
      assert.deepEqual([tested.body.ok,tested.body.to],[true,'simon@sim.example']);
      assert.deepEqual([transports.at(-1).secure,transports.at(-1).auth.pass,transports.at(-1).connectionTimeout,transports.at(-1).socketTimeout],[true,'Second-Secret-2026',10_000,20_000]);
      assert.equal(outbox.at(-1).to,'simon@sim.example');assert.match(outbox.at(-1).subject,/测试/);
      assert.equal((await simon('POST','/api/admin/system-mail/test',{})).body.code,'SYSTEM_MAIL_TEST_TOO_SOON');
      assert.equal((await simon('GET','/api/admin/system-mail')).body.last_test_ok,true);

      // ---- application received: after the answer; capped at 3 per address in 24 hours ----
      const before=outbox.length;
      for(let i=0;i<4;i++){
        assert.equal((await visitor('POST','/api/merchant-applications',{company_name:'Cap Co',contact_name:'Cora',email:'cora@cap.example'})).status,202);
        await until(async()=>(await log()).filter(row=>row.recipient==='cora@cap.example').length===i+1,`receipt ${i+1}`);
      }
      const cora=(await log()).filter(row=>row.recipient==='cora@cap.example');
      assert.deepEqual(cora.map(row=>row.status),['SENT','SENT','SENT','SKIPPED']);assert.equal(cora[3].error_code,'SYSTEM_MAIL_RECIPIENT_DAILY_CAP');
      assert.equal(outbox.length-before,3);assert.match(outbox.at(-1).text,/1–2 个工作日[\s\S]*1–2 working days/);
      const coraApp=(await pool.query(`SELECT id FROM leadgen.merchant_applications WHERE email='cora@cap.example'`)).rows[0];
      assert.ok(cora.every(row=>row.ref_id===coraApp.id),'one open application: every receipt points at it');

      // ---- approve: one APPROVED email with the password; the response carries the email result ----
      const list=(await simon('GET','/api/admin/merchant-applications')).body.items;
      const anna=list.find(item=>item.email==='anna@alpha.example');
      assert.deepEqual(anna.mail.APPLICATION_RECEIVED.status,'SKIPPED');assert.equal(anna.mail.APPLICATION_APPROVED,null);
      const sentBefore=outbox.length;
      const approved=await simon('POST',`/api/admin/merchant-applications/${anna.id}/approve`,{trial_days:10});
      assert.equal(approved.status,201);assert.deepEqual(approved.body.email,{status:'SENT',error_code:null});
      const password=approved.body.temporary_password;
      assert.equal(outbox.length-sentBefore,1);
      const mail=outbox.at(-1);
      assert.equal(mail.to,'anna@alpha.example');assert.match(mail.text,new RegExp(password));assert.match(mail.html,new RegExp(password.replace(/[^\w]/g,'.')));
      assert.match(mail.text,/https:\/\/app\.sim\.example\/login\.html/);assert.match(mail.text,/首次登录需修改密码/);
      assert.match(mail.text,new RegExp(new Date(approved.body.merchant.trial_ends_at).toISOString().slice(0,4)));
      assert.deepEqual(await tablesContaining(pool,password),[],'the temporary password is stored nowhere');
      const approvedLog=(await log()).filter(row=>row.kind==='APPLICATION_APPROVED');
      assert.deepEqual(approvedLog.map(row=>[row.status,row.ref_id]),[['SENT',anna.id]]);

      // ---- reject: notice without the reason by default; with it when ticked ----
      const [rex,rita]=(await pool.query(`INSERT INTO leadgen.merchant_applications(company_name,contact_name,email) VALUES('Rex Co','Rex','rex@rex.example'),('Rita Co','Rita','rita@rita.example') RETURNING id`)).rows;
      const rejected=await simon('POST',`/api/admin/merchant-applications/${rex.id}/reject`,{reason:'Not an exporter'});
      assert.deepEqual([rejected.body.application.status,rejected.body.email.status],['REJECTED','SENT']);
      assert.equal(outbox.at(-1).to,'rex@rex.example');assert.doesNotMatch(outbox.at(-1).text,/Not an exporter|原因|Reason/);
      await simon('POST',`/api/admin/merchant-applications/${rita.id}/reject`,{reason:'Retail only, no export',include_reason_in_email:true});
      assert.equal(outbox.at(-1).to,'rita@rita.example');assert.match(outbox.at(-1).text,/原因：Retail only, no export[\s\S]*Reason: Retail only, no export/);

      // ---- resend ----
      assert.equal((await simon('POST',`/api/admin/merchant-applications/${rex.id}/resend-email`,{kind:'APPLICATION_APPROVED'})).body.code,'APPLICATION_MAIL_KIND_MISMATCH');
      assert.equal((await simon('POST',`/api/admin/merchant-applications/${rex.id}/resend-email`,{kind:'NOPE'})).body.code,'APPLICATION_MAIL_KIND_INVALID');
      assert.equal((await simon('POST',`/api/admin/merchant-applications/${rex.id}/resend-email`,{kind:'APPLICATION_REJECTED',include_reason_in_email:true})).body.email.status,'SENT');
      assert.match(outbox.at(-1).text,/Not an exporter/);
      // APPROVED: a new temporary password; the old one stops working; the merchant must change it.
      const annaClient=client(base);
      const resent=await simon('POST',`/api/admin/merchant-applications/${anna.id}/resend-email`,{kind:'APPLICATION_APPROVED'});
      assert.equal(resent.status,200);assert.equal(resent.body.email.status,'SENT');assert.equal(resent.body.login_email,'anna@alpha.example');
      const fresh=resent.body.temporary_password;
      assert.notEqual(fresh,password);assert.match(outbox.at(-1).text,new RegExp(fresh));
      assert.equal((await annaClient('POST','/api/auth/login',{email:'anna@alpha.example',password})).status,401,'the old temporary password stops working');
      const signedIn=await annaClient('POST','/api/auth/login',{email:'anna@alpha.example',password:fresh});
      assert.equal(signedIn.status,200);assert.equal(signedIn.body.user.must_change_password,true);
      assert.deepEqual(await tablesContaining(pool,fresh),[]);
      assert.equal((await annaClient('POST',`/api/admin/merchant-applications/${anna.id}/resend-email`,{kind:'APPLICATION_APPROVED'})).status,403,'administrator only');

      // ---- list: latest status per kind ----
      const after=(await simon('GET','/api/admin/merchant-applications')).body.items;
      const annaAfter=after.find(item=>item.id===anna.id);
      assert.deepEqual([annaAfter.mail.APPLICATION_RECEIVED.status,annaAfter.mail.APPLICATION_APPROVED.status,annaAfter.password_changed],['SKIPPED','SENT',false]);
      assert.equal(after.find(item=>item.id===rex.id).mail.APPLICATION_REJECTED.status,'SENT');

      // ---- failures are mapped to codes; approval still succeeds ----
      failWith=Object.assign(new Error('535 Authentication failed for notice@sim.example'),{code:'EAUTH',responseCode:535});
      const [gil]=(await pool.query(`INSERT INTO leadgen.merchant_applications(company_name,contact_name,email) VALUES('Gil Co','Gil','gil@gil.example') RETURNING id`)).rows;
      const failedApprove=await simon('POST',`/api/admin/merchant-applications/${gil.id}/approve`,{});
      assert.equal(failedApprove.status,201);assert.deepEqual(failedApprove.body.email,{status:'FAILED',error_code:'SMTP_AUTH_FAILED'});
      assert.ok(failedApprove.body.temporary_password,'the administrator still sees the password once');
      assert.doesNotMatch(JSON.stringify(await log()),/Authentication failed/);
      failWith=null;

      // ---- payment receipt (the payment hook calls systemMail.paymentReceived) ----
      await pool.query(`INSERT INTO leadgen.payment_plans(code,name_zh,name_en,months,amount,currency,updated_by) VALUES('YEAR_CNY','年付','Yearly',12,1999,'CNY','simon')`);
      const paymentId=crypto.randomUUID();
      const receipt=await systemMail.paymentReceived({merchant_id:approved.body.merchant.id,payment:{id:paymentId,amount:'1999.00',currency:'CNY',paid_until:'2027-12-09T00:00:00Z'},
        checkout:{id:crypto.randomUUID(),plan_code:'YEAR_CNY',amount:'1999.00',currency:'CNY'}});
      assert.equal(receipt.status,'SENT');assert.deepEqual(receipt.results.map(item=>item.to),['anna@alpha.example']);
      assert.match(outbox.at(-1).text,/CNY 1,999\.00[\s\S]*年付[\s\S]*2027-12-09[\s\S]*Yearly/);
      assert.equal((await log()).filter(row=>row.kind==='PAYMENT_RECEIVED'&&row.ref_id===paymentId).length,1);
      assert.equal((await systemMail.paymentReceived({merchant_id:crypto.randomUUID(),payment:{}})).error_code,'MERCHANT_NOT_FOUND');

      // ---- switched off: SKIPPED, nothing sent; events subset respected ----
      await simon('PUT','/api/admin/system-mail',{smtp_host:'smtp.exmail.qq.com',smtp_port:465,smtp_username:'notice@sim.example',from_address:'notice@sim.example',events:['APPLICATION_APPROVED']});
      const sentNow=outbox.length;
      assert.deepEqual(await systemMail.send('APPLICATION_RECEIVED',{to:'x@x.example'}),{status:'SKIPPED',error_code:'SYSTEM_MAIL_EVENT_OFF'});
      await simon('PUT','/api/admin/system-mail',{smtp_host:'smtp.exmail.qq.com',smtp_port:465,smtp_username:'notice@sim.example',from_address:'notice@sim.example',enabled:false});
      assert.deepEqual(await systemMail.send('APPLICATION_APPROVED',{to:'x@x.example'}),{status:'SKIPPED',error_code:'SYSTEM_MAIL_DISABLED'});
      assert.equal((await simon('POST',`/api/admin/merchant-applications/${anna.id}/resend-email`,{kind:'APPLICATION_APPROVED'})).body.code,'SYSTEM_MAIL_NOT_READY','no password reset when it cannot be sent');
      assert.equal(outbox.length,sentNow);
      assert.ok((await pool.query(`SELECT 1 FROM leadgen.system_mail_settings_events WHERE action='DISABLED'`)).rowCount);

      // ---- remove ----
      const removed=await simon('DELETE','/api/admin/system-mail');
      assert.equal(removed.body.configured,false);assert.equal((await pool.query('SELECT count(*)::int n FROM leadgen.system_mail_settings')).rows[0].n,0);
      assert.ok((await pool.query(`SELECT 1 FROM leadgen.system_mail_settings_events WHERE action='REMOVED'`)).rowCount);
      await assert.rejects(pool.query('DELETE FROM leadgen.system_mail_log'),/HISTORY_APPEND_ONLY/);
      // The log never holds message bodies: no column for one, only codes.
      const columns=(await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='leadgen' AND table_name='system_mail_log'`)).rows.map(row=>row.column_name);
      assert.ok(!columns.some(name=>/body|text|html|subject/.test(name)));
    }finally{await new Promise(resolve=>server.close(resolve));}
  });
});
