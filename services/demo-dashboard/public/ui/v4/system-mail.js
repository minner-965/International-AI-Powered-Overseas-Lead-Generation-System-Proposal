// 系统邮箱 / System mailbox card (administrator, Settings). SIM's own SMTP mailbox for automatic emails:
// trial application received / approved (with the temporary password) / rejected, and online payment
// receipts. The saved password is never shown again. Presets reuse the merchant mailbox presets.
// API: GET/PUT/DELETE /api/admin/system-mail, POST /api/admin/system-mail/test.
import { bi, esc, stateBlock } from './crm.js';
import { tip } from './tooltips.js';
import { sessionReady } from './session.js';
import { managementRequest } from '../../phase7-ui.js';
import { toast } from './toast.js';

const API = '/api/admin/system-mail';
export const MAIL_EVENT_LABELS = Object.freeze({
  APPLICATION_RECEIVED: ['收到试用申请', 'Application received', '申请人提交后自动回复：已收到，1–2 个工作日内审核', 'Auto-reply to the applicant: received, reviewed within 1–2 working days'],
  APPLICATION_APPROVED: ['申请通过（含临时密码）', 'Approved (with temporary password)', '通过申请时把登录地址、登录邮箱和临时密码发给申请人', 'On approval, send the sign-in page, email and temporary password'],
  APPLICATION_REJECTED: ['申请未通过', 'Application rejected', '不通过时礼貌通知申请人；原因只在您勾选时附上', 'A polite notice on rejection; the reason only when you choose to include it'],
  PAYMENT_RECEIVED: ['收款确认', 'Payment received', '商家在线付款成功后发收据：金额、币种、服务到期日', 'Receipt after an online payment: amount, currency, paid-until date']
});
const ERRORS = Object.freeze({
  SYSTEM_MAIL_HOST_INVALID: ['请填写发信服务器，例如 smtp.exmail.qq.com', 'Enter the SMTP server, e.g. smtp.exmail.qq.com'],
  SYSTEM_MAIL_HOST_PRIVATE: ['请填写邮箱服务商的公网发信服务器', 'Use the provider’s public SMTP server'],
  SYSTEM_MAIL_PORT_INVALID: ['端口应为 1–65535，常用 465 或 587', 'Port must be 1–65535; usually 465 or 587'],
  SYSTEM_MAIL_SECURITY_INVALID: ['请选择加密方式', 'Choose the encryption'],
  SYSTEM_MAIL_USERNAME_REQUIRED: ['请填写邮箱账号', 'Enter the mailbox user name'],
  SYSTEM_MAIL_PASSWORD_REQUIRED: ['请填写邮箱密码或授权码', 'Enter the mailbox password or app password'],
  SYSTEM_MAIL_PASSWORD_INVALID: ['密码格式不正确', 'The password is not valid'],
  SYSTEM_MAIL_FROM_INVALID: ['请填写正确的发件地址', 'Enter a valid sender address'],
  SYSTEM_MAIL_FROM_NAME_INVALID: ['发件人名称不能含 < > " 等符号', 'The sender name cannot contain < > "'],
  SYSTEM_MAIL_REPLY_TO_INVALID: ['请填写正确的回复地址', 'Enter a valid reply-to address'],
  SYSTEM_MAIL_EVENTS_INVALID: ['请选择要发送的邮件', 'Choose which emails to send'],
  SYSTEM_MAIL_NOT_CONFIGURED: ['请先保存系统邮箱', 'Save the system mailbox first'],
  SYSTEM_MAIL_NOT_READY: ['请先设置并开启系统邮箱，并勾选“申请通过”邮件', 'Set up and switch on the system mailbox with the approval email first'],
  SYSTEM_MAIL_TEST_TOO_SOON: ['请稍等几秒再发测试邮件', 'Wait a few seconds before another test'],
  SYSTEM_MAIL_TEST_RECIPIENT_INVALID: ['请填写测试收件地址', 'Enter the address for the test email'],
  SYSTEM_MAIL_DISABLED: ['系统邮箱已暂停', 'The system mailbox is paused'],
  SYSTEM_MAIL_EVENT_OFF: ['这类邮件未开启', 'This email type is switched off'],
  SYSTEM_MAIL_RECIPIENT_DAILY_CAP: ['这个地址 24 小时内已收到 3 封，暂不再发', 'This address already got 3 in 24 hours'],
  MERCHANT_SECRET_KEY_MISSING: ['服务器未设置加密密钥 MERCHANT_SECRET_KEY，暂不能保存', 'MERCHANT_SECRET_KEY is not set on the server; cannot save yet'],
  MERCHANT_SECRET_INVALID: ['已保存的密码无法使用，请重新填写并保存', 'The saved password cannot be used; enter it again and save'],
  SMTP_AUTH_FAILED: ['用户名或密码不正确（部分邮箱需用授权码）', 'User name or password rejected (some providers need an app password)'],
  SMTP_CONNECTION_REFUSED: ['服务器拒绝连接，请检查服务器和端口', 'Connection refused; check the server and port'],
  SMTP_CONNECTION_FAILED: ['连不上发信服务器，请检查服务器和端口', 'Could not connect; check the server and port'],
  SMTP_TIMEOUT: ['连接超时，请检查服务器、端口和加密方式', 'Timed out; check the server, port and encryption'],
  SMTP_TLS_FAILED: ['加密连接失败，请检查加密方式（465 用 TLS，587 用 STARTTLS）', 'Encrypted connection failed; 465 uses TLS, 587 uses STARTTLS'],
  SMTP_HOST_NOT_FOUND: ['找不到这个发信服务器，请检查拼写', 'Server not found; check the spelling'],
  SMTP_RECIPIENT_REJECTED: ['收件地址被拒收', 'The recipient address was rejected'],
  SMTP_MESSAGE_REJECTED: ['邮件被服务器拒收', 'The server rejected the message'],
  SMTP_TEMPORARY_FAILURE: ['服务器暂时无法发送，请稍后再试', 'Temporary server problem; try again later'],
  SMTP_SEND_FAILED: ['发送失败，请检查设置后重试', 'Sending failed; check the settings and retry']
});
/** Error code → [zh, en] (exported for tests and the applications list). */
export function systemMailErrorText(code, status) {
  if (ERRORS[code]) return ERRORS[code];
  if (status === 403) return ['当前账号不能修改这项设置', 'Your account cannot change this setting'];
  return ['未能完成，请重试', 'Could not complete; please retry'];
}
const stamp = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '';
const stampEn = value => value ? new Date(value).toLocaleString('en-GB', { hour12: false }) : '';

