// 企业微信群通知 / WeCom group alerts card. The administrator sees it in 系统设置 (Settings); a merchant sees it
// on 我的 (Me). Customer replies, a daily task digest, quote status and (administrator) trial applications
// are posted to a WeCom group through its group bot. The saved webhook address is never shown again,
// only its last four characters.
// API: GET/PUT/DELETE /api/crm/group-notify, POST /api/crm/group-notify/test.
import { bi, esc, stateBlock } from './crm.js';
import { tip } from './tooltips.js';
import { sessionReady } from './session.js';
import { managementRequest } from '../../phase7-ui.js';
import { toast } from './toast.js';

const API = '/api/crm/group-notify';
export const EVENT_LABELS = Object.freeze({
  REPLY: ['客户回复', 'Customer replies', '客户回邮件时发一条消息，含意向和主题', 'A message for each customer reply, with intent and subject'],
  TASK_DIGEST: ['每日待办汇总', 'Daily task digest', '每天在设定时间发一次已逾期和今天到期的任务', 'Once a day at the set time: overdue tasks and tasks due today'],
  QUOTE_STATUS: ['报价单状态', 'Quote status', '报价单或形式发票被标记为接受或拒绝时提醒', 'When a quote or PI is marked accepted or declined'],
  APPLICATION: ['试用申请', 'Trial applications', '有新的试用申请等待审核时提醒', 'When a new trial application is waiting for review']
});
const ERRORS = Object.freeze({
  WECOM_WEBHOOK_INVALID: ['请粘贴企业微信群机器人的 Webhook 地址（https://qyapi.weixin.qq.com/… 开头）', 'Paste the group bot webhook address (starting with https://qyapi.weixin.qq.com/)'],
  GROUP_NOTIFY_WEBHOOK_REQUIRED: ['请先粘贴群机器人的 Webhook 地址', 'Paste the group bot webhook address first'],
  GROUP_NOTIFY_EVENTS_INVALID: ['请选择要发送的消息', 'Choose which messages to send'],
  GROUP_NOTIFY_DIGEST_HOUR_INVALID: ['请选择汇总发送时间', 'Choose the digest time'],
  GROUP_NOTIFY_NOT_FOUND: ['请先保存群机器人地址', 'Save the bot address first'],
  GROUP_NOTIFY_TEST_TOO_SOON: ['请稍等几秒再发测试消息', 'Wait a few seconds before another test'],
  MERCHANT_SECRET_KEY_MISSING: ['暂不能保存，请联系 SIM 管理员', 'Not available yet; contact the SIM administrator'],
  MERCHANT_SECRET_INVALID: ['已保存的地址无法使用，请重新粘贴并保存', 'The saved address cannot be used; paste it again and save'],
  WECOM_ERRCODE_93000: ['机器人地址无效或已被移出群，请重新复制', 'The bot address is invalid or the bot was removed; copy it again'],
  WECOM_ERRCODE_45009: ['发送太频繁，稍后会自动重试', 'Too many messages; it will retry shortly'],
  WECOM_TIMEOUT: ['暂时连不上企业微信，稍后会自动重试', 'WeCom could not be reached; it will retry shortly'],
  WECOM_NETWORK: ['暂时连不上企业微信，稍后会自动重试', 'WeCom could not be reached; it will retry shortly']
});
/** Error code → [zh, en] (exported for tests). */
export function groupNotifyErrorText(code, status) {
  if (ERRORS[code]) return ERRORS[code];
  if (/^WECOM_HTTP_/.test(code || '')) return ERRORS.WECOM_NETWORK;
  if (/^WECOM_ERRCODE_/.test(code || '')) return [`企业微信拒绝了消息（${code.replace('WECOM_ERRCODE_', '')}）`, `WeCom refused the message (${code.replace('WECOM_ERRCODE_', '')})`];
  if (status === 403) return ['当前账号不能修改这项设置', 'Your account cannot change this setting'];
  return ['未能完成，请重试', 'Could not complete; please retry'];
}
const stamp = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '';
const hourText = hour => `${String(hour).padStart(2, '0')}:00`;

/** Status pill shown in the card header (exported for tests). */
export function groupNotifyPill(data) {
  if (!data) return '';
  return !data.configured ? `<span class="pill">${bi('未连接', 'Not connected')}</span>`
    : data.enabled ? `<span class="pill ok"><i class="ti ti-circle-check" aria-hidden="true"></i>${bi('已开启', 'On')}</span>` : `<span class="pill warn">${bi('已暂停', 'Paused')}</span>`;
}

