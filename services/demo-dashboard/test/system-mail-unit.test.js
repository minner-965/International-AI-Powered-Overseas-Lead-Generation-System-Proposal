// System mailbox (migration 084): templates, input checks, SMTP error codes, the log row shape and the
// settings / applications page helpers. No SMTP connection: a transport double captures every message.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {renderSystemMail,loginUrlFrom,escapeHtml,mailDate} from '../src/merchant/systemMailTemplates.js';
import {SystemMailService,systemMailInput,smtpErrorCode,transportOptions,privateAddress,SYSTEM_MAIL_PRESETS,SMTP_TIMEOUTS,SYSTEM_MAIL_AAD} from '../src/merchant/systemMail.js';
import {createSecretBox} from '../src/merchant/secretBox.js';
import {systemMailBody,systemMailErrorText,systemMailMarkup} from '../public/ui/v4/system-mail.js';
import {applicationsMarkup,decidedApplicationsMarkup,mailStatusPills} from '../public/ui/v4/merchants-admin.js';

const evil='<script>alert(1)</script>&"\'';

test('templates: bilingual (Chinese first), every value escaped in HTML, short fixed subjects',()=>{
  const vars={contact_name:evil,company_name:`ACME ${evil}`,login_email:'anna@alpha.example',temporary_password:'Tmp<&>Pass9',trial_ends_at:'2026-12-16T03:00:00Z',
    public_base_url:'https://app.sim.example/',reason:evil,amount:1999,currency:'cny',paid_until:'2027-12-09T00:00:00Z',plan_name_zh:'年付',plan_name_en:'Yearly'};
  for(const kind of ['APPLICATION_RECEIVED','APPLICATION_APPROVED','APPLICATION_REJECTED','PAYMENT_RECEIVED','TEST']){
    const mail=renderSystemMail(kind,vars);
    assert.ok(mail.subject.length<=60,`${kind} subject is short`);assert.doesNotMatch(mail.subject,/[\r\n]/);assert.doesNotMatch(mail.subject,/script/);
    assert.doesNotMatch(mail.html,/<script>/,`${kind} html escapes values`);
    assert.match(mail.text,/SIM International/);assert.match(mail.html,/SIM International/);
    assert.ok(mail.text.search(/[一-鿿]/)<mail.text.search(/\b(Dear|Hello)\b/),`${kind}: Chinese before English`);
    assert.ok(mail.html.indexOf('lang="zh-CN"')<mail.html.indexOf('lang="en"'));
    assert.doesNotMatch(mail.text+mail.html,/DPV|Demo/);
  }
  const received=renderSystemMail('APPLICATION_RECEIVED',{contact_name:'Anna',company_name:'Alpha'});
  assert.match(received.text,/1–2 个工作日/);assert.match(received.text,/1–2 working days/);assert.match(received.subject,/SIM外贸获客系统/);
  const approved=renderSystemMail('APPLICATION_APPROVED',vars);
  assert.match(approved.text,/https:\/\/app\.sim\.example\/login\.html/);assert.match(approved.text,/Tmp<&>Pass9/);
  assert.match(approved.html,/Tmp&lt;&amp;&gt;Pass9/);assert.match(approved.text,/首次登录需修改密码/);assert.match(approved.text,/Change the password at first sign-in/);
  assert.match(approved.text,/2026-12-16/);
  const noLink=renderSystemMail('APPLICATION_APPROVED',{...vars,public_base_url:''});
  assert.doesNotMatch(noLink.text,/login\.html/);assert.match(noLink.text,/请联系 SIM International 获取登录地址/);assert.match(noLink.text,/contact SIM International/);
  assert.doesNotMatch(renderSystemMail('APPLICATION_REJECTED',{company_name:'X'}).text,/原因|Reason/);
  assert.match(renderSystemMail('APPLICATION_REJECTED',{company_name:'X',reason:'Not an exporter'}).text,/原因：Not an exporter[\s\S]*Reason: Not an exporter/);
  const paid=renderSystemMail('PAYMENT_RECEIVED',vars);
  assert.match(paid.text,/CNY 1,999\.00/);assert.match(paid.text,/2027-12-09/);assert.match(paid.text,/年付[\s\S]*Yearly/);
  assert.equal(loginUrlFrom('javascript:alert(1)'),null);assert.equal(loginUrlFrom('https://x.example/app/'),'https://x.example/app/login.html');
  assert.equal(escapeHtml(`<a href="x">'&`),'&lt;a href=&quot;x&quot;&gt;&#39;&amp;');assert.equal(mailDate('2026-12-31T20:00:00Z'),'2027-01-01');
  assert.throws(()=>renderSystemMail('NOPE',{}),/Unknown/);
});

