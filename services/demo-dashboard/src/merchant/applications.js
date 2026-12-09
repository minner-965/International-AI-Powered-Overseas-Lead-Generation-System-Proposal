// Merchant self-service application (migration 082): a company asks for a trial on the public page
// /apply.html; the SIM administrator approves it (the usual createMerchant: trial, temporary password
// shown once to SIM) or rejects it with a reason. Applications are never deleted or changed once decided.
// Migration 084: with a system mailbox (systemMail.js) the applicant is emailed on receipt, approval (with the
// temporary password, never stored) and rejection (the reason only when SIM chooses to include it).
import crypto from 'node:crypto';
import {fail,merchantUuid,normalizeLoginEmail} from './MerchantService.js';

export const APPLICATION_STATUSES=Object.freeze(['PENDING','APPROVED','REJECTED']);
export const RESEND_KINDS=Object.freeze(['APPLICATION_RECEIVED','APPLICATION_APPROVED','APPLICATION_REJECTED']);
const MAIL_KINDS=RESEND_KINDS;
const clean=(value,max)=>{const text=String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();return text?text.slice(0,max):null;};
const cleanBlock=(value,max)=>{const text=String(value??'').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g,' ').trim();return text?text.slice(0,max):null;};

/** Validated application fields from the public form; throws a 422 with the field name. */
export function applicationInput(body={}){
  const company_name=clean(body.company_name,200);
  if(!company_name)throw fail('APPLICATION_COMPANY_REQUIRED','Company name is required',422,{field:'company_name'});
  const contact_name=clean(body.contact_name,120);
  if(!contact_name)throw fail('APPLICATION_CONTACT_REQUIRED','Contact name is required',422,{field:'contact_name'});
  let email;
  try{email=normalizeLoginEmail(body.email);}catch{throw fail('APPLICATION_EMAIL_INVALID','A valid email address is required',422,{field:'email'});}
  const phone=clean(body.phone,40);
  if(phone&&!/^[+\d][\d\s().-]{2,39}$/.test(phone))throw fail('APPLICATION_PHONE_INVALID','Phone number is not valid',422,{field:'phone'});
  return{company_name,contact_name,email,phone,country:clean(body.country,80),referrer:clean(body.referrer,200),message:cleanBlock(body.message,2000)};
}
/** A filled hidden field means an automated sender; it is answered like a success and not stored. */
export const looksAutomated=body=>Boolean(String(body?.website_url2??'').trim());

export class MerchantApplicationService{
  constructor({pool,merchants,salt=process.env.SESSION_SECRET||'sim-applications',systemMail=null}){Object.assign(this,{pool,merchants,salt,systemMail});}
  ipHash(ip){return ip?crypto.createHash('sha256').update(`${this.salt}:${ip}`).digest('hex'):null;}

  /** Stores one application; a second one from the same email while the first is open is not stored again.
   *  `application` is the open application for this email (new or already open), for the receipt email. */
  async submit(body={},{ip=null}={}){
    if(looksAutomated(body))return{status:'RECEIVED'};
    const input=applicationInput(body);
    const row=(await this.pool.query(`INSERT INTO leadgen.merchant_applications(company_name,contact_name,email,phone,country,referrer,message,source_ip_hash)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id,company_name,contact_name,email`,
      [input.company_name,input.contact_name,input.email,input.phone,input.country,input.referrer,input.message,this.ipHash(ip)])).rows[0];
    const application=row||(await this.pool.query(`SELECT id,company_name,contact_name,email FROM leadgen.merchant_applications
      WHERE lower(email)=lower($1) AND status='PENDING' ORDER BY created_at DESC LIMIT 1`,[input.email])).rows[0]||null;
    return{status:'RECEIVED',stored:Boolean(row),application};
  }

  /** The receipt email for a submitted application; never throws (the public answer does not depend on it). */
  async sendReceived(submitted){
    if(!this.systemMail||!submitted?.application)return null;
    return this.systemMail.applicationReceived(submitted.application);
  }