/** Card body markup (exported for tests). */
export function groupNotifyMarkup(data, { busy = false } = {}) {
  const off = busy ? ' disabled' : '';
  const events = (data.available_events || []).map(code => {
    const [zh, en, tzh, ten] = EVENT_LABELS[code];
    return `<label class="v4-check"${tip(tzh, ten)}><input type="checkbox" name="events" value="${code}"${(data.events || []).includes(code) ? ' checked' : ''}${off}>${bi(zh, en)}</label>`;
  }).join('');
  const last = data.last_error_code
    ? `<p class="meta v4-warn-text" data-gn-last>${bi(`最近一次未发出：${groupNotifyErrorText(data.last_error_code)[0]}（${stamp(data.last_error_at)}）`, `Last message not delivered: ${groupNotifyErrorText(data.last_error_code)[1]}`)}</p>`
    : data.last_sent_at ? `<p class="meta" data-gn-last>${bi(`最近发送 ${stamp(data.last_sent_at)}`, `Last sent ${new Date(data.last_sent_at).toLocaleString('en-GB', { hour12: false })}`)}</p>` : '';
  const keyMissing = data.encryption_ready === false ? `<p class="meta v4-warn-text">${bi(...ERRORS.MERCHANT_SECRET_KEY_MISSING)}</p>` : '';
  return `<ol class="v4-gn-steps"><li>${bi('在企业微信群里添加“群机器人”', 'In the WeCom group, add a “group bot”')}</li><li>${bi('复制机器人的 Webhook 地址，粘贴到这里', 'Copy its webhook address and paste it here')}</li></ol>
    <form class="v4-gn-form" novalidate data-gn-form>
      <div class="field"><label for="gn-webhook">${bi('Webhook 地址', 'Webhook address')}</label><input id="gn-webhook" name="webhook_url" type="password" autocomplete="off" spellcheck="false" maxlength="200" placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…"${off}${tip('只保存在服务器上，页面不会再显示完整地址', 'Kept on the server; the full address is not shown again')}>
        ${data.webhook_hint ? `<p class="meta" data-gn-hint>${bi(`已保存：${data.webhook_hint}（留空则保持不变）`, `Saved: ${data.webhook_hint} (leave empty to keep it)`)}</p>` : ''}</div>
      <fieldset class="field v4-gn-events"><legend class="lbl">${bi('发送哪些消息', 'Messages to send')}</legend>${events}</fieldset>
      <div class="form-grid"><div class="field"><label for="gn-hour">${bi('每日汇总时间', 'Daily digest time')}</label><select id="gn-hour" name="digest_hour"${off}${tip(`按 ${data.timezone} 时间，每天这个时候发一次待办汇总`, `Sent once a day at this hour (${data.timezone})`)}>${Array.from({ length: 24 }, (_, hour) => `<option value="${hour}"${hour === Number(data.digest_hour) ? ' selected' : ''}>${hourText(hour)}</option>`).join('')}</select><p class="meta">${bi(`时区 ${data.timezone}`, `Time zone ${data.timezone}`)}</p></div></div>
      <ul class="review-list v3-automation-switches"><li><span class="k">${bi('开启群通知', 'Send group alerts')}</span><span class="v"><label class="v4-switch"${tip('关闭后暂停发送，设置保留', 'When off, nothing is sent; the settings are kept')}><input type="checkbox" role="switch" name="enabled"${!data.configured || data.enabled ? ' checked' : ''}${off} aria-label="开启群通知 Send group alerts"><span aria-hidden="true"></span></label></span></li></ul>
      ${keyMissing}${last}
      <p class="v4-form-status" role="status" aria-live="polite" data-gn-status></p>
      <div class="btns"><button class="btn btn-primary" type="submit"${off}${tip('保存群通知设置，每次修改都会留下记录', 'Save the group alert settings; every change is recorded')}>${bi('保存', 'Save')}</button>
        <button class="btn" type="button" data-gn-test${!data.configured || busy ? ' disabled' : ''}${tip('马上向群里发一条测试消息，确认机器人能收到', 'Send one test message to the group now to check the bot')}><i class="ti ti-send" aria-hidden="true"></i>${bi('发送测试消息', 'Send test message')}</button>
        <button class="btn btn-danger" type="button" data-gn-remove${!data.configured || busy ? ' disabled' : ''}${tip('移除群机器人，不再发送群消息', 'Remove the group bot; no more group messages')}>${bi('移除', 'Remove')}</button></div>
    </form>`;
}