test('settings input: host, port, security, addresses, events; private hosts refused',()=>{
  const ok=systemMailInput({smtp_host:'SMTP.Exmail.QQ.com',smtp_port:465,smtp_username:'notice@sim.example',password:'pw',from_name:'SIM International'});
  assert.deepEqual([ok.smtp_host,ok.smtp_security,ok.from_address,ok.enabled,ok.events.length],['smtp.exmail.qq.com','TLS','notice@sim.example',true,4]);
  assert.equal(systemMailInput({smtp_host:'smtp.gmail.com',smtp_port:587,smtp_username:'a@b.example',password:'x'}).smtp_security,'STARTTLS');
  const code=body=>{try{systemMailInput(body);return null;}catch(error){return error.code;}};
  const base={smtp_host:'smtp.example.com',smtp_port:465,smtp_username:'a@b.example',password:'x'};
  assert.equal(code({...base,smtp_host:''}),'SYSTEM_MAIL_HOST_INVALID');assert.equal(code({...base,smtp_host:'a'.repeat(254)}),'SYSTEM_MAIL_HOST_INVALID');
  for(const host of ['localhost','127.0.0.1','10.1.2.3','192.168.1.1','172.20.0.1','169.254.1.1','[::1]','fd00::1'])assert.equal(code({...base,smtp_host:host}),'SYSTEM_MAIL_HOST_PRIVATE',host);
  assert.equal(code({...base,smtp_port:70000}),'SYSTEM_MAIL_PORT_INVALID');assert.equal(code({...base,smtp_security:'SSL3'}),'SYSTEM_MAIL_SECURITY_INVALID');
  assert.equal(code({...base,password:undefined}),'SYSTEM_MAIL_PASSWORD_REQUIRED');
  assert.equal(systemMailInput({...base,password:undefined},{events:['APPLICATION_RECEIVED'],enabled:false}).password,null,'kept on update');
  assert.equal(code({...base,smtp_username:'user1'}),'SYSTEM_MAIL_FROM_INVALID');assert.equal(code({...base,reply_to:'nope'}),'SYSTEM_MAIL_REPLY_TO_INVALID');
  assert.equal(code({...base,from_name:'A <b>'}),'SYSTEM_MAIL_FROM_NAME_INVALID');assert.equal(code({...base,events:['SPAM']}),'SYSTEM_MAIL_EVENTS_INVALID');
  assert.equal(privateAddress('8.8.8.8'),false);assert.equal(privateAddress('::ffff:10.0.0.1'),true);
  assert.ok(SYSTEM_MAIL_PRESETS.some(item=>item.key==='tencent_exmail'&&item.smtp_security==='TLS'));assert.ok(SYSTEM_MAIL_PRESETS.some(item=>item.key==='gmail'&&item.smtp_security==='STARTTLS'));
  const options=transportOptions({smtp_host:'smtp.example.com',smtp_port:587,smtp_security:'STARTTLS',smtp_username:'u'},'p');
  assert.deepEqual([options.secure,options.requireTLS,options.connectionTimeout,options.greetingTimeout,options.socketTimeout],[false,true,10_000,10_000,20_000]);
  assert.equal(transportOptions({smtp_host:'h.example',smtp_port:465,smtp_security:'TLS',smtp_username:'u'},'p').secure,true);
  assert.deepEqual(SMTP_TIMEOUTS,{connectionTimeout:10_000,greetingTimeout:10_000,socketTimeout:20_000});
});

test('SMTP error codes: auth, refused, timeout, TLS, DNS; never the server text',()=>{
  const cases=[[{code:'EAUTH',responseCode:535,message:'535 Authentication failed for notice@sim.example'},'SMTP_AUTH_FAILED'],
    [{code:'ESOCKET',message:'connect ECONNREFUSED 203.0.113.5:465'},'SMTP_CONNECTION_REFUSED'],
    [{code:'ETIMEDOUT',message:'Connection timeout'},'SMTP_TIMEOUT'],[{code:'ECONNECTION',message:'Greeting never received'},'SMTP_CONNECTION_FAILED'],
    [{code:'ESOCKET',message:'routines:ssl3_get_record:wrong version number'},'SMTP_TLS_FAILED'],[{code:'CERT_HAS_EXPIRED',message:'certificate has expired'},'SMTP_TLS_FAILED'],
    [{code:'EDNS',message:'getaddrinfo ENOTFOUND smtp.nowhere.example'},'SMTP_HOST_NOT_FOUND'],[{code:'EENVELOPE',responseCode:550,message:'550 x@y.example unknown'},'SMTP_RECIPIENT_REJECTED'],
    [{code:'EMESSAGE',responseCode:554,message:'554 spam'},'SMTP_MESSAGE_REJECTED'],[{responseCode:451},'SMTP_TEMPORARY_FAILURE'],[new Error('?'),'SMTP_SEND_FAILED']];
  for(const [error,expected] of cases)assert.equal(smtpErrorCode(error),expected,JSON.stringify(error));
});

