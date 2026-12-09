// 商家管理 / Merchants (role ADMIN): list with status, trial / paid period, usage and referral;
// open a merchant account (temporary password shown once), extend trial, mark paid, disable,
// restore, reset password, edit quotas and features. GET/POST/PATCH /api/admin/merchants.
// Migration 082: trial applications from /apply.html (approve opens the account, reject needs a reason)
// and payment records (recording one marks the merchant paid until the covered date).
// Migration 084: each application shows its system mail status (received / approved / rejected) with resend;
// approval shows whether the sign-in email went out next to the temporary password.
import { bi, esc, stateBlock, skeletonRows } from './crm.js';
import { tip } from './tooltips.js';
import { session, sessionReady } from './session.js';
import { statusPill, dateText } from './account.js';
import { managementRequest } from '../../phase7-ui.js';
import { toast } from './toast.js';
import { systemMailErrorText } from './system-mail.js';

const $ = (selector, root = document) => root.querySelector(selector);
const json = (url, body, method = 'POST') => managementRequest(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
export const FILTERS = Object.freeze([['', '全部', 'All'], ['TRIAL', '试用中', 'Trial'], ['ACTIVE', '已开通', 'Active'], ['EXPIRED', '已到期', 'Expired'], ['DISABLED', '已停用', 'Disabled']]);
export const FEATURES = Object.freeze([['research', '客户搜索', 'Lead search'], ['email', '发送邮件', 'Email sending'], ['crm_sync', '同步到飞书表', 'CRM sync']]);
const DEFAULT_QUOTAS = { monthly_searches: 200, daily_emails: 30 };
const state = { items: null, error: false, status: '', q: '', dialogFor: null, applications: null, applicationsError: false };
export const PAYMENT_METHODS = Object.freeze([['BANK', '银行转账', 'Bank transfer'], ['ALIPAY', '支付宝', 'Alipay'], ['WECHAT', '微信支付', 'WeChat Pay'], ['MANUAL', '现金 / 其他线下', 'Cash / offline'], ['STRIPE', 'Stripe', 'Stripe'], ['OTHER', '其他', 'Other']]);
const PAYMENT_CURRENCIES = Object.freeze(['CNY', 'USD', 'EUR', 'HKD']);
const methodName = code => PAYMENT_METHODS.find(([key]) => key === code) || [code, code, code];

// System mail per application: which emails apply to its status, and their latest outcome (system_mail_log).
export const MAIL_KINDS_BY_STATUS = Object.freeze({ PENDING: ['APPLICATION_RECEIVED'], APPROVED: ['APPLICATION_RECEIVED', 'APPLICATION_APPROVED'], REJECTED: ['APPLICATION_RECEIVED', 'APPLICATION_REJECTED'] });
const MAIL_KIND_NAMES = Object.freeze({ APPLICATION_RECEIVED: ['收到通知', 'Receipt'], APPLICATION_APPROVED: ['开通邮件', 'Approval email'], APPLICATION_REJECTED: ['不通过通知', 'Rejection notice'] });
/** Status pills (已发送 / 发送失败 / 未发送) for one application (exported for tests). Empty without mail data. */
export function mailStatusPills(item) {
  if (!item?.mail) return '';
  return `<span class="v4-app-mail">${(MAIL_KINDS_BY_STATUS[item.status] || []).map(kind => {
    const last = item.mail[kind]; const [zh, en] = MAIL_KIND_NAMES[kind];
    const when = last?.at ? ` · ${dateText(last.at)}` : '';
    if (last?.status === 'SENT') return `<span class="pill ok"${tip(`${zh}已发送${when}`, `${en} sent${when}`)}>${bi(`${zh} 已发送`, `${en} sent`)}</span>`;
    if (last?.status === 'FAILED') { const [rzh, ren] = systemMailErrorText(last.error_code); return `<span class="pill bad"${tip(`${zh}发送失败：${rzh}${when}`, `${en} failed: ${ren}`)}>${bi(`${zh} 发送失败`, `${en} failed`)}</span>`; }
    const reason = last?.error_code ? systemMailErrorText(last.error_code) : ['还没有发送记录', 'No attempt yet'];
    return `<span class="pill"${tip(`${zh}未发送：${reason[0]}`, `${en} not sent: ${reason[1]}`)}>${bi(`${zh} 未发送`, `${en} not sent`)}</span>`;
  }).join('')}</span>`;
}
function resendButton(item, kind) {
  const id = esc(item.id);
  if (kind === 'APPLICATION_RECEIVED') return `<button class="btn btn-sm" type="button" data-application-resend="APPLICATION_RECEIVED" data-application-id="${id}"${tip('再发一次“已收到申请”邮件给申请人', 'Send the “application received” email again')}><i class="ti ti-mail-forward" aria-hidden="true"></i>${bi('重发收到通知', 'Resend receipt')}</button>`;
  if (kind === 'APPLICATION_REJECTED') return `<button class="btn btn-sm" type="button" data-application-resend="APPLICATION_REJECTED" data-application-id="${id}"${tip('再发一次不通过通知，可选择是否附上原因', 'Send the rejection notice again; you choose whether to include the reason')}><i class="ti ti-mail-forward" aria-hidden="true"></i>${bi('重发不通过通知', 'Resend notice')}</button>`;
  return `<button class="btn btn-sm" type="button" data-application-resend="APPLICATION_APPROVED" data-application-id="${id}"${tip('生成新的临时密码并发邮件给商家；原来的密码立即失效', 'Create a new temporary password and email it; the old one stops working')}><i class="ti ti-mail-forward" aria-hidden="true"></i>${bi('重新发送开通邮件', 'Resend sign-in email')}</button>`;
}
const applicantLine = item => `${esc(item.contact_name)} · ${esc(item.email)}${item.phone ? ` · ${esc(item.phone)}` : ''}${item.country ? ` · ${esc(item.country)}` : ''}${item.referrer ? ` · ${bi('推荐人', 'Referred by')} ${esc(item.referrer)}` : ''} · ${esc(dateText(item.created_at))}`;

/** Pending trial applications (exported for tests). Decided ones are listed by decidedApplicationsMarkup. */
export function applicationsMarkup(items, { error = false } = {}) {
  if (error) return stateBlock('error', '申请列表暂未读取', 'Applications unavailable', { retry: true });
  if (!items) return skeletonRows(2);
  const pending = items.filter(item => item.status === 'PENDING');
  if (!pending.length) return `<p class="meta">${bi('没有待审核的试用申请', 'No applications waiting for review')}</p>`;
  return `<ul class="v4-key-list">${pending.map(item => `<li><div class="v4-key-row" data-application-row="${esc(item.id)}"><span class="t"><b>${esc(item.company_name)}</b><small>${applicantLine(item)}</small>${item.message ? `<br><small>${esc(item.message)}</small>` : ''}${item.email_in_use ? `<small><span class="pill warn">${bi('这个邮箱已有账号', 'This email already has an account')}</span></small>` : ''}${mailStatusPills(item)}</span>
    <span class="f"><button class="btn btn-sm btn-primary" type="button" data-application-action="approve" data-application-id="${esc(item.id)}"${tip('通过申请：开通 7 天试用账号并显示临时密码', 'Approve: open a 7-day trial account and show the temporary password')}>${bi('通过并开通', 'Approve')}</button><button class="btn btn-sm" type="button" data-application-action="reject" data-application-id="${esc(item.id)}"${tip('不通过，需要写明原因', 'Reject; a reason is required')}>${bi('不通过', 'Reject')}</button>${item.mail ? resendButton(item, 'APPLICATION_RECEIVED') : ''}</span></div></li>`).join('')}</ul>`;
}
/** Recently decided applications with their email status and resend buttons (exported for tests). */
export function decidedApplicationsMarkup(items, { limit = 20 } = {}) {
  const decided = (items || []).filter(item => item.status !== 'PENDING').sort((a, b) => String(b.decided_at || '').localeCompare(String(a.decided_at || ''))).slice(0, limit);
  if (!decided.length) return `<p class="meta">${bi('还没有已处理的申请', 'No decided applications yet')}</p>`;
  return `<ul class="v4-key-list">${decided.map(item => `<li><div class="v4-key-row" data-application-row="${esc(item.id)}"><span class="t"><b>${esc(item.company_name)}</b><small>${applicantLine(item)}</small><small class="v4-app-decision">${item.status === 'APPROVED' ? `<span class="pill ok">${bi('已通过', 'Approved')}</span>` : `<span class="pill">${bi('未通过', 'Rejected')}</span>`} ${esc(dateText(item.decided_at))}${item.decision_reason ? ` · ${bi('原因', 'Reason')} ${esc(item.decision_reason)}` : ''}</small>${mailStatusPills(item)}</span>
    <span class="f">${item.mail ? resendButton(item, item.status === 'APPROVED' ? 'APPLICATION_APPROVED' : 'APPLICATION_REJECTED') : ''}</span></div></li>`).join('')}</ul>`;
}
/** One line about the email that carried (or did not carry) the sign-in details (exported for tests). */
export function emailResultMarkup(email, to) {
  if (!email) return '';
  if (email.status === 'SENT') return `<p class="v4-mail-result ok" data-email-result="SENT"><span class="pill ok"><i class="ti ti-mail-check" aria-hidden="true"></i>${bi('邮件已发出', 'Email sent')}</span> ${bi(`登录信息已发到 ${to}`, `Sign-in details sent to ${to}`)}</p>`;
  const [zh, en] = systemMailErrorText(email.error_code);
  const failed = email.status === 'FAILED';
  return `<p class="v4-mail-result" data-email-result="${esc(email.status)}"><span class="pill ${failed ? 'bad' : 'warn'}">${bi(failed ? '邮件发送失败' : '未发邮件', failed ? 'Email failed' : 'No email sent')}</span> ${bi(`${zh}。请把下面的登录信息手动发给对方`, `${en}. Send the details below yourself`)}</p>`;
}
/** Payment form → problem before sending (exported for tests). */
export function paymentProblem(body, today = new Date()) {
  if (!(body.amount > 0)) return ['请填写收款金额', 'Enter the amount received'];
  if (!/^[A-Z]{3}$/.test(body.currency || '')) return ['请选择币种', 'Choose the currency'];
  if (!body.paid_until || body.paid_until < today.toISOString().slice(0, 10)) return ['服务到期日不能早于今天', 'The covered date cannot be before today'];
  return null;
}
/** Payment history list in the record-payment sheet (exported for tests). */
export function paymentHistoryMarkup(items) {
  if (!items) return `<p class="meta">${bi('正在读取付款记录', 'Loading payments')}</p>`;
  if (!items.length) return `<p class="meta">${bi('还没有付款记录', 'No payments recorded yet')}</p>`;
  return `<ul class="review-list">${items.map(item => `<li><span class="k">${esc(dateText(item.paid_at))} · ${bi(...methodName(item.method).slice(1))}${item.external_reference ? ` · ${esc(item.external_reference)}` : ''}</span><span class="v"><b>${esc(item.currency)} ${esc(Number(item.amount).toLocaleString('en-US', { maximumFractionDigits: 2 }))}</b> · ${bi(`到 ${dateText(item.paid_until)}`, `until ${dateText(item.paid_until)}`)}</span></li>`).join('')}</ul>`;
}

/** Referral tree: who referred whom, by merchant id. */
export function referralIndex(items) {
  const children = new Map();
  for (const item of items || []) { const parent = item.referred_by?.id; if (parent) { if (!children.has(parent)) children.set(parent, []); children.get(parent).push(item); } }
  return children;
}
/** Restoring a disabled merchant returns it to the state its dates allow. */
export function restoreStatus(item, now = new Date()) {
  if (item.paid_until && new Date(item.paid_until) > now) return 'ACTIVE';
  if (item.trial_ends_at && new Date(item.trial_ends_at) > now) return 'TRIAL';
  return 'EXPIRED';
}
export function filterMerchants(items, { status = '', q = '' } = {}) {
  const needle = q.trim().toLowerCase();
  return (items || []).filter(item => (!status || item.status === status) && (!needle || [item.company_name, item.contact_name, item.login_email].some(value => String(value || '').toLowerCase().includes(needle))));
}

/** Read-only view of the merchant's own automatic first email setting and its mailbox state.
 *  The merchant switches it on the Sending mailbox page; SIM only sees it here. */
export function autoSendState(item) {
  const mailbox = item?.mailbox || {};
  if (!mailbox.configured) return { zh: '未绑定发信邮箱', en: 'No sending mailbox', tone: '' };
  if (!mailbox.verified_at) return { zh: '邮箱未验证', en: 'Mailbox not verified', tone: 'warn' };
  if (mailbox.sending_hold) return { zh: '发信已暂停（待商家重新测试连接）', en: 'Sending paused (merchant to re-test)', tone: 'warn' };
  return item?.auto_first_touch_enabled ? { zh: '自动开发信：已开启', en: 'Auto first emails: on', tone: 'ok' } : { zh: '自动开发信：未开启', en: 'Auto first emails: off', tone: '' };
}
function autoSendCell(item) {
  const state = autoSendState(item);
  return `<div class="meta v4-merchant-autosend" data-merchant-autosend="${esc(item.id)}"${tip('由商家在“绑定发信邮箱”页自行开启或关闭', 'The merchant switches this on the Sending mailbox page')}>${state.tone ? `<span class="pill ${state.tone}">${bi(state.zh, state.en)}</span>` : bi(state.zh, state.en)}</div>`;
}

const usageText = (used, limit) => `${used ?? '—'} / ${limit ?? '—'}`;
function periodCell(item) {
  if (item.status === 'TRIAL' || (!item.paid_until && item.trial_ends_at)) return `${bi('试用到', 'Trial ends')} <b>${esc(dateText(item.trial_ends_at))}</b>`;
  if (item.paid_until) return `${bi('付费到', 'Paid until')} <b>${esc(dateText(item.paid_until))}</b>`;
  return '—';
}
function referralCell(item, children) {
  const kids = children.get(item.id) || [];
  return `${item.referred_by ? `<span class="v4-ref-up">${bi('推荐人', 'Referred by')} ${esc(item.referred_by.company_name)}</span>` : ''}${kids.length ? `<span class="v4-ref-down"><i class="ti ti-arrow-elbow-right" aria-hidden="true"></i>${bi(`推荐了 ${kids.length} 家`, `Referred ${kids.length}`)}：${kids.map(kid => esc(kid.company_name)).join('、')}</span>` : ''}${!item.referred_by && !kids.length ? '<span class="meta">—</span>' : ''}${item.referral_code ? `<code class="v4-ref-code">${esc(item.referral_code)}</code>` : ''}`;
}
function actions(item) {
  const id = esc(item.id);
  const disabled = item.status === 'DISABLED';
  return `<div class="v4-row-actions">
    <button class="btn btn-sm" type="button" data-merchant-action="extend" data-merchant-id="${id}"${tip('把试用期往后延长几天', 'Extend the trial by some days')}>${bi('延长试用', 'Extend trial')}</button>
    <button class="btn btn-sm" type="button" data-merchant-action="payment" data-merchant-id="${id}"${tip('记下这笔收款（金额、方式、单号），账号自动改为已开通并延长到期日；可查看历史付款', 'Record a payment (amount, method, reference); the account becomes active until the covered date. Shows past payments')}>${bi('记录付款', 'Record payment')}</button>
    <button class="btn btn-sm" type="button" data-merchant-action="paid" data-merchant-id="${id}"${tip('标记为已付费并设置服务到期日', 'Mark as paid and set the end date')}>${bi('标记已付费', 'Mark paid')}</button>
    <button class="btn btn-sm" type="button" data-merchant-action="quotas" data-merchant-id="${id}"${tip('修改每月找客户次数、每日发信数和可用功能', 'Edit monthly searches, daily emails and features')}>${bi('编辑额度与功能', 'Quotas & features')}</button>
    <button class="btn btn-sm" type="button" data-merchant-action="reset" data-merchant-id="${id}"${tip('生成新的临时密码，商家下次登录时需修改', 'Create a new temporary password; the merchant changes it at next sign-in')}>${bi('重置密码', 'Reset password')}</button>
    <button class="btn btn-sm" type="button" data-merchant-action="reset2fa" data-merchant-id="${id}"${tip('商家手机丢了、恢复码也找不到时使用：关闭他的二步验证，下次只用密码登录', 'For a lost phone and recovery codes: turn the merchant\'s two-step sign-in off; next sign-in needs only the password')}>${bi('重置二步验证', 'Reset two-step')}</button>
    ${disabled ? `<button class="btn btn-sm btn-outline-primary" type="button" data-merchant-action="restore" data-merchant-id="${id}"${tip('恢复这个账号，商家可以重新登录', 'Restore the account so the merchant can sign in')}>${bi('恢复', 'Restore')}</button>` : `<button class="btn btn-sm btn-danger" type="button" data-merchant-action="disable" data-merchant-id="${id}"${tip('停用后商家不能登录，资料保留', 'The merchant cannot sign in; data is kept')}>${bi('停用', 'Disable')}</button>`}
  </div>`;
}

function listMarkup() {
  if (state.error) return stateBlock('error', '商家列表暂未读取', 'Merchants unavailable', { retry: true });
  if (!state.items) return skeletonRows(4);
  const items = filterMerchants(state.items, state);
  if (!state.items.length) return stateBlock('empty', '还没有商家账号，点“新建商家账号”开通第一个', 'No merchants yet; open the first account');
  if (!items.length) return stateBlock('empty', '没有符合条件的商家', 'No matching merchant');
  const children = referralIndex(state.items);
  return `<div class="table-wrap"><table class="v4-merchant-table"><caption class="sr-only">商家 Merchants</caption><thead><tr><th scope="col">${bi('商家', 'Merchant')}</th><th scope="col">${bi('状态', 'Status')}</th><th scope="col">${bi('试用 / 付费期', 'Period')}</th><th scope="col">${bi('用量', 'Usage')}</th><th scope="col">${bi('推荐关系', 'Referrals')}</th><th scope="col">${bi('操作', 'Actions')}</th></tr></thead><tbody>${items.map(item => `<tr data-merchant-row="${esc(item.id)}">
    <td class="m-main"><span class="co">${esc(item.company_name)}</span><span class="meta">${esc(item.contact_name || '')}${item.contact_name ? ' · ' : ''}${esc(item.login_email || '')}</span></td>
    <td class="m-side">${statusPill(item.status)}${autoSendCell(item)}</td>
    <td>${periodCell(item)}</td>
    <td class="v4-usage-cell"><span>${bi('本月搜索', 'Searches')} <b>${usageText(item.usage?.searches_this_month, item.quotas?.monthly_searches)}</b></span><span>${bi('今日发信', 'Emails today')} <b>${usageText(item.usage?.emails_today, item.quotas?.daily_emails)}</b></span><span>${bi('线索', 'Leads')} <b>${item.usage?.leads ?? '—'}</b> · ${bi('最近登录', 'Last sign-in')} ${esc(item.usage?.last_login_at ? dateText(item.usage.last_login_at) : '—')}</span></td>
    <td class="v4-ref-cell">${referralCell(item, children)}</td>
    <td class="m-actions">${actions(item)}</td></tr>`).join('')}</tbody></table></div>`;
}

function render() {
  const list = $('#merchants-list');
  if (list) list.innerHTML = listMarkup();
  const count = $('#merchants-count');
  if (count && state.items) { const by = code => state.items.filter(item => item.status === code).length; count.innerHTML = bi(`共 ${state.items.length} 家 · 试用 ${by('TRIAL')} · 已开通 ${by('ACTIVE')} · 已到期 ${by('EXPIRED')}`, `${state.items.length} merchants · ${by('TRIAL')} trial · ${by('ACTIVE')} active · ${by('EXPIRED')} expired`); }
  document.querySelectorAll('[data-merchant-filter]').forEach(tab => { const on = tab.dataset.merchantFilter === state.status; tab.setAttribute('aria-selected', String(on)); tab.tabIndex = on ? 0 : -1; });
}

function renderApplications() {
  const host = $('#merchant-applications-list');
  if (host) host.innerHTML = applicationsMarkup(state.applications, { error: state.applicationsError });
  const decided = $('#merchant-applications-decided');
  if (decided) { decided.hidden = !state.applications; if (state.applications) decided.querySelector('[data-decided-list]').innerHTML = decidedApplicationsMarkup(state.applications); }
  const count = $('#merchant-applications-count');
  if (count) { const n = (state.applications || []).filter(item => item.status === 'PENDING').length; count.innerHTML = n ? `<span class="pill warn">${bi(`待审核 ${n}`, `${n} waiting`)}</span>` : ''; }
}
export async function loadApplications() {
  state.applicationsError = false;
  try { state.applications = (await managementRequest('/api/admin/merchant-applications'))?.items || []; }
  catch { state.applicationsError = true; state.applications = null; }
  renderApplications();
}

export async function loadMerchants() {
  void loadApplications();
  state.error = false;
  try { state.items = (await managementRequest('/api/admin/merchants'))?.items || []; }
  catch { state.error = true; state.items = null; }
  render();
}

// ---------- Dialog (create, extend, paid, quotas, reset, result) ----------
function dialog() {
  let box = document.getElementById('merchant-dialog');
  if (box) return box;
  box = document.createElement('dialog'); box.id = 'merchant-dialog'; box.className = 'sheet'; box.setAttribute('aria-labelledby', 'merchant-dialog-title');
  document.body.append(box);
  box.addEventListener('click', event => { if (event.target === box || event.target.closest('[data-merchant-close]')) box.close(); });
  box.addEventListener('close', () => state.opener?.focus?.({ preventScroll: true }));
  return box;
}
const field = (id, zh, en, input, cls = '') => `<div class="field${cls ? ` ${cls}` : ''}"><label for="${id}">${bi(zh, en)}</label>${input}</div>`;
const quotaFields = (quotas = DEFAULT_QUOTAS, features = {}) => `<div class="form-grid">${field('merchant-q-search', '每月找客户次数', 'Monthly searches', `<input id="merchant-q-search" name="monthly_searches" type="number" inputmode="numeric" min="0" max="100000" value="${esc(quotas.monthly_searches ?? DEFAULT_QUOTAS.monthly_searches)}">`)}${field('merchant-q-email', '每日发信数', 'Daily emails', `<input id="merchant-q-email" name="daily_emails" type="number" inputmode="numeric" min="0" max="10000" value="${esc(quotas.daily_emails ?? DEFAULT_QUOTAS.daily_emails)}">`)}</div>
  <fieldset class="field"><legend class="lbl">${bi('可用功能', 'Features')}</legend><div class="v4-choice-grid">${FEATURES.map(([key, zh, en]) => `<label class="v4-choice"><input type="checkbox" name="feature_${key}"${features[key] === false ? '' : ' checked'}><span>${esc(zh)}<small>${esc(en)}</small></span></label>`).join('')}</div></fieldset>`;
const sheet = (title, body, submit, submitTip) => `<form method="dialog" class="v4-merchant-form" novalidate><div class="sheet-head"><h3 id="merchant-dialog-title">${title}</h3><button class="btn btn-icon" type="button" data-merchant-close aria-label="关闭 Close"${tip('关闭，不保存', 'Close without saving')}><i class="ti ti-x" aria-hidden="true"></i></button></div><div class="sheet-body">${body}<p class="v4-form-status" role="status" aria-live="polite"></p></div><div class="sheet-foot"><button class="btn" type="button" data-merchant-close${tip(...(submit ? ['取消，不保存', 'Cancel without saving'] : ['关闭窗口；临时密码不会再显示', 'Close; the temporary password will not be shown again']))}>${submit ? bi('取消', 'Cancel') : bi('完成', 'Done')}</button>${submit ? `<button class="btn btn-primary" type="submit"${tip(...submitTip)}>${submit}</button>` : ''}</div></form>`;
const isoDate = date => date.toISOString().slice(0, 10);
const includeReasonBox = () => `<label class="v4-check"${tip('勾选后，邮件里会写明上面的原因；默认不附', 'When ticked, the email states the reason above; off by default')}><input type="checkbox" name="include_reason_in_email">${bi('附上原因发给申请人', 'Include the reason in the email')}</label>`;
const mailToast = (email, sentPair) => {
  if (!email) return;
  if (email.status === 'SENT') toast(...sentPair);
  else { const [zh, en] = systemMailErrorText(email.error_code); toast(`邮件未发出：${zh}`, `Email not sent: ${en}`, { tone: email.status === 'FAILED' ? 'bad' : 'warn' }); }
};

export function passwordResultMarkup({ email, password, created = false, mail = null }) {
  const loginUrl = `${location.origin}/login.html`;
  const text = `登录地址 Sign-in: ${loginUrl}\n登录邮箱 Email: ${email}\n临时密码 Temporary password: ${password}`;
  return `<div class="v4-temp-password"><p>${bi(created ? '账号已开通。请把下面的登录信息发给商家；临时密码只显示这一次。' : '已生成新的临时密码，只显示这一次。', created ? 'Account opened. Send these details to the merchant; the password is shown only once.' : 'A new temporary password was created; it is shown only once.')}</p>${emailResultMarkup(mail, email)}
    <dl class="facts"><div><dt>${bi('登录地址', 'Sign-in page')}</dt><dd>${esc(loginUrl)}</dd></div><div><dt>${bi('登录邮箱', 'Email')}</dt><dd>${esc(email)}</dd></div><div><dt>${bi('临时密码', 'Temporary password')}</dt><dd><code class="v4-password-code">${esc(password)}</code></dd></div></dl>
    <button class="btn btn-primary" type="button" data-copy-text="${esc(text)}"${tip('复制登录地址、邮箱和临时密码，发给商家', 'Copy the sign-in details for the merchant')}><i class="ti ti-copy" aria-hidden="true"></i>${bi('复制登录信息', 'Copy sign-in details')}</button>
    <p class="meta">${bi('商家首次登录后需要修改密码。', 'The merchant must change it at first sign-in.')}</p></div>`;
}

async function loadPaymentHistory(item) {
  const host = document.getElementById('merchant-payment-history');
  if (!host) return;
  try { host.innerHTML = paymentHistoryMarkup((await managementRequest(`/api/admin/merchants/${encodeURIComponent(item.id)}/payments`))?.items || []); }
  catch { host.innerHTML = `<p class="meta">${bi('付款记录暂未读取', 'Payments unavailable')}</p>`; }
}

function open(kind, item = null, mailKind = null) {
  const box = dialog(); state.dialogFor = { kind, item, mailKind }; state.opener = document.activeElement;
  const name = item ? esc(item.company_name) : '';
  if (kind === 'create') {
    const referrers = (state.items || []).map(m => `<option value="${esc(m.id)}">${esc(m.company_name)}</option>`).join('');
    box.innerHTML = sheet(bi('新建商家账号', 'Open a merchant account'), `<div class="form-grid">${field('merchant-company', '公司名称', 'Company', '<input id="merchant-company" name="company_name" maxlength="200" required>')}${field('merchant-contact', '联系人', 'Contact person', '<input id="merchant-contact" name="contact_name" maxlength="120">')}${field('merchant-email', '登录邮箱', 'Sign-in email', '<input id="merchant-email" name="login_email" type="email" maxlength="200" required>')}${field('merchant-trial', '试用天数', 'Trial days', '<input id="merchant-trial" name="trial_days" type="number" inputmode="numeric" min="1" max="365" value="7">')}${field('merchant-referrer', '推荐人（可选）', 'Referred by (optional)', `<select id="merchant-referrer" name="referred_by_merchant_id"><option value="">无 None</option>${referrers}</select>`, 'wide')}</div>${quotaFields()}`, bi('开通账号', 'Open account'), ['建立账号并生成临时密码', 'Create the account and a temporary password']);
  } else if (kind === 'extend') {
    box.innerHTML = sheet(bi(`延长试用 · ${item.company_name}`, 'Extend trial'), `<p class="meta">${bi(`当前试用到 ${dateText(item.trial_ends_at)}`, `Trial currently ends ${dateText(item.trial_ends_at)}`)}</p>${field('merchant-extend', '延长天数', 'Days to add', '<input id="merchant-extend" name="extend_trial_days" type="number" inputmode="numeric" min="1" max="365" value="7" required>')}`, bi('延长', 'Extend'), ['保存新的试用到期日', 'Save the new trial end date']);
  } else if (kind === 'paid') {
    const next = new Date(); next.setFullYear(next.getFullYear() + 1);
    box.innerHTML = sheet(bi(`标记已付费 · ${item.company_name}`, 'Mark as paid'), `${field('merchant-paid', '服务到期日', 'Paid until', `<input id="merchant-paid" name="paid_until" type="date" min="${isoDate(new Date())}" value="${esc(item.paid_until ? String(item.paid_until).slice(0, 10) : isoDate(next))}" required>`)}<p class="meta">${bi('到期后账号自动变为只读，资料保留。', 'After this date the account becomes read-only; data is kept.')}</p>`, bi('标记已付费', 'Mark paid'), ['账号改为已开通，到期日如上', 'Set the account to active until this date']);
  } else if (kind === 'payment') {
    const base = item.paid_until && new Date(item.paid_until) > new Date() ? new Date(item.paid_until) : new Date(); base.setFullYear(base.getFullYear() + 1);
    box.innerHTML = sheet(bi(`记录付款 · ${item.company_name}`, 'Record payment'), `<div class="form-grid">${field('merchant-pay-amount', '收款金额', 'Amount received', '<input id="merchant-pay-amount" name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required>')}${field('merchant-pay-currency', '币种', 'Currency', `<select id="merchant-pay-currency" name="currency">${PAYMENT_CURRENCIES.map(code => `<option value="${code}">${code}</option>`).join('')}</select>`)}${field('merchant-pay-method', '付款方式', 'Method', `<select id="merchant-pay-method" name="method">${PAYMENT_METHODS.map(([key, zh, en]) => `<option value="${key}">${esc(`${zh} ${en}`)}</option>`).join('')}</select>`)}${field('merchant-pay-ref', '单号（可选）', 'Reference (optional)', '<input id="merchant-pay-ref" name="external_reference" maxlength="200">')}${field('merchant-pay-until', '服务到期日', 'Paid until', `<input id="merchant-pay-until" name="paid_until" type="date" min="${isoDate(new Date())}" value="${isoDate(base)}" required>`)}${field('merchant-pay-note', '备注（可选）', 'Note (optional)', '<input id="merchant-pay-note" name="note" maxlength="500">')}</div><p class="meta">${bi('保存后账号改为已开通，到期日取这里和原到期日中较晚的一个。付款记录不能修改或删除。', 'Saving sets the account active until the later of this date and the current end date. Payments cannot be edited or deleted.')}</p><h4>${bi('历史付款', 'Past payments')}</h4><div id="merchant-payment-history">${paymentHistoryMarkup(null)}</div>`, bi('保存付款', 'Save payment'), ['保存这笔付款并延长服务期', 'Save the payment and extend the paid period']);
    void loadPaymentHistory(item);
  } else if (kind === 'approve') {
    box.innerHTML = sheet(bi(`通过申请 · ${item.company_name}`, 'Approve application'), `<dl class="facts"><div><dt>${bi('联系人', 'Contact')}</dt><dd>${esc(item.contact_name)}</dd></div><div><dt>${bi('登录邮箱', 'Sign-in email')}</dt><dd>${esc(item.email)}</dd></div></dl>${field('merchant-approve-trial', '试用天数', 'Trial days', '<input id="merchant-approve-trial" name="trial_days" type="number" inputmode="numeric" min="1" max="365" value="7" required>')}<p class="meta">${bi('通过后会生成临时密码；系统邮箱开启时会自动发到申请人邮箱，页面也会显示一次。', 'A temporary password is created; with the system mailbox on it is emailed to the applicant and also shown here once.')}</p>`, bi('通过并开通', 'Approve and open'), ['开通试用账号并显示临时密码', 'Open the trial account and show the temporary password']);
  } else if (kind === 'reject') {
    box.innerHTML = sheet(bi(`不通过 · ${item.company_name}`, 'Reject application'), `${field('merchant-reject-reason', '原因', 'Reason', '<input id="merchant-reject-reason" name="reason" maxlength="500" required>')}${includeReasonBox()}<p class="meta">${bi('系统邮箱开启时，会礼貌通知申请人。', 'With the system mailbox on, the applicant gets a polite notice.')}</p>`, bi('确认不通过', 'Reject'), ['保存不通过的原因；申请记录会保留', 'Save the reason; the application is kept']);
  } else if (kind === 'resend') {
    const mailKind = state.dialogFor.mailKind;
    if (mailKind === 'APPLICATION_APPROVED') {
      box.innerHTML = sheet(bi(`重新发送开通邮件 · ${item.company_name}`, 'Resend sign-in email'), `<p>${bi(item.password_changed ? '商家已经改过密码。继续会生成新的临时密码并发到登录邮箱，商家现在用的密码立即失效，需要用新密码登录后再修改。' : '会生成新的临时密码并发到登录邮箱，原来的临时密码立即失效。', item.password_changed ? 'The merchant has already changed the password. A new temporary password will be emailed and the current password stops working at once.' : 'A new temporary password will be emailed; the old temporary password stops working at once.')}</p><dl class="facts"><div><dt>${bi('登录邮箱', 'Sign-in email')}</dt><dd>${esc(item.email)}</dd></div></dl>`, bi('重置密码并发送', 'Reset and send'), ['生成新的临时密码并发邮件；原密码立即失效', 'Create a new temporary password and email it; the old one stops working']);
    } else if (mailKind === 'APPLICATION_REJECTED') {
      box.innerHTML = sheet(bi(`重发不通过通知 · ${item.company_name}`, 'Resend rejection notice'), `<dl class="facts"><div><dt>${bi('收件人', 'To')}</dt><dd>${esc(item.email)}</dd></div>${item.decision_reason ? `<div><dt>${bi('原因', 'Reason')}</dt><dd>${esc(item.decision_reason)}</dd></div>` : ''}</dl>${includeReasonBox()}`, bi('发送', 'Send'), ['再发一次不通过通知', 'Send the rejection notice again']);
    } else {
      box.innerHTML = sheet(bi(`重发收到通知 · ${item.company_name}`, 'Resend receipt'), `<p>${bi(`把“已收到申请，1–2 个工作日内审核”邮件再发到 ${item.email}。同一地址 24 小时内最多 3 封。`, `Send the “application received” email to ${item.email} again. At most 3 per address in 24 hours.`)}</p>`, bi('发送', 'Send'), ['再发一次收到通知', 'Send the receipt again']);
    }
  } else if (kind === 'quotas') {
    box.innerHTML = sheet(bi(`编辑额度与功能 · ${item.company_name}`, 'Quotas & features'), `<div class="form-grid">${field('merchant-edit-company', '公司名称', 'Company', `<input id="merchant-edit-company" name="company_name" maxlength="200" value="${name}" required>`)}${field('merchant-edit-contact', '联系人', 'Contact person', `<input id="merchant-edit-contact" name="contact_name" maxlength="120" value="${esc(item.contact_name || '')}">`)}</div>${quotaFields(item.quotas || {}, item.features || {})}`, bi('保存', 'Save'), ['保存额度、功能和公司信息', 'Save quotas, features and company details']);
  } else if (kind === 'reset2fa') {
    box.innerHTML = sheet(bi(`重置二步验证 · ${item.company_name}`, 'Reset two-step sign-in'), `<p>${bi('请先确认是商家本人联系您。重置后商家下次登录只需要密码，可以在“我的”里重新开启。', 'Confirm the request really comes from the merchant. Next sign-in needs only the password; they can turn it on again under Me.')}</p>`, bi('确认重置', 'Reset'), ['关闭这个商家的二步验证', 'Turn this merchant\'s two-step sign-in off']);
  } else if (kind === 'reset' || kind === 'disable') {
    const reset = kind === 'reset';
    box.innerHTML = sheet(bi(`${reset ? '重置密码' : '停用账号'} · ${item.company_name}`, reset ? 'Reset password' : 'Disable account'), `<p>${bi(...(reset ? ['将生成新的临时密码，原密码立即失效。', 'A new temporary password replaces the current one immediately.'] : ['停用后商家不能登录，资料全部保留，之后可以恢复。', 'The merchant cannot sign in; data is kept and you can restore later.']))}</p>`, bi(reset ? '重置密码' : '确认停用', reset ? 'Reset' : 'Disable'), reset ? ['生成新的临时密码', 'Create a new temporary password'] : ['停用这个商家账号', 'Disable this merchant account']);
  }
  if (!box.open) box.showModal();
  box.querySelector('input, select, button[type="submit"]')?.focus();
}

function quotasFrom(form) {
  return { quotas: { monthly_searches: Number(form.monthly_searches.value), daily_emails: Number(form.daily_emails.value) }, features: Object.fromEntries(FEATURES.map(([key]) => [key, form[`feature_${key}`].checked])) };
}
export function createProblem(body) {
  if (!body.company_name) return ['请填写公司名称', 'Enter the company name'];
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.login_email || '')) return ['请填写正确的登录邮箱', 'Enter a valid sign-in email'];
  if (!(body.trial_days >= 1 && body.trial_days <= 365)) return ['试用天数应为 1–365', 'Trial days must be 1–365'];
  if ([body.quotas?.monthly_searches, body.quotas?.daily_emails].some(value => !(value >= 0))) return ['额度应为不小于 0 的数字', 'Quotas must be 0 or more'];
  return null;
}