/** Form → request body, or a problem [zh, en] (exported for tests). */
export function groupNotifyBody(form, data) {
  const webhook = String(form.webhook_url?.value || '').trim();
  if (!webhook && !data.configured) return { problem: ERRORS.GROUP_NOTIFY_WEBHOOK_REQUIRED };
  if (webhook && !/^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[A-Za-z0-9-]{8,64}$/.test(webhook)) return { problem: ERRORS.WECOM_WEBHOOK_INVALID };
  const events = [...form.querySelectorAll('[name="events"]:checked')].map(input => input.value);
  return { body: { ...(webhook ? { webhook_url: webhook } : {}), events, digest_hour: Number(form.digest_hour.value), timezone: data.timezone, enabled: form.enabled.checked } };
}

const state = { data: null, error: false, busy: false };
function render(root) {
  const host = root.querySelector('[data-gn-body]');
  if (!host) return;
  const pill = root.querySelector('[data-gn-pill]');
  if (pill) pill.innerHTML = state.error ? '' : groupNotifyPill(state.data);
  if (state.error) { host.innerHTML = stateBlock('error', '群通知设置暂未读取', 'Group alerts unavailable', { retry: true }); return; }
  if (!state.data) { host.innerHTML = stateBlock('loading', '正在读取', 'Loading'); return; }
  host.innerHTML = groupNotifyMarkup(state.data, { busy: state.busy });
}
const say = (root, pair) => { const status = root.querySelector('[data-gn-status]'); if (status) status.innerHTML = bi(...pair); };

async function load(root) {
  state.error = false;
  try { state.data = await managementRequest(API); } catch { state.error = true; state.data = null; }
  render(root);
}
async function call(root, options, done) {
  state.busy = true; render(root);
  try { const data = await managementRequest(API + (options.path || ''), { method: options.method, headers: { 'content-type': 'application/json' }, body: options.body ? JSON.stringify(options.body) : undefined });
    state.data = data; state.busy = false; render(root); done?.(data);
  } catch (error) { state.busy = false; render(root); say(root, groupNotifyErrorText(error.code, error.status)); }
}

function mount(root) {
  root.innerHTML = `<section class="card crm-panel v4-gn-card" aria-labelledby="group-notify-title"><header class="card-header crm-panel-header"><div><h3 id="group-notify-title" class="card-title">${bi('企业微信群通知', 'WeCom group alerts')}</h3><p class="crm-panel-summary">${bi('客户回复和每日待办发到企业微信群，团队在手机上就能看到', 'Customer replies and the daily to-do list go to a WeCom group, so the team sees them on the phone')}</p></div><span class="v4-gn-pill" data-gn-pill></span></header><div class="card-body" data-gn-body></div></section>`;
  render(root);
  root.addEventListener('click', event => {
    if (event.target.closest('[data-state-retry]')) { void load(root); return; }
    if (event.target.closest('[data-gn-test]')) {
      void call(root, { method: 'POST', path: '/test' }, data => data.ok
        ? (say(root, ['测试消息已发出，请到群里查看', 'Test message sent; check the group']), toast('测试消息已发出', 'Test message sent'))
        : say(root, groupNotifyErrorText(data.code)));
      return;
    }
    if (event.target.closest('[data-gn-remove]')) {
      if (!globalThis.confirm?.('移除群机器人后不再发送群消息，确定吗？ Remove the group bot?')) return;
      void call(root, { method: 'DELETE' }, () => toast('已移除群机器人', 'Group bot removed'));
    }
  });
  root.addEventListener('submit', event => {
    if (!event.target.matches('[data-gn-form]')) return;
    event.preventDefault();
    const { body, problem } = groupNotifyBody(event.target, state.data);
    if (problem) { say(root, problem); return; }
    void call(root, { method: 'PUT', body }, () => toast('群通知设置已保存', 'Group alert settings saved'));
  });
  return () => load(root);
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('group-notify-root');
  if (root) {
    const reload = mount(root);
    sessionReady.then(user => {
      // Merchants have no Settings page: the card moves to 我的 (Me), below the account card.
      const admin = !user || user.role === 'ADMIN';
      if (!admin) document.getElementById('view-me')?.append(root);
      const view = admin ? 'settings' : 'me';
      document.addEventListener('crm:viewchange', event => { if (event.detail?.view === view) void reload(); });
      if (!document.getElementById(`view-${view}`)?.hidden) void reload();
    });
  }
}