// A pool double that answers the queries SystemMailService makes and records log rows.
function fakePool(settings){
  const log=[];
  return{log,async query(sql,params=[]){
    if(/FROM leadgen\.system_mail_settings WHERE id=true/.test(sql))return{rows:settings?[settings]:[]};
    if(/INSERT INTO leadgen\.system_mail_log/.test(sql)){log.push({kind:params[0],recipient:params[1],ref_id:params[2],status:params[3],error_code:params[4],provider_message_id:params[5],created_by:params[6]});return{rows:[]};}
    if(/count\(\*\)::int n FROM leadgen\.system_mail_log/.test(sql))return{rows:[{n:log.filter(row=>row.kind==='APPLICATION_RECEIVED'&&row.recipient===params[0]&&row.status!=='SKIPPED').length}]};
    throw new Error(`unexpected query ${sql}`);
  }};
}

test('send: the password reaches only the transport; log rows hold codes, never bodies; never throws',async()=>{
  const box=createSecretBox(crypto.randomBytes(32).toString('hex'));
  const settings={smtp_host:'smtp.example.com',smtp_port:465,smtp_security:'TLS',smtp_username:'notice@sim.example',password_encrypted:box.encrypt('mailbox-secret',SYSTEM_MAIL_AAD),
    from_address:'notice@sim.example',from_name:'SIM International',reply_to:'simon@sim.example',enabled:true,events:['APPLICATION_RECEIVED','APPLICATION_APPROVED','APPLICATION_REJECTED','PAYMENT_RECEIVED']};
  const sent=[],options=[];let failWith=null;
  const transportFactory=opts=>{options.push(opts);return{sendMail:async message=>{if(failWith)throw failWith;sent.push(message);return{messageId:'<m1@sim.example>'};},close(){}};};
  const pool=fakePool(settings);const warnings=[];
  const mail=new SystemMailService({pool,secretBox:box,transportFactory,publicBaseUrl:'https://app.sim.example',log:{warn:text=>warnings.push(text)}});
  const result=await mail.applicationApproved({id:crypto.randomUUID(),company_name:'Alpha',contact_name:'Anna',email:'anna@alpha.example'},
    {login_email:'anna@alpha.example',temporary_password:'Temp-Pass-12345',trial_ends_at:'2026-12-16T00:00:00Z'},'simon@sim.example');
  assert.deepEqual(result,{status:'SENT',error_code:null});
  assert.equal(options[0].auth.pass,'mailbox-secret');assert.equal(options[0].secure,true);
  assert.equal(sent[0].to,'anna@alpha.example');assert.equal(sent[0].replyTo,'simon@sim.example');assert.match(sent[0].text,/Temp-Pass-12345/);
  assert.deepEqual(sent[0].from,{name:'SIM International',address:'notice@sim.example'});
  failWith=Object.assign(new Error('535 5.7.8 Authentication failed for notice@sim.example'),{code:'EAUTH',responseCode:535});
  assert.deepEqual(await mail.send('APPLICATION_REJECTED',{to:'anna@alpha.example',vars:{}}),{status:'FAILED',error_code:'SMTP_AUTH_FAILED'});
  const serialized=JSON.stringify(pool.log)+warnings.join('\n');
  assert.doesNotMatch(serialized,/Temp-Pass-12345|mailbox-secret|Authentication failed|<html|Dear/);
  assert.deepEqual(pool.log.map(row=>[row.kind,row.status,row.error_code]),[['APPLICATION_APPROVED','SENT',null],['APPLICATION_REJECTED','FAILED','SMTP_AUTH_FAILED']]);
  // Skips: unknown kind, bad recipient, event switched off, disabled; and a broken database never throws.
  assert.equal((await mail.send('APPLICATION_RECEIVED',{to:'not-an-email'})).error_code,'SYSTEM_MAIL_RECIPIENT_INVALID');
  settings.events=['APPLICATION_APPROVED'];
  assert.deepEqual(await mail.send('APPLICATION_RECEIVED',{to:'a@b.example'}),{status:'SKIPPED',error_code:'SYSTEM_MAIL_EVENT_OFF'});
  settings.enabled=false;assert.equal((await mail.send('APPLICATION_APPROVED',{to:'a@b.example'})).error_code,'SYSTEM_MAIL_DISABLED');
  const broken=new SystemMailService({pool:{query:async()=>{throw Object.assign(new Error('db down'),{code:'ECONNREFUSED'});}},secretBox:box,transportFactory,log:{warn(){}}});
  assert.equal((await broken.send('APPLICATION_RECEIVED',{to:'a@b.example'})).status,'FAILED');
  assert.equal((await broken.paymentReceived({merchant_id:crypto.randomUUID(),payment:{}})).status,'FAILED');
});

