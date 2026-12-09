// System mail texts (migration 084): bilingual, Chinese first then English, plain text plus simple HTML.
// Every value placed in the HTML is escaped; subjects are fixed text (no interpolation, no header injection).
// The temporary password only ever lives in the message handed to the transport — never in logs.
export const SYSTEM_MAIL_KINDS=Object.freeze(['APPLICATION_RECEIVED','APPLICATION_APPROVED','APPLICATION_REJECTED','PAYMENT_RECEIVED']);
export const SYSTEM_MAIL_LOG_KINDS=Object.freeze([...SYSTEM_MAIL_KINDS,'TEST']);
export const COMPANY='SIM International';
export const PRODUCT_ZH='SIM外贸获客系统';
export const PRODUCT_EN='SIM Overseas Prospecting';

export const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const line=value=>String(value??'').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g,' ').trim();

/** YYYY-MM-DD of a date in the given time zone (default Asia/Shanghai). */
export function mailDate(value,timeZone='Asia/Shanghai'){
  if(!value)return null;
  const date=new Date(value);
  if(Number.isNaN(date.getTime()))return null;
  try{return new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(date);}
  catch{return date.toISOString().slice(0,10);}
}
export const mailAmount=value=>Number(value).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});

/** The sign-in page from PUBLIC_BASE_URL, or null when it is missing or not an http(s) address. */
export function loginUrlFrom(publicBaseUrl){
  const raw=String(publicBaseUrl??'').trim();
  if(!raw)return null;
  try{
    const url=new URL(raw);
    if(!['http:','https:'].includes(url.protocol))return null;
    return `${url.origin}${url.pathname.replace(/\/+$/,'')}/login.html`;
  }catch{return null;}
}

// A block is a list of paragraphs; a paragraph is a string or a list of [label, value] facts.
function textBlock(paragraphs){
  return paragraphs.map(item=>Array.isArray(item)?item.map(([label,value])=>`${label}${value}`).join('\n'):item).join('\n\n');
}
function htmlBlock(paragraphs,lang){
  return `<div lang="${lang}">`+paragraphs.map(item=>Array.isArray(item)
    ?`<table role="presentation" style="border-collapse:collapse;margin:0 0 14px">${item.map(([label,value,code])=>`<tr><td style="padding:2px 12px 2px 0;color:#676f7d;white-space:nowrap;vertical-align:top">${escapeHtml(label.replace(/[：:]\s*$/,''))}</td><td style="padding:2px 0">${code?`<code style="font-family:Consolas,monospace;font-size:15px;background:#f1f3f6;padding:2px 6px;border-radius:4px">${escapeHtml(value)}</code>`:escapeHtml(value)}</td></tr>`).join('')}</table>`
    :`<p style="margin:0 0 14px">${escapeHtml(item).replace(/\n/g,'<br>')}</p>`).join('')+'</div>';
}
function compose(subject,zh,en){
  const text=`${textBlock(zh)}\n\n${COMPANY}\n\n----------------------------------------\n\n${textBlock(en)}\n\n${COMPANY}\n`;
  const html=`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head><body style="margin:0;padding:24px;background:#f3f5f8">`
    +`<div style="max-width:600px;margin:0 auto;padding:24px;background:#ffffff;border:1px solid #e3e7ed;border-radius:8px;font-family:'PingFang SC','Microsoft YaHei','Segoe UI',sans-serif;font-size:14px;line-height:1.6;color:#1e2633">`
    +`${htmlBlock(zh,'zh-CN')}<p style="margin:0 0 20px">${escapeHtml(COMPANY)}</p><hr style="border:0;border-top:1px solid #e3e7ed;margin:20px 0">`
    +`${htmlBlock(en,'en')}<p style="margin:0">${escapeHtml(COMPANY)}</p></div></body></html>`;
  return{subject,text,html};
}

const greetingZh=name=>`${line(name)||'您好'}${line(name)?'，您好：':'：'}`;
const greetingEn=name=>`Dear ${line(name)||'customer'},`;