  async list({status}={}){
    const filter=status?String(status).toUpperCase():null;
    if(filter&&!APPLICATION_STATUSES.includes(filter))throw fail('APPLICATION_STATUS_INVALID','Unsupported status',422);
    const rows=(await this.pool.query(`SELECT a.id,a.company_name,a.contact_name,a.email,a.phone,a.country,a.referrer,a.message,a.status,
        a.decision_reason,a.decided_by,a.decided_at,a.merchant_id,a.created_at,
        EXISTS(SELECT 1 FROM leadgen.workspace_users u WHERE lower(u.email)=lower(a.email)) email_in_use
      FROM leadgen.merchant_applications a WHERE ($1::text IS NULL OR a.status=$1) ORDER BY (a.status='PENDING') DESC,a.created_at DESC LIMIT 200`,[filter])).rows;
    const counts=(await this.pool.query(`SELECT status,count(*)::int n FROM leadgen.merchant_applications GROUP BY status`)).rows;
    // Latest system mail attempt per kind (system_mail_log) and, for approved ones, whether the
    // merchant still has to change the temporary password (a resend replaces the current password).
    if(this.systemMail&&rows.length){
      const mail=await this.systemMail.latestByRef(rows.map(row=>row.id)).catch(()=>({}));
      for(const row of rows)row.mail=Object.fromEntries(MAIL_KINDS.map(kind=>[kind,mail[row.id]?.[kind]||null]));
    }
    const approved=rows.filter(row=>row.merchant_id).map(row=>row.merchant_id);
    if(approved.length){
      const users=(await this.pool.query(`SELECT merchant_id,bool_and(must_change_password) pending FROM leadgen.workspace_users WHERE merchant_id=ANY($1::uuid[]) GROUP BY merchant_id`,[approved])).rows;
      for(const row of rows)if(row.merchant_id)row.password_changed=users.find(user=>user.merchant_id===row.merchant_id)?.pending===false;
    }
    return{items:rows,counts:Object.fromEntries(APPLICATION_STATUSES.map(key=>[key,counts.find(row=>row.status===key)?.n||0]))};
  }

  /** Approve: open the merchant account (trial) and record the decision; the temporary password is shown once. */
  async approve(id,input={},actor){
    const applicationId=merchantUuid(id,'application_id');
    const client=await this.pool.connect();
    let result;
    try{
      await client.query('BEGIN');
      const application=(await client.query('SELECT * FROM leadgen.merchant_applications WHERE id=$1 FOR UPDATE',[applicationId])).rows[0];
      if(!application)throw fail('APPLICATION_NOT_FOUND','Application not found',404);
      if(application.status!=='PENDING')throw fail('APPLICATION_DECIDED','This application was already decided',409);
      let created;
      try{
        created=await this.merchants.createMerchant({company_name:application.company_name,contact_name:application.contact_name,login_email:application.email,
          ...(input.trial_days!==undefined?{trial_days:input.trial_days}:{})},actor);
      }catch(error){
        if(error.code==='USER_EMAIL_TAKEN')throw fail('APPLICATION_EMAIL_TAKEN','This email already has an account',409);
        throw error;
      }
      const decided=(await client.query(`UPDATE leadgen.merchant_applications SET status='APPROVED',decided_by=$2,decided_at=now(),merchant_id=$3
        WHERE id=$1 RETURNING id,status,merchant_id,decided_at`,[applicationId,actor,created.merchant.id])).rows[0];
      await client.query('COMMIT');
      result={application:decided,...created,application_row:application};
    }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
    // The approval email carries the temporary password; it is awaited (bounded by the SMTP timeouts) so the
    // administrator sees whether it went out. The password is not stored anywhere.
    const {application_row:row,...approved}=result;
    const email=this.systemMail?await this.systemMail.applicationApproved(row,{login_email:approved.user.email,
      temporary_password:approved.temporary_password,trial_ends_at:approved.merchant.trial_ends_at},actor):null;
    return{...approved,email};
  }