export function systemMailPill(data) {
  if (!data) return '';
  return !data.configured ? `<span class="pill">${bi('未设置', 'Not set up')}</span>`
    : data.enabled ? `<span class="pill ok"><i class="ti ti-circle-check" aria-hidden="true"></i>${bi('已开启', 'On')}</span>` : `<span class="pill warn">${bi('已暂停', 'Paused')}</span>`;
}

function lastLines(data) {
  const lines = [];
  if (data.last_test_at) {
    lines.push(data.last_test_ok
      ? `<p class="meta" data-sm-last>${bi(`最近测试 ${stamp(data.last_test_at)}：已发出`, `Last test ${stampEn(data.last_test_at)}: sent`)}</p>`
      : `<p class="meta v4-warn-text" data-sm-last>${bi(`最近测试 ${stamp(data.last_test_at)}：${systemMailErrorText(data.last_error_code)[0]}`, `Last test ${stampEn(data.last_test_at)}: ${systemMailErrorText(data.last_error_code)[1]}`)}</p>`);
  }
  const last = data.last_sent;
  if (last) {
    const [kzh, ken] = MAIL_EVENT_LABELS[last.kind] || [last.kind, last.kind];
    const outcome = last.status === 'SENT' ? ['已发送', 'sent'] : last.status === 'FAILED' ? [`发送失败：${systemMailErrorText(last.error_code)[0]}`, `failed: ${systemMailErrorText(last.error_code)[1]}`] : [`未发送：${systemMailErrorText(last.error_code)[0]}`, `not sent: ${systemMailErrorText(last.error_code)[1]}`];
    lines.push(`<p class="meta${last.status === 'FAILED' ? ' v4-warn-text' : ''}" data-sm-last-sent>${bi(`最近一封（${kzh}）${stamp(last.created_at)}：${outcome[0]}`, `Latest (${ken}) ${stampEn(last.created_at)}: ${outcome[1]}`)}</p>`);
  }
  return lines.join('');
}