/** {subject, text, html} for one system mail. `vars` are the values to fill in. */
export function renderSystemMail(kind,vars={},{timeZone='Asia/Shanghai'}={}){
  const company=line(vars.company_name);
  if(kind==='APPLICATION_RECEIVED'){
    return compose(`${PRODUCT_ZH}：已收到您的试用申请 / Application received`,
      [greetingZh(vars.contact_name),`我们已收到${company?` ${company} `:'您'}的 ${PRODUCT_ZH} 试用申请，会在 1–2 个工作日内完成审核，并通过邮件通知您结果。`,'如有问题，请直接回复本邮件。'],
      [greetingEn(vars.contact_name),`We have received the ${PRODUCT_EN} trial application${company?` from ${company}`:''}. We will review it within 1–2 working days and email you the result.`,'If you have any questions, simply reply to this email.']);
  }
  if(kind==='APPLICATION_APPROVED'){
    const url=loginUrlFrom(vars.public_base_url)||null;
    const ends=mailDate(vars.trial_ends_at,timeZone);
    const zhFacts=[...(url?[['登录地址：',url]]:[]),['登录邮箱：',line(vars.login_email)],['临时密码：',String(vars.temporary_password??''),true],...(ends?[['试用到期：',ends]]:[])];
    const enFacts=[...(url?[['Sign-in page: ',url]]:[]),['Sign-in email: ',line(vars.login_email)],['Temporary password: ',String(vars.temporary_password??''),true],...(ends?[['Trial ends: ',ends]]:[])];
    return compose(`${PRODUCT_ZH}：试用账号已开通 / Your trial account is ready`,
      [greetingZh(vars.contact_name),`${company?`${company} 的 `:''}${PRODUCT_ZH} 试用账号已开通。`,zhFacts,
        ...(url?[]:[`请联系 ${COMPANY} 获取登录地址。`]),'首次登录需修改密码。请妥善保管登录信息，不要转发本邮件。'],
      [greetingEn(vars.contact_name),`Your ${PRODUCT_EN} trial account${company?` for ${company}`:''} is ready.`,enFacts,
        ...(url?[]:[`Please contact ${COMPANY} for the sign-in address.`]),'Change the password at first sign-in. Keep these details safe and do not forward this email.']);
  }
  if(kind==='APPLICATION_REJECTED'){
    const reason=line(vars.reason);
    return compose(`${PRODUCT_ZH}：试用申请结果 / About your application`,
      [greetingZh(vars.contact_name),`感谢您申请试用 ${PRODUCT_ZH}。经审核，我们暂时无法为${company?` ${company} `:'您'}开通试用账号。`,...(reason?[[['原因：',reason]]]:[]),'如有疑问，请直接回复本邮件。'],
      [greetingEn(vars.contact_name),`Thank you for applying for a ${PRODUCT_EN} trial. After review, we are unable to open a trial account${company?` for ${company}`:''} at this time.`,...(reason?[[['Reason: ',reason]]]:[]),'If you have any questions, simply reply to this email.']);
  }
  if(kind==='PAYMENT_RECEIVED'){
    const amount=`${line(vars.currency).toUpperCase()} ${mailAmount(vars.amount)}`;
    const until=mailDate(vars.paid_until,timeZone);
    const plan=[line(vars.plan_name_zh||vars.plan_name),line(vars.plan_name_en||vars.plan_name)];
    return compose(`${PRODUCT_ZH}：收款确认 / Payment received`,
      [greetingZh(vars.contact_name||company),`我们已收到${company?` ${company} `:'您'}的付款，感谢您的支持。`,
        [['金额：',amount],...(plan[0]?[['方案：',plan[0]]]:[]),...(until?[['服务有效期至：',until]]:[]),...(vars.reference?[['单号：',line(vars.reference)]]:[])],'如有问题，请直接回复本邮件。'],
      [greetingEn(vars.contact_name||company),`We have received your payment${company?` for ${company}`:''}. Thank you.`,
        [['Amount: ',amount],...(plan[1]?[['Plan: ',plan[1]]]:[]),...(until?[['Paid until: ',until]]:[]),...(vars.reference?[['Reference: ',line(vars.reference)]]:[])],'If you have any questions, simply reply to this email.']);
  }
  if(kind==='TEST'){
    return compose(`${PRODUCT_ZH}：系统邮箱测试 / System mailbox test`,
      ['您好：','这是一封测试邮件。收到它说明系统邮箱设置正确，申请通知和收款通知可以正常发出。'],
      ['Hello,','This is a test email. Receiving it means the system mailbox is set up correctly and application and payment notices can be sent.']);
  }
  throw Object.assign(new Error('Unknown system mail kind'),{code:'SYSTEM_MAIL_KIND_INVALID',status:422});
}