async function submit(form) {
  const { kind, item } = state.dialogFor || {};
  const status = form.querySelector('.v4-form-status');
  const button = form.querySelector('[type="submit"]');
  const fail = error => { status.innerHTML = bi(...(error?.code === 'APPLICATION_EMAIL_TAKEN' ? ['这个邮箱已有账号，请在商家列表里处理', 'This email already has an account; handle it in the merchant list'] : error?.code === 'APPLICATION_DECIDED' ? ['这个申请已经处理过了', 'This application was already decided'] : error?.code === 'PAYMENT_DUPLICATE' ? ['这个单号已经记录过', 'This reference is already recorded'] : ['SYSTEM_MAIL_NOT_READY', 'SYSTEM_MAIL_UNAVAILABLE'].includes(error?.code) ? systemMailErrorText('SYSTEM_MAIL_NOT_READY') : error?.status === 409 ? ['这个登录邮箱已被使用', 'This sign-in email is already used'] : [400, 422].includes(error?.status) ? ['填写的信息有误，请检查', 'Some details are invalid'] : error?.status === 404 ? ['商家管理服务暂未开放', 'Merchant admin is not available yet'] : ['保存未完成，请重试', 'Could not save; please retry'])); button.disabled = false; };
  button.disabled = true; status.innerHTML = bi('正在保存', 'Saving');
  try {
    if (kind === 'create') {
      const body = { company_name: form.company_name.value.trim(), contact_name: form.contact_name.value.trim() || undefined, login_email: form.login_email.value.trim(), trial_days: Number(form.trial_days.value || 7), referred_by_merchant_id: form.referred_by_merchant_id.value || undefined, ...quotasFrom(form) };
      const problem = createProblem(body); if (problem) { status.innerHTML = bi(...problem); button.disabled = false; return; }
      const result = await json('/api/admin/merchants', body);
      dialog().innerHTML = sheet(bi('商家账号已开通', 'Merchant account opened'), passwordResultMarkup({ email: result?.user?.email || body.login_email, password: result?.temporary_password || '—', created: true }), '', null);
      void loadMerchants(); return;
    }
    if (kind === 'payment') {
      const body = { amount: Number(form.amount.value), currency: form.currency.value, method: form.method.value, paid_until: form.paid_until.value,
        external_reference: form.external_reference.value.trim() || undefined, note: form.note.value.trim() || undefined };
      const problem = paymentProblem(body); if (problem) { status.innerHTML = bi(...problem); button.disabled = false; return; }
      await json(`/api/admin/merchants/${encodeURIComponent(item.id)}/payments`, body);
      dialog().close(); toast('付款已记录，服务期已更新', 'Payment recorded; paid period updated'); void loadMerchants(); return;
    }
    if (kind === 'approve') {
      const days = Number(form.trial_days.value);
      if (!(days >= 1 && days <= 365)) { status.innerHTML = bi('试用天数应为 1–365', 'Trial days must be 1–365'); button.disabled = false; return; }
      const result = await json(`/api/admin/merchant-applications/${encodeURIComponent(item.id)}/approve`, { trial_days: days });
      dialog().innerHTML = sheet(bi('申请已通过，账号已开通', 'Approved; account opened'), passwordResultMarkup({ email: result?.user?.email || item.email, password: result?.temporary_password || '—', created: true, mail: result?.email }), '', null);
      void loadMerchants(); return;
    }
    if (kind === 'reject') {
      const reason = form.reason.value.trim();
      if (!reason) { status.innerHTML = bi('请写明不通过的原因', 'Write the reason'); button.disabled = false; return; }
      const result = await json(`/api/admin/merchant-applications/${encodeURIComponent(item.id)}/reject`, { reason, include_reason_in_email: Boolean(form.include_reason_in_email?.checked) });
      dialog().close(); toast('已标记为不通过', 'Application rejected'); mailToast(result?.email, ['已发邮件通知申请人', 'Applicant notified by email']); void loadApplications(); return;
    }
    if (kind === 'resend') {
      const mailKind = state.dialogFor.mailKind;
      const result = await json(`/api/admin/merchant-applications/${encodeURIComponent(item.id)}/resend-email`, { kind: mailKind, ...(mailKind === 'APPLICATION_REJECTED' ? { include_reason_in_email: Boolean(form.include_reason_in_email?.checked) } : {}) });
      if (mailKind === 'APPLICATION_APPROVED') {
        dialog().innerHTML = sheet(bi(`新的临时密码 · ${item.company_name}`, 'New temporary password'), passwordResultMarkup({ email: result?.login_email || item.email, password: result?.temporary_password || '—', mail: result?.email }), '', null);
      } else { dialog().close(); mailToast(result?.email, ['邮件已重新发送', 'Email sent again']); }
      void loadApplications(); return;
    }
    if (kind === 'reset2fa') {
      const result = await json(`/api/admin/merchants/${encodeURIComponent(item.id)}/reset-2fa`);
      dialog().close();
      toast(...(result?.reset ? ['已重置二步验证，商家下次只用密码登录', 'Two-step sign-in reset; next sign-in needs only the password'] : ['这个商家没有开启二步验证', 'This merchant has not turned two-step sign-in on']));
      return;
    }
    if (kind === 'reset') {
      const result = await json(`/api/admin/merchants/${encodeURIComponent(item.id)}/reset-password`);
      dialog().innerHTML = sheet(bi(`新的临时密码 · ${item.company_name}`, 'New temporary password'), passwordResultMarkup({ email: item.login_email, password: result?.temporary_password || '—' }), '', null);
      return;
    }
    const patch = kind === 'extend' ? { extend_trial_days: Number(form.extend_trial_days.value) }
      : kind === 'paid' ? { status: 'ACTIVE', paid_until: form.paid_until.value }
        : kind === 'quotas' ? { company_name: form.company_name.value.trim(), contact_name: form.contact_name.value.trim(), ...quotasFrom(form) }
          : kind === 'disable' ? { status: 'DISABLED' } : null;
    if (kind === 'extend' && !(patch.extend_trial_days >= 1)) { status.innerHTML = bi('请填写延长天数', 'Enter the days to add'); button.disabled = false; return; }
    if (kind === 'paid' && !patch.paid_until) { status.innerHTML = bi('请选择服务到期日', 'Choose the end date'); button.disabled = false; return; }
    await json(`/api/admin/merchants/${encodeURIComponent(item.id)}`, patch, 'PATCH');
    dialog().close(); toast('已保存', 'Saved'); void loadMerchants();
  } catch (error) { fail(error); }
}