/** Card body markup (exported for tests). */
export function systemMailMarkup(data, { busy = false } = {}) {
  const off = busy ? ' disabled' : '';
  const v = key => esc(data[key] ?? '');
  const presets = (data.presets || []).map(item => `<option value="${esc(item.key)}" data-host="${esc(item.smtp_host)}" data-port="${esc(item.smtp_port)}" data-security="${esc(item.smtp_security)}"${data.configured && item.smtp_host && item.smtp_host === data.smtp_host ? ' selected' : ''}>${esc(item.label)}</option>`).join('');
  const security = data.smtp_security || 'TLS';
  const events = (data.available_events || []).map(code => {
    const [zh, en, tzh, ten] = MAIL_EVENT_LABELS[code] || [code, code, code, code];
    return `<label class="v4-check"${tip(tzh, ten)}><input type="checkbox" name="events" value="${esc(code)}"${(data.events || []).includes(code) ? ' checked' : ''}${off}>${bi(zh, en)}</label>`;
  }).join('');
  const field = (id, zh, en, input, extra = '', cls = '') => `<div class="field${cls ? ` ${cls}` : ''}"><label for="${id}">${bi(zh, en)}</label>${input}${extra}</div>`;
  const keyMissing = data.encryption_ready === false ? `<p class="meta v4-warn-text">${bi(...ERRORS.MERCHANT_SECRET_KEY_MISSING)}</p>` : '';
  const noLink = data.login_link === false ? `<p class="meta v4-warn-text" data-sm-nolink>${bi('服务器未设置系统网址（PUBLIC_BASE_URL）：开通邮件不含登录地址，会请申请人联系 SIM', 'PUBLIC_BASE_URL is not set: approval emails have no sign-in link and ask the applicant to contact SIM')}</p>` : '';
  return `<form class="v4-sm-form" novalidate data-sm-form>
      <div class="form-grid">
        ${field('sm-preset', '邮箱服务商', 'Provider', `<select id="sm-preset" name="preset"${off}${tip('选一个常用邮箱，自动填好服务器、端口和加密方式', 'Pick a common provider to fill in the server, port and encryption')}><option value="">${esc('选择 Choose…')}</option>${presets}</select>`, '', 'wide')}
        ${field('sm-host', '发信服务器', 'SMTP server', `<input id="sm-host" name="smtp_host" maxlength="253" autocomplete="off" spellcheck="false" placeholder="smtp.exmail.qq.com" value="${v('smtp_host')}"${off}>`)}
        <div class="v4-sm-pair">${field('sm-port', '端口', 'Port', `<input id="sm-port" name="smtp_port" type="number" inputmode="numeric" min="1" max="65535" value="${esc(data.smtp_port ?? 465)}"${off}>`)}
        ${field('sm-security', '加密方式', 'Encryption', `<select id="sm-security" name="smtp_security"${off}${tip('465 端口一般用 TLS，587 端口一般用 STARTTLS', 'Port 465 usually uses TLS; 587 uses STARTTLS')}><option value="TLS"${security === 'TLS' ? ' selected' : ''}>TLS (SSL)</option><option value="STARTTLS"${security === 'STARTTLS' ? ' selected' : ''}>STARTTLS</option></select>`)}</div>
        ${field('sm-user', '邮箱账号', 'User name', `<input id="sm-user" name="smtp_username" maxlength="320" autocomplete="off" spellcheck="false" value="${v('smtp_username')}"${off}>`)}
        ${field('sm-password', '密码或授权码', 'Password / app password', `<input id="sm-password" name="password" type="password" maxlength="500" autocomplete="new-password"${off}${tip('只保存在服务器上（加密），页面不会再显示', 'Kept encrypted on the server; never shown again')}>`, data.has_password ? `<p class="meta" data-sm-hint>${bi('已保存密码（留空则保持不变）', 'Password saved (leave empty to keep it)')}</p>` : '')}
        ${field('sm-from-name', '发件人名称', 'Sender name', `<input id="sm-from-name" name="from_name" maxlength="100" placeholder="SIM International" value="${v('from_name')}"${off}>`)}
        ${field('sm-from', '发件地址', 'Sender address', `<input id="sm-from" name="from_address" type="email" maxlength="320" spellcheck="false" value="${v('from_address')}"${off}>`)}
        ${field('sm-reply', '回复地址（可选）', 'Reply-to (optional)', `<input id="sm-reply" name="reply_to" type="email" maxlength="320" spellcheck="false" value="${v('reply_to')}"${off}${tip('申请人回复邮件时发到这个地址；留空则回到发件地址', 'Replies go here; empty means the sender address')}>`)}
      </div>
      <fieldset class="field v4-sm-events"><legend class="lbl">${bi('发送哪些邮件', 'Emails to send')}</legend>${events}</fieldset>
      <ul class="review-list v3-automation-switches"><li><span class="k">${bi('开启系统邮箱', 'Send system emails')}</span><span class="v"><label class="v4-switch"${tip('关闭后暂停发送，设置保留', 'When off, nothing is sent; the settings are kept')}><input type="checkbox" role="switch" name="enabled"${!data.configured || data.enabled ? ' checked' : ''}${off} aria-label="开启系统邮箱 Send system emails"><span aria-hidden="true"></span></label></span></li></ul>
      <div class="form-grid">${field('sm-test-to', '测试收件地址（可选）', 'Test recipient (optional)', `<input id="sm-test-to" name="test_to" type="email" maxlength="320" spellcheck="false" placeholder="${esc('默认发到您的登录邮箱 Your sign-in email')}"${off}>`)}</div>
      ${keyMissing}${noLink}${lastLines(data)}
      <p class="v4-form-status" role="status" aria-live="polite" data-sm-status></p>
      <div class="btns"><button class="btn btn-primary" type="submit"${off}${tip('保存系统邮箱设置，每次修改都会留下记录', 'Save the system mailbox; every change is recorded')}>${bi('保存', 'Save')}</button>
        <button class="btn" type="button" data-sm-test${!data.configured || busy ? ' disabled' : ''}${tip('用已保存的设置发一封测试邮件，确认能正常发出', 'Send one test email with the saved settings')}><i class="ti ti-send" aria-hidden="true"></i>${bi('发送测试邮件', 'Send test email')}</button>
        <button class="btn btn-danger" type="button" data-sm-remove${!data.configured || busy ? ' disabled' : ''}${tip('移除系统邮箱，之后不再自动发申请和收款邮件', 'Remove the system mailbox; no more automatic emails')}>${bi('移除', 'Remove')}</button></div>
    </form>`;
}

