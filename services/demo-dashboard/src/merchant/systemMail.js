// 系统邮箱 / System mailbox (migration 084). SIM's one SMTP mailbox for automatic system mail:
//   APPLICATION_RECEIVED  to an applicant after the public trial form (at most 3 per address per 24 h)
//   APPLICATION_APPROVED  sign-in page, sign-in email, temporary password, trial end date
//   APPLICATION_REJECTED  polite notice; the reason only when the administrator chooses to include it
//   PAYMENT_RECEIVED      receipt to the merchant's sign-in address(es) after an online payment
//   TEST                  sent from the settings card
// The password is stored encrypted (secretBox, AES-256-GCM with MERCHANT_SECRET_KEY, AAD 'system-mail') and
// is never returned. system_mail_settings_events never holds it; system_mail_log keeps one row per attempt
// (kind, recipient, ref_id, SENT/FAILED/SKIPPED, an error code) and never a message body — so a temporary
// password only ever exists in the message handed to the SMTP transport.
// send() and the notify helpers never throw: they return {status, error_code}.
// SMTP security follows the merchant mailbox contract (outreach/smtpImapProvider.js): TLS = implicit TLS
// (secure, usually 465), STARTTLS = plain connect then a required upgrade (usually 587).
import net from 'node:net';
import nodemailer from 'nodemailer';
import {createSecretBox} from './secretBox.js';
import {MAILBOX_PRESETS} from './mailboxPresets.js';
import {fail,merchantUuid} from './MerchantService.js';
import {SYSTEM_MAIL_KINDS,renderSystemMail,loginUrlFrom} from './systemMailTemplates.js';

export {SYSTEM_MAIL_KINDS} from './systemMailTemplates.js';
export const SYSTEM_MAIL_AAD='system-mail';
export const SECURITY_MODES=Object.freeze(['TLS','STARTTLS']);
export const RECEIVED_PER_ADDRESS_PER_DAY=3;
export const TEST_MIN_INTERVAL_MS=5_000;
export const SMTP_TIMEOUTS=Object.freeze({connectionTimeout:10_000,greetingTimeout:10_000,socketTimeout:20_000});
// A hard stop on one attempt, above the SMTP timeouts (DNS and the TLS handshake included).
const ATTEMPT_LIMIT_MS=45_000;
const EMAIL=/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

// Presets: the merchant mailbox presets (mailboxPresets.js) plus personal QQ / 163 mailboxes that small
// companies often use for system mail. Security follows the port.
export const SYSTEM_MAIL_PRESETS=Object.freeze([
  ...MAILBOX_PRESETS.filter(item=>item.key!=='other').map(item=>({key:item.key,label:item.label,smtp_host:item.smtp_host,smtp_port:item.smtp_port,help_url:item.help_url})),
  {key:'qq',label:'QQ邮箱 QQ Mail',smtp_host:'smtp.qq.com',smtp_port:465,help_url:'https://service.mail.qq.com/'},
  {key:'netease_163',label:'163邮箱 NetEase 163',smtp_host:'smtp.163.com',smtp_port:465,help_url:'https://help.mail.163.com/'},
  {key:'other',label:'其他 Other',smtp_host:'',smtp_port:465,help_url:null}
].map(item=>Object.freeze({...item,smtp_security:item.smtp_port===465?'TLS':'STARTTLS'})));

const cleanLine=(value,max)=>{const text=String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').trim();return text?text.slice(0,max):null;};
export const validEmail=value=>{const text=String(value??'').trim().toLowerCase();return EMAIL.test(text)&&text.length<=320?text:null;};

/** True for loopback, private, link-local, carrier-grade NAT and unspecified addresses. */
export function privateAddress(host){
  const text=String(host||'').replace(/^\[|\]$/g,'').toLowerCase();
  const kind=net.isIP(text);
  if(kind===4){
    const [a,b]=text.split('.').map(Number);
    return a===0||a===10||a===127||(a===100&&b>=64&&b<=127)||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||a>=224;
  }
  if(kind===6){
    if(text==='::'||text==='::1')return true;
    const mapped=text.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);if(mapped)return privateAddress(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb)/.test(text);
  }
  return false;
}