function mount() {
  const root = $('#merchants-root');
  if (!root) return;
  root.innerHTML = `<section class="card" aria-labelledby="merchant-applications-title" id="merchant-applications"><div class="ph"><div><h3 id="merchant-applications-title">${bi('待审核申请', 'Applications')}</h3><p>${bi('来自“申请试用”页面；通过后开通试用账号', 'From the Apply for a trial page; approving opens a trial account')}</p></div><span id="merchant-applications-count"></span></div><div class="pb" id="merchant-applications-list" aria-live="polite"></div><details class="pb v4-app-decided" id="merchant-applications-decided" hidden><summary${tip('查看最近处理过的申请和邮件发送情况，可重发邮件', 'Recently decided applications with their emails; resend from here')}>${bi('已处理的申请', 'Decided applications')}</summary><div data-decided-list></div></details></section><section class="card v4-merchants-card"><div class="toolbar v4-merchants-toolbar"><div class="tabs" role="tablist" aria-label="按状态筛选 Filter by status">${FILTERS.map(([key, zh, en]) => `<button type="button" role="tab" data-merchant-filter="${key}" aria-selected="${key === ''}"${tip(key ? `只看${zh}的商家` : '显示全部商家', key ? `Show ${en.toLowerCase()} merchants` : 'Show every merchant')}>${bi(zh, en)}</button>`).join('')}</div><span class="grow"></span><label class="search inline" for="merchants-search"><i class="ti ti-search" aria-hidden="true"></i><span class="sr-only">搜索商家 Search merchants</span><input id="merchants-search" type="search" autocomplete="off" placeholder="公司、联系人或邮箱 / Company, contact, email"></label><button class="btn btn-primary" type="button" data-merchant-create${tip('为新的供应商或外贸公司开通试用账号', 'Open a trial account for a new supplier')}><i class="ti ti-plus" aria-hidden="true"></i>${bi('新建商家账号', 'New merchant')}</button></div><div id="merchants-list" aria-live="polite"></div></section>`;
  render(); renderApplications();
  root.addEventListener('click', event => {
    if (event.target.closest('[data-state-retry]')) { void loadMerchants(); return; }
    const decide = event.target.closest('[data-application-action]');
    if (decide) { const application = state.applications?.find(row => String(row.id) === decide.dataset.applicationId); if (application) open(decide.dataset.applicationAction, application); return; }
    const resend = event.target.closest('[data-application-resend]');
    if (resend) { const application = state.applications?.find(row => String(row.id) === resend.dataset.applicationId); if (application) open('resend', application, resend.dataset.applicationResend); return; }
    const filter = event.target.closest('[data-merchant-filter]');
    if (filter) { state.status = filter.dataset.merchantFilter; render(); return; }
    if (event.target.closest('[data-merchant-create]')) { open('create'); return; }
    const action = event.target.closest('[data-merchant-action]');
    if (!action) return;
    const item = state.items?.find(m => String(m.id) === action.dataset.merchantId);
    if (!item) return;
    if (action.dataset.merchantAction === 'restore') { void json(`/api/admin/merchants/${encodeURIComponent(item.id)}`, { status: restoreStatus(item) }, 'PATCH').then(() => { toast('账号已恢复', 'Account restored'); void loadMerchants(); }).catch(() => toast('恢复未完成，请重试', 'Could not restore; retry', { tone: 'bad' })); return; }
    open(action.dataset.merchantAction, item);
  });
  root.addEventListener('input', event => { if (event.target.id === 'merchants-search') { state.q = event.target.value; render(); } });
  document.addEventListener('submit', event => { if (event.target.closest('#merchant-dialog')) { event.preventDefault(); void submit(event.target); } });
  document.addEventListener('click', async event => {
    const copy = event.target.closest('[data-copy-text]');
    if (!copy) return;
    try { await navigator.clipboard.writeText(copy.dataset.copyText); toast('登录信息已复制', 'Sign-in details copied'); } catch { toast('请手动选中并复制', 'Select and copy it manually', { tone: 'warn' }); }
  });
  document.addEventListener('crm:viewchange', event => { if (event.detail?.view === 'merchants') void loadMerchants(); });
  sessionReady.then(user => { if (user.role === 'ADMIN' && !document.querySelector('#view-merchants')?.hidden) void loadMerchants(); });
}
if (typeof document !== 'undefined') mount();