  /** Reject with a reason; the applicant is emailed, with the reason only when include_reason_in_email is true. */
  async reject(id,{reason,include_reason_in_email=false}={},actor){
    const applicationId=merchantUuid(id,'application_id');
    const text=clean(reason,500);
    if(!text)throw fail('APPLICATION_REASON_REQUIRED','Write why the application is rejected',422,{field:'reason'});
    const row=(await this.pool.query(`UPDATE leadgen.merchant_applications SET status='REJECTED',decision_reason=$2,decided_by=$3,decided_at=now()
      WHERE id=$1 AND status='PENDING' RETURNING id,status,decision_reason,decided_at,company_name,contact_name,email`,[applicationId,text,actor])).rows[0];
    if(row){
      const {company_name,contact_name,email:address,...application}=row;
      const email=this.systemMail?await this.systemMail.applicationRejected({id:row.id,company_name,contact_name,email:address},
        {reason:include_reason_in_email===true?text:null},actor):null;
      return{application,email};
    }
    const exists=(await this.pool.query('SELECT status FROM leadgen.merchant_applications WHERE id=$1',[applicationId])).rows[0];
    if(!exists)throw fail('APPLICATION_NOT_FOUND','Application not found',404);
    throw fail('APPLICATION_DECIDED','This application was already decided',409);
  }

  /** Resend one application email. APPLICATION_APPROVED replaces the merchant's password with a new temporary
   *  password (the old one stops working) and emails it; the new password is also returned once to SIM. */
  async resendEmail(id,{kind,include_reason_in_email=false}={},actor){
    const applicationId=merchantUuid(id,'application_id');
    const mailKind=String(kind||'').trim().toUpperCase();
    if(!RESEND_KINDS.includes(mailKind))throw fail('APPLICATION_MAIL_KIND_INVALID','Choose which email to resend',422,{field:'kind'});
    if(!this.systemMail)throw fail('SYSTEM_MAIL_UNAVAILABLE','The system mailbox is not available',503);
    const application=(await this.pool.query('SELECT * FROM leadgen.merchant_applications WHERE id=$1',[applicationId])).rows[0];
    if(!application)throw fail('APPLICATION_NOT_FOUND','Application not found',404);
    const need={APPLICATION_APPROVED:'APPROVED',APPLICATION_REJECTED:'REJECTED'}[mailKind];
    if(need&&application.status!==need)throw fail('APPLICATION_MAIL_KIND_MISMATCH','This email does not match the application status',409);
    if(mailKind==='APPLICATION_RECEIVED')return{email:await this.systemMail.applicationReceived(application,actor)};
    if(mailKind==='APPLICATION_REJECTED')return{email:await this.systemMail.applicationRejected(application,
      {reason:include_reason_in_email===true?application.decision_reason:null},actor)};
    // APPROVED: only while the system mailbox can actually send, so a password is not reset for nothing.
    const settings=await this.systemMail.get();
    if(!settings.configured||!settings.enabled||!settings.events.includes('APPLICATION_APPROVED'))
      throw fail('SYSTEM_MAIL_NOT_READY','Set up and switch on the system mailbox first',409);
    const merchant=(await this.pool.query('SELECT id,trial_ends_at FROM leadgen.merchants WHERE id=$1',[application.merchant_id])).rows[0];
    const user=(await this.pool.query(`SELECT email FROM leadgen.workspace_users WHERE merchant_id=$1 AND role='MERCHANT' ORDER BY (lower(email)=lower($2)) DESC,created_at LIMIT 1`,
      [application.merchant_id,application.email])).rows[0];
    if(!merchant||!user)throw fail('MERCHANT_NOT_FOUND','The merchant account for this application was not found',404);
    const {temporary_password}=await this.merchants.resetPassword(merchant.id);
    const email=await this.systemMail.applicationApproved(application,{login_email:user.email,temporary_password,trial_ends_at:merchant.trial_ends_at},actor);
    return{email,temporary_password,login_email:user.email};
  }
}