test('settings card and application list helpers: bilingual, tooltips, statuses',()=>{
  const data={configured:true,enabled:true,smtp_host:'smtp.exmail.qq.com',smtp_port:465,smtp_security:'TLS',smtp_username:'notice@sim.example',has_password:true,
    from_address:'notice@sim.example',from_name:'SIM',reply_to:null,events:['APPLICATION_RECEIVED'],available_events:['APPLICATION_RECEIVED','APPLICATION_APPROVED','APPLICATION_REJECTED','PAYMENT_RECEIVED'],
    presets:SYSTEM_MAIL_PRESETS,encryption_ready:true,login_link:false,last_test_at:'2026-12-09T01:00:00Z',last_test_ok:false,last_error_code:'SMTP_AUTH_FAILED'};
  const html=systemMailMarkup(data);
  assert.match(html,/已保存密码/);assert.doesNotMatch(html,/value="[^"]*secret/);
  for(const hook of ['data-sm-test','data-sm-remove','type="submit"'])assert.match(html,new RegExp(`${hook}[^>]*data-tip=`),hook);
  assert.match(html,/用户名或密码不正确/);assert.match(html,/PUBLIC_BASE_URL|登录地址/);
  assert.deepEqual(systemMailErrorText('SMTP_TIMEOUT').length,2);
  const form={smtp_host:{value:' smtp.x.example '},smtp_port:{value:'465'},smtp_security:{value:'TLS'},smtp_username:{value:'a@x.example'},password:{value:''},
    from_address:{value:'a@x.example'},from_name:{value:''},reply_to:{value:''},enabled:{checked:true},querySelectorAll:()=>[{value:'APPLICATION_APPROVED'}]};
  assert.deepEqual(systemMailBody(form,{configured:true}).body,{smtp_host:'smtp.x.example',smtp_port:465,smtp_security:'TLS',smtp_username:'a@x.example',from_address:'a@x.example',
    from_name:null,reply_to:null,events:['APPLICATION_APPROVED'],enabled:true});
  assert.ok(systemMailBody(form,{configured:false}).problem,'a new mailbox needs the password');
  const pills=mailStatusPills({status:'APPROVED',mail:{APPLICATION_RECEIVED:{status:'SENT'},APPLICATION_APPROVED:{status:'FAILED',error_code:'SMTP_TIMEOUT'},APPLICATION_REJECTED:null}});
  assert.match(pills,/已发送/);assert.match(pills,/发送失败/);assert.doesNotMatch(pills,/不通过通知/);
  const items=[{id:'a1',status:'PENDING',company_name:'Alpha',contact_name:'Anna',email:'a@a.example',created_at:'2026-12-01T00:00:00Z',mail:{APPLICATION_RECEIVED:null}},
    {id:'a2',status:'REJECTED',company_name:'Beta',contact_name:'B',email:'b@b.example',created_at:'2026-12-01T00:00:00Z',decided_at:'2026-12-02T00:00:00Z',mail:{APPLICATION_REJECTED:{status:'SENT'}}},
    {id:'a3',status:'APPROVED',company_name:'Gamma',contact_name:'G',email:'g@g.example',created_at:'2026-12-01T00:00:00Z',decided_at:'2026-12-02T00:00:00Z',merchant_id:'m3',mail:{}}];
  const pending=applicationsMarkup(items);
  assert.match(pending,/Alpha/);assert.match(pending,/未发送/);assert.doesNotMatch(pending,/Beta/);
  assert.match(pending,/data-application-resend="APPLICATION_RECEIVED"[^>]*data-tip=/);
  const decided=decidedApplicationsMarkup(items);
  assert.match(decided,/Beta/);assert.match(decided,/Gamma/);assert.doesNotMatch(decided,/Alpha/);
  assert.match(decided,/data-application-resend="APPLICATION_REJECTED"[^>]*data-tip=/);assert.match(decided,/重新发送开通邮件/);
  assert.match(decidedApplicationsMarkup([]),/还没有已处理的申请/);
});