/** Form → request body, or a problem [zh, en] (exported for tests). */
export function systemMailBody(form, data) {
  const text = name => String(form[name]?.value || '').trim();
  const password = String(form.password?.value || '');
  if (!text('smtp_host')) return { problem: ERRORS.SYSTEM_MAIL_HOST_INVALID };
  if (!text('smtp_username')) return { problem: ERRORS.SYSTEM_MAIL_USERNAME_REQUIRED };
  if (!password && !data?.configured) return { problem: ERRORS.SYSTEM_MAIL_PASSWORD_REQUIRED };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text('from_address'))) return { problem: ERRORS.SYSTEM_MAIL_FROM_INVALID };
  const events = [...form.querySelectorAll('[name="events"]:checked')].map(input => input.value);
  return { body: { smtp_host: text('smtp_host'), smtp_port: Number(text('smtp_port')), smtp_security: text('smtp_security'), smtp_username: text('smtp_username'),
    ...(password ? { password } : {}), from_address: text('from_address'), from_name: text('from_name') || null, reply_to: text('reply_to') || null, events, enabled: Boolean(form.enabled?.checked) } };
}

const state = { data: null, error: false, busy: false };
function render(root) {
  const host = root.querySelector('[data-sm-body]');
  if (!host) return;
  const pill = root.querySelector('[data-sm-pill]');
  if (pill) pill.innerHTML = state.error ? '' : systemMailPill(state.data);
  if (state.error) { host.innerHTML = stateBlock('error', '系统邮箱设置暂未读取', 'System mailbox unavailable', { retry: true }); return; }
  if (!state.data) { host.innerHTML = stateBlock('loading', '正在读取', 'Loading'); return; }
  host.innerHTML = systemMailMarkup(state.data, { busy: state.busy });
}
const say = (root, pair) => { const status = root.querySelector('[data-sm-status]'); if (status) status.innerHTML = bi(...pair); };