/** Validated settings body. `existing` is the stored row (or null). Throws 422 with the field. */
export function systemMailInput(body={},existing=null){
  const bad=(code,field,message)=>fail(code,message,422,{field});
  const host=String(body.smtp_host??'').trim().toLowerCase().replace(/\.$/,'');
  if(!host||host.length>253)throw bad('SYSTEM_MAIL_HOST_INVALID','smtp_host','Enter the SMTP server');
  if(host==='localhost'||host.endsWith('.localhost')||privateAddress(host))throw bad('SYSTEM_MAIL_HOST_PRIVATE','smtp_host','Use the mail provider’s public SMTP server');
  if(!net.isIP(host.replace(/^\[|\]$/g,''))&&!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host))
    throw bad('SYSTEM_MAIL_HOST_INVALID','smtp_host','Enter the SMTP server name, e.g. smtp.example.com');
  const port=Number(body.smtp_port);
  if(!Number.isInteger(port)||port<1||port>65535)throw bad('SYSTEM_MAIL_PORT_INVALID','smtp_port','Port must be 1–65535');
  const security=String(body.smtp_security??(port===465?'TLS':'STARTTLS')).trim().toUpperCase();
  if(!SECURITY_MODES.includes(security))throw bad('SYSTEM_MAIL_SECURITY_INVALID','smtp_security','Choose TLS or STARTTLS');
  const username=cleanLine(body.smtp_username??body.username,320);
  if(!username)throw bad('SYSTEM_MAIL_USERNAME_REQUIRED','smtp_username','Enter the mailbox user name');
  const password=body.password===undefined||body.password===null||body.password===''?null:String(body.password);
  if(password!==null&&(password.length>500||/[\r\n]/.test(password)))throw bad('SYSTEM_MAIL_PASSWORD_INVALID','password','The password is not valid');
  if(password===null&&!existing)throw bad('SYSTEM_MAIL_PASSWORD_REQUIRED','password','Enter the mailbox password or app password');
  const fromAddress=validEmail(body.from_address??(EMAIL.test(username)?username:''));
  if(!fromAddress)throw bad('SYSTEM_MAIL_FROM_INVALID','from_address','Enter a valid sender address');
  const fromName=cleanLine(body.from_name,100);
  if(fromName&&/[<>"\\]/.test(fromName))throw bad('SYSTEM_MAIL_FROM_NAME_INVALID','from_name','The sender name contains unsupported characters');
  let replyTo=null;
  if(body.reply_to!==undefined&&body.reply_to!==null&&String(body.reply_to).trim()!==''){
    replyTo=validEmail(body.reply_to);if(!replyTo)throw bad('SYSTEM_MAIL_REPLY_TO_INVALID','reply_to','Enter a valid reply-to address');
  }
  let events=existing?.events?[...existing.events]:[...SYSTEM_MAIL_KINDS];
  if(body.events!==undefined){
    if(!Array.isArray(body.events))throw bad('SYSTEM_MAIL_EVENTS_INVALID','events','Choose which emails to send');
    const list=[...new Set(body.events.map(item=>String(item??'').trim().toUpperCase()))];
    if(list.some(item=>!SYSTEM_MAIL_KINDS.includes(item)))throw bad('SYSTEM_MAIL_EVENTS_INVALID','events','Unknown email type');
    events=SYSTEM_MAIL_KINDS.filter(item=>list.includes(item));
  }
  let enabled=existing?existing.enabled:true;
  if(body.enabled!==undefined){if(typeof body.enabled!=='boolean')throw bad('SYSTEM_MAIL_ENABLED_INVALID','enabled','enabled must be true or false');enabled=body.enabled;}
  return{smtp_host:host,smtp_port:port,smtp_security:security,smtp_username:username,password,from_address:fromAddress,from_name:fromName,reply_to:replyTo,events,enabled};
}

/** nodemailer options for the stored settings (password already decrypted). */
export function transportOptions(settings,password){
  const tls=settings.smtp_security==='TLS';
  return{host:settings.smtp_host,port:settings.smtp_port,secure:tls,requireTLS:!tls,auth:{user:settings.smtp_username,pass:password},
    ...SMTP_TIMEOUTS,tls:{servername:settings.smtp_host,minVersion:'TLSv1.2'},disableFileAccess:true,disableUrlAccess:true};
}

/** A short, stable error code for a nodemailer / network error. Never the server's text. */
export function smtpErrorCode(error){
  if(!error)return 'SMTP_SEND_FAILED';
  if(error.code&&/^(SYSTEM_MAIL_|MERCHANT_SECRET_)/.test(error.code))return error.code;
  const code=String(error.code||'').toUpperCase();
  const message=String(error.message||'');
  const response=Number(error.responseCode)||0;
  if(code==='EAUTH'||code==='ENOAUTH'||response===535||response===534)return 'SMTP_AUTH_FAILED';
  if(code==='ETIMEDOUT'||code==='ETIMEOUT'||code==='ATTEMPT_TIMEOUT'||/timed? ?out|timeout/i.test(message))return 'SMTP_TIMEOUT';
  if(code==='ETLS'||/certificate|ssl|tls|wrong version number|handshake/i.test(message)||/^ERR_TLS|^CERT_|DEPTH_ZERO|SELF_SIGNED/.test(code))return 'SMTP_TLS_FAILED';
  if(/ECONNREFUSED/.test(code)||/ECONNREFUSED/.test(message))return 'SMTP_CONNECTION_REFUSED';
  if(code==='EDNS'||/ENOTFOUND|EAI_AGAIN/.test(code)||/ENOTFOUND|EAI_AGAIN/.test(message))return 'SMTP_HOST_NOT_FOUND';
  if(/ECONNRESET|EHOSTUNREACH|ENETUNREACH|EPIPE/.test(code)||/ECONNRESET|EHOSTUNREACH|ENETUNREACH/.test(message)||code==='ECONNECTION'||code==='ESOCKET')return 'SMTP_CONNECTION_FAILED';
  if(code==='EENVELOPE')return response>=500?'SMTP_RECIPIENT_REJECTED':'SMTP_ENVELOPE_FAILED';
  if(response>=500)return 'SMTP_MESSAGE_REJECTED';
  if(response>=400)return 'SMTP_TEMPORARY_FAILURE';
  return 'SMTP_SEND_FAILED';
}

const actorText=actor=>String(actor||'system').slice(0,320)||'system';

export class SystemMailService{
  constructor({pool,secretBox=null,env=process.env,transportFactory=options=>nodemailer.createTransport(options),now=()=>new Date(),
    publicBaseUrl=env.PUBLIC_BASE_URL,timeZone=env.SYSTEM_MAIL_TIMEZONE||'Asia/Shanghai',log=console}={}){
    Object.assign(this,{pool,transportFactory,now,publicBaseUrl,timeZone,log});
    this.secretBox=secretBox||createSecretBox(env.MERCHANT_SECRET_KEY);
    // Receipts to one address run one after another in this process, so the 24-hour cap is counted exactly.
    this.receivedQueue=new Map();
  }

  async row(queryable=this.pool){return (await queryable.query('SELECT * FROM leadgen.system_mail_settings WHERE id=true')).rows[0]||null;}

  view(row){
    const base={available_events:[...SYSTEM_MAIL_KINDS],presets:SYSTEM_MAIL_PRESETS.map(item=>({...item})),encryption_ready:Boolean(this.secretBox.configured),
      login_link:Boolean(loginUrlFrom(this.publicBaseUrl))};
    if(!row)return{...base,configured:false,enabled:false,has_password:false,events:[...SYSTEM_MAIL_KINDS]};
    return{...base,configured:true,enabled:row.enabled,smtp_host:row.smtp_host,smtp_port:row.smtp_port,smtp_security:row.smtp_security,
      smtp_username:row.smtp_username,has_password:Boolean(row.password_encrypted),from_address:row.from_address,from_name:row.from_name,reply_to:row.reply_to,
      events:[...row.events],last_test_at:row.last_test_at,last_test_ok:row.last_test_ok,last_error_code:row.last_error_code,
      updated_by:row.updated_by,updated_at:row.updated_at};
  }

  /** Settings without the password. */
  async get(){
    const [row,last]=await Promise.all([this.row(),this.pool.query(`SELECT kind,status,error_code,created_at FROM leadgen.system_mail_log WHERE kind<>'TEST' ORDER BY created_at DESC LIMIT 1`)]);
    return{...this.view(row),last_sent:last.rows[0]||null};
  }

  async save(body={},actor){
    if(!this.secretBox.configured)throw fail('MERCHANT_SECRET_KEY_MISSING','MERCHANT_SECRET_KEY must be set before the system mailbox can be saved',503);
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      const existing=(await client.query('SELECT * FROM leadgen.system_mail_settings WHERE id=true FOR UPDATE')).rows[0]||null;
      const input=systemMailInput(body,existing);
      const encrypted=input.password!==null?this.secretBox.encrypt(input.password,SYSTEM_MAIL_AAD):existing.password_encrypted;
      const connectionChanged=!existing||input.password!==null||['smtp_host','smtp_port','smtp_security','smtp_username'].some(key=>existing[key]!==input[key]);
      await client.query(`INSERT INTO leadgen.system_mail_settings(id,smtp_host,smtp_port,smtp_security,smtp_username,password_encrypted,from_address,from_name,reply_to,
          enabled,events,updated_by,updated_at) VALUES(true,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())
        ON CONFLICT(id) DO UPDATE SET smtp_host=EXCLUDED.smtp_host,smtp_port=EXCLUDED.smtp_port,smtp_security=EXCLUDED.smtp_security,
          smtp_username=EXCLUDED.smtp_username,password_encrypted=EXCLUDED.password_encrypted,from_address=EXCLUDED.from_address,
          from_name=EXCLUDED.from_name,reply_to=EXCLUDED.reply_to,enabled=EXCLUDED.enabled,events=EXCLUDED.events,updated_by=EXCLUDED.updated_by,updated_at=now(),
          last_test_at=CASE WHEN $12 THEN NULL ELSE leadgen.system_mail_settings.last_test_at END,
          last_test_ok=CASE WHEN $12 THEN NULL ELSE leadgen.system_mail_settings.last_test_ok END,
          last_error_code=CASE WHEN $12 THEN NULL ELSE leadgen.system_mail_settings.last_error_code END`,
        [input.smtp_host,input.smtp_port,input.smtp_security,input.smtp_username,encrypted,input.from_address,input.from_name,input.reply_to,
          input.enabled,input.events,actorText(actor),connectionChanged]);
      // History: what changed, never the password itself.
      const changed=existing?['smtp_host','smtp_port','smtp_security','smtp_username','from_address','from_name','reply_to']
        .filter(key=>existing[key]!==input[key]).concat(String(existing.events)!==String(input.events)?['events']:[]):['created'];
      const event=(action,detail={})=>client.query('INSERT INTO leadgen.system_mail_settings_events(action,detail,changed_by) VALUES($1,$2::jsonb,$3)',
        [action,JSON.stringify(detail),actorText(actor)]);
      if(changed.length)await event('SAVED',{changed,smtp_host:input.smtp_host,smtp_port:input.smtp_port,smtp_security:input.smtp_security,
        from_address:input.from_address,events:input.events});
      if(existing&&input.password!==null)await event('PASSWORD_REPLACED');
      if(!existing||existing.enabled!==input.enabled)await event(input.enabled?'ENABLED':'DISABLED');
      await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
    return this.get();
  }

  async remove(actor){
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      const removed=await client.query('DELETE FROM leadgen.system_mail_settings WHERE id=true RETURNING smtp_host,from_address');
      if(removed.rowCount)await client.query(`INSERT INTO leadgen.system_mail_settings_events(action,detail,changed_by) VALUES('REMOVED',$1::jsonb,$2)`,
        [JSON.stringify({smtp_host:removed.rows[0].smtp_host,from_address:removed.rows[0].from_address}),actorText(actor)]);
      await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
    return this.get();
  }

  /** Sends a test email to `to` (or the administrator's own address). Ignores the enabled switch and event list. */
  async test(actor,to){
    const recipient=validEmail(to||actor);
    if(!recipient)throw fail('SYSTEM_MAIL_TEST_RECIPIENT_INVALID','Enter the address to send the test email to',422,{field:'to'});
    const row=await this.row();
    if(!row)throw fail('SYSTEM_MAIL_NOT_CONFIGURED','Save the system mailbox first',409);
    if(row.last_test_at&&this.now().getTime()-new Date(row.last_test_at).getTime()<TEST_MIN_INTERVAL_MS)
      throw fail('SYSTEM_MAIL_TEST_TOO_SOON','Wait a few seconds before another test',429);
    const result=await this.deliver('TEST',{to:recipient,actor,settings:row,vars:{}});
    const ok=result.status==='SENT';
    await this.pool.query('UPDATE leadgen.system_mail_settings SET last_test_at=$1,last_test_ok=$2,last_error_code=$3 WHERE id=true',[this.now(),ok,ok?null:result.error_code]);
    await this.pool.query(`INSERT INTO leadgen.system_mail_settings_events(action,detail,changed_by) VALUES('TESTED',$1::jsonb,$2)`,
      [JSON.stringify({ok,error_code:ok?null:result.error_code}),actorText(actor)]);
    return{ok,error_code:ok?null:result.error_code,to:recipient,settings:await this.get()};
  }

  /** One system mail of `kind`. Never throws; returns {status:'SENT'|'FAILED'|'SKIPPED', error_code}. */
  async send(kind,{to,ref_id=null,actor='system',vars={}}={}){
    try{
      if(!SYSTEM_MAIL_KINDS.includes(kind))return{status:'SKIPPED',error_code:'SYSTEM_MAIL_KIND_INVALID'};
      const recipient=validEmail(to);
      if(!recipient)return{status:'SKIPPED',error_code:'SYSTEM_MAIL_RECIPIENT_INVALID'};
      const row=await this.row();
      const skip=!row?'SYSTEM_MAIL_NOT_CONFIGURED':!row.enabled?'SYSTEM_MAIL_DISABLED':!row.events.includes(kind)?'SYSTEM_MAIL_EVENT_OFF':null;
      if(skip)return await this.record({kind,recipient,ref_id,status:'SKIPPED',error_code:skip,actor});
      if(kind==='APPLICATION_RECEIVED'){
        const before=this.receivedQueue.get(recipient)||Promise.resolve();
        const run=before.then(()=>this.sendReceivedCapped({recipient,ref_id,actor,row,vars}));
        const tail=run.catch(()=>{}).finally(()=>{if(this.receivedQueue.get(recipient)===tail)this.receivedQueue.delete(recipient);});
        this.receivedQueue.set(recipient,tail);
        return await run;
      }
      return await this.deliver(kind,{to:recipient,ref_id,actor,settings:row,vars});
    }catch(error){
      this.log?.warn?.(`[system-mail] ${kind} not sent: ${smtpErrorCode(error)}`);
      return{status:'FAILED',error_code:smtpErrorCode(error)};
    }
  }

  async sendReceivedCapped({recipient,ref_id,actor,row,vars}){
    const kind='APPLICATION_RECEIVED';
    const recent=(await this.pool.query(`SELECT count(*)::int n FROM leadgen.system_mail_log WHERE kind='APPLICATION_RECEIVED' AND lower(recipient)=$1
      AND status IN('SENT','FAILED') AND created_at>$2::timestamptz-interval '24 hours'`,[recipient,this.now()])).rows[0].n;
    if(recent>=RECEIVED_PER_ADDRESS_PER_DAY)return this.record({kind,recipient,ref_id,status:'SKIPPED',error_code:'SYSTEM_MAIL_RECIPIENT_DAILY_CAP',actor});
    return this.deliver(kind,{to:recipient,ref_id,actor,settings:row,vars});
  }

  // Renders, sends through a fresh transport and records the attempt. Never throws.
  async deliver(kind,{to,ref_id=null,actor,settings,vars}){
    let status='FAILED',errorCode=null,messageId=null,transport=null,timer=null;
    try{
      const password=this.secretBox.decrypt(settings.password_encrypted,SYSTEM_MAIL_AAD);
      const message=renderSystemMail(kind,{...vars,public_base_url:this.publicBaseUrl},{timeZone:this.timeZone});
      transport=this.transportFactory(transportOptions(settings,password));
      const from=settings.from_name?{name:settings.from_name,address:settings.from_address}:settings.from_address;
      const sending=transport.sendMail({from,to,...(settings.reply_to?{replyTo:settings.reply_to}:{}),subject:message.subject,text:message.text,html:message.html,
        headers:{'Auto-Submitted':'auto-generated','X-Auto-Response-Suppress':'All'}});
      const info=await Promise.race([sending,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error('attempt timeout'),{code:'ATTEMPT_TIMEOUT'})),ATTEMPT_LIMIT_MS);timer.unref?.();})]);
      status='SENT';messageId=info?.messageId?String(info.messageId).slice(0,300):null;
    }catch(error){
      errorCode=smtpErrorCode(error);
      this.log?.warn?.(`[system-mail] ${kind} failed: ${errorCode}`);
    }finally{
      if(timer)clearTimeout(timer);
      try{transport?.close?.();}catch{}
    }
    return this.record({kind,recipient:to,ref_id,status,error_code:errorCode,provider_message_id:messageId,actor});
  }

  async record({kind,recipient,ref_id=null,status,error_code=null,provider_message_id=null,actor}){
    try{
      await this.pool.query(`INSERT INTO leadgen.system_mail_log(kind,recipient,ref_id,status,error_code,provider_message_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [kind,recipient,ref_id,status,error_code?String(error_code).slice(0,80):null,provider_message_id,actorText(actor)]);
    }catch(error){this.log?.warn?.(`[system-mail] log row not written: ${error.code||'ERROR'}`);}
    return{status,error_code};
  }

  /** Latest attempt per ref_id and kind: {ref_id: {KIND: {status, error_code, at}}}. */
  async latestByRef(ids){
    const list=[...new Set((ids||[]).filter(Boolean).map(String))];
    if(!list.length)return{};
    const rows=(await this.pool.query(`SELECT DISTINCT ON(ref_id,kind) ref_id,kind,status,error_code,created_at FROM leadgen.system_mail_log
      WHERE ref_id=ANY($1::uuid[]) ORDER BY ref_id,kind,created_at DESC`,[list])).rows;
    const out={};
    for(const row of rows)(out[row.ref_id]??={})[row.kind]={status:row.status,error_code:row.error_code,at:row.created_at};
    return out;
  }

  // ---- notify helpers (never throw) ----
  applicationReceived(application,actor='public-form'){
    return this.send('APPLICATION_RECEIVED',{to:application.email,ref_id:application.id,actor,
      vars:{contact_name:application.contact_name,company_name:application.company_name}});
  }
  applicationApproved(application,{login_email,temporary_password,trial_ends_at},actor){
    return this.send('APPLICATION_APPROVED',{to:login_email||application.email,ref_id:application.id,actor,
      vars:{contact_name:application.contact_name,company_name:application.company_name,login_email:login_email||application.email,temporary_password,trial_ends_at}});
  }
  applicationRejected(application,{reason=null}={},actor){
    return this.send('APPLICATION_REJECTED',{to:application.email,ref_id:application.id,actor,
      vars:{contact_name:application.contact_name,company_name:application.company_name,reason}});
  }

  /** Receipt for an online payment, to every active sign-in address of the merchant. Never throws.
   *  Returns {status, error_code, results:[{to, status, error_code}]}. */
  async paymentReceived({merchant_id,payment={},checkout=null}={},actor='payments'){
    try{
      const id=merchantUuid(merchant_id);
      const merchant=(await this.pool.query('SELECT id,company_name,contact_name,paid_until FROM leadgen.merchants WHERE id=$1',[id])).rows[0];
      if(!merchant)return{status:'SKIPPED',error_code:'MERCHANT_NOT_FOUND',results:[]};
      const users=(await this.pool.query(`SELECT email,display_name FROM leadgen.workspace_users WHERE merchant_id=$1 AND role='MERCHANT' AND disabled_at IS NULL ORDER BY created_at`,[id])).rows;
      if(!users.length)return{status:'SKIPPED',error_code:'SYSTEM_MAIL_NO_RECIPIENT',results:[]};
      let plan=null;
      const planCode=checkout?.plan_code||payment.plan_code||null;
      if(planCode)plan=(await this.pool.query('SELECT name_zh,name_en FROM leadgen.payment_plans WHERE code=$1',[planCode])).rows[0]||null;
      const vars={company_name:merchant.company_name,contact_name:merchant.contact_name,amount:payment.amount??checkout?.amount,currency:payment.currency??checkout?.currency,
        paid_until:payment.paid_until??merchant.paid_until,plan_name_zh:plan?.name_zh||null,plan_name_en:plan?.name_en||null,reference:payment.external_reference||null};
      const results=[];
      for(const user of users)results.push({to:user.email,...await this.send('PAYMENT_RECEIVED',{to:user.email,ref_id:payment.id||checkout?.id||null,actor,vars})});
      const sent=results.find(item=>item.status==='SENT');
      return{status:sent?'SENT':results[0].status,error_code:sent?null:results[0].error_code,results};
    }catch(error){
      this.log?.warn?.(`[system-mail] payment receipt not sent: ${error.code||'ERROR'}`);
      return{status:'FAILED',error_code:error.code&&/^[A-Z_]+$/.test(error.code)?error.code:'SYSTEM_MAIL_ERROR',results:[]};
    }
  }
}