async function load(root) {
  state.error = false;
  try { state.data = await managementRequest(API); } catch { state.error = true; state.data = null; }
  render(root);
}
async function call(root, options, done) {
  // Keep what the administrator typed if the request fails (the form is re-rendered from saved data).
  const form = root.querySelector('[data-sm-form]');
  const typed = form ? Object.fromEntries([...form.elements].filter(el => el.name && el.type !== 'checkbox' && el.name !== 'password').map(el => [el.name, el.value])) : {};
  state.busy = true; render(root);
  try {
    const data = await managementRequest(API + (options.path || ''), { method: options.method, headers: { 'content-type': 'application/json' }, body: options.body ? JSON.stringify(options.body) : undefined });
    state.data = data.settings || data; state.busy = false; render(root); done?.(data);
  } catch (error) {
    state.busy = false; render(root);
    const next = root.querySelector('[data-sm-form]');
    if (next) for (const [name, value] of Object.entries(typed)) if (next[name] && 'value' in next[name]) next[name].value = value;
    say(root, systemMailErrorText(error.code, error.status));
  }
}

function mount(root) {
  root.innerHTML = `<section class="card crm-panel v4-sm-card" aria-labelledby="system-mail-title"><header class="card-header crm-panel-header"><div><h3 id="system-mail-title" class="card-title">${bi('系统邮箱（发申请通知和收款通知）', 'System mailbox')}</h3><p class="crm-panel-summary">${bi('试用申请的收到、通过、未通过通知和在线收款收据，从这个邮箱自动发给申请人和商家', 'Application received / approved / rejected notices and payment receipts are sent from this mailbox')}</p></div><span class="v4-sm-pill" data-sm-pill></span></header><div class="card-body" data-sm-body></div></section>`;
  render(root);
  root.addEventListener('change', event => {
    if (event.target.name !== 'preset') return;
    const option = event.target.selectedOptions?.[0];
    const form = event.target.form;
    if (!option?.value || !form) return;
    if (option.dataset.host) form.smtp_host.value = option.dataset.host;
    form.smtp_port.value = option.dataset.port; form.smtp_security.value = option.dataset.security;
  });
  root.addEventListener('click', event => {
    if (event.target.closest('[data-state-retry]')) { void load(root); return; }
    if (event.target.closest('[data-sm-test]')) {
      const to = String(root.querySelector('[name="test_to"]')?.value || '').trim();
      void call(root, { method: 'POST', path: '/test', body: to ? { to } : {} }, data => data.ok
        ? (say(root, [`测试邮件已发到 ${data.to}，请查收`, `Test email sent to ${data.to}`]), toast('测试邮件已发出', 'Test email sent'))
        : say(root, ['测试邮件未发出，原因见上方', 'Test email not sent; see the reason above']));
      return;
    }
    if (event.target.closest('[data-sm-remove]')) {
      if (!globalThis.confirm?.('移除系统邮箱后不再自动发申请和收款邮件，确定吗？ Remove the system mailbox?')) return;
      void call(root, { method: 'DELETE' }, () => toast('已移除系统邮箱', 'System mailbox removed'));
    }
  });
  root.addEventListener('submit', event => {
    if (!event.target.matches('[data-sm-form]')) return;
    event.preventDefault();
    const { body, problem } = systemMailBody(event.target, state.data);
    if (problem) { say(root, problem); return; }
    void call(root, { method: 'PUT', body }, () => toast('系统邮箱已保存', 'System mailbox saved'));
  });
  return () => load(root);
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('system-mail-root');
  if (root) {
    const reload = mount(root);
    sessionReady.then(user => {
      // Administrator only: merchants never see SIM's system mailbox.
      if (user && user.role !== 'ADMIN') { root.remove(); return; }
      document.addEventListener('crm:viewchange', event => { if (event.detail?.view === 'settings') void reload(); });
      if (!document.getElementById('view-settings')?.hidden) void reload();
    });
  }
}
