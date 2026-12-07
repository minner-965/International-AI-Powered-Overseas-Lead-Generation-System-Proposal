// WhatsApp 沟通 / WhatsApp chat sheet. Pick a known number (or type one), write the message, open it in the
// user's own WhatsApp (wa.me link, new tab) and then log the chat with the number on the timeline.
// Nothing is sent by the system. Used from the Company Detail follow-up card; any other page can open it
// with openWhatsAppSheet() or a button carrying data-wa-chat data-company-id (and data-opportunity-id or
// data-manual-company-id, data-company-name, data-country-code).
// API: GET /api/crm/companies/:id/chat-numbers[?check=<number>],
//      POST /api/crm/opportunities/:id/activities or POST /api/manual-companies/:id/activities
//      ({activity_type:'WHATSAPP', summary, result, occurred_at, channel_address}).
import { bi, esc, errorText, notifyCrmChange, fromLocalInput, when } from './crm.js';
import { tip } from './tooltips.js';
import { toast } from './toast.js';
import { managementRequest } from '../../phase7-ui.js';

export const WA_TEXT_MAX = 1000;
const E164 = /^\+[1-9][0-9]{6,14}$/;
const SOURCES = Object.freeze({ WHATSAPP: ['WhatsApp 号码', 'WhatsApp number'], PHONE: ['公司电话', 'Company phone'], USED: ['用过的号码', 'Used before'] });

/** At most WA_TEXT_MAX whole characters (same rule as the server, src/crm/chatChannels.js). */
export function waText(text) {
  const chars = Array.from(String(text ?? '').replace(/\r\n/g, '\n'));
  return chars.length > WA_TEXT_MAX ? chars.slice(0, WA_TEXT_MAX).join('') : chars.join('');
}
/** https://wa.me/<digits>?text=<encoded>; null for a number that is not in international format. */
export function waLink(e164, text = '') {
  if (!E164.test(String(e164 || ''))) return null;
  const message = waText(text);
  return `https://wa.me/${e164.slice(1)}${message ? `?text=${encodeURIComponent(message)}` : ''}`;
}
/** Short opening line with the company name. */
export const greeting = companyName => `Hello ${String(companyName || '').trim() || 'there'} team, `;

/** Number choice markup (exported for tests). */
export function numbersMarkup(data, { selected = null } = {}) {
  const items = data?.items || [];
  const hint = data?.calling_code ? `${data.calling_code} …` : '+971 50 123 4567';
  const chips = items.map((item, index) => {
    const [zh, en] = SOURCES[item.source] || SOURCES.USED;
    const used = item.last_used_at ? when(item.last_used_at) : null;
    return `<input type="radio" name="wa_number" id="v4-wa-n-${index}" value="${esc(item.e164)}"${(selected ? selected === item.e164 : index === 0) ? ' checked' : ''}><label for="v4-wa-n-${index}"${tip(`用这个号码打开 WhatsApp（${zh}${used ? `，上次 ${used.zh}` : ''}）`, `Open WhatsApp with this number (${en}${used ? `, last ${used.en}` : ''})`)}>${esc(item.display || item.e164)}<small>${esc(zh)} ${esc(en)}</small></label>`;
  }).join('');
  const other = `<input type="radio" name="wa_number" id="v4-wa-n-other" value=""${items.length ? '' : ' checked'}><label for="v4-wa-n-other"${tip('输入一个新的号码', 'Type another number')}>${bi('其他号码', 'Other number')}</label>`;
  return `<fieldset class="field v4-wa-numbers"><legend class="lbl">${bi('号码', 'Number')}</legend><div class="seg-choice">${chips}${other}</div></fieldset>
    <div class="field v4-wa-other"${items.length ? ' hidden' : ''}><label for="v4-wa-typed">${bi('WhatsApp 号码（带国家区号）', 'WhatsApp number (with country code)')}</label><input id="v4-wa-typed" name="typed" type="tel" inputmode="tel" autocomplete="off" maxlength="40" placeholder="${esc(hint)}"></div>`;
}

let state = null; let opener = null;

function ensureDialog() {
  let dialog = document.getElementById('v4-wa-dialog');
  if (dialog) return dialog;
  dialog = document.createElement('dialog');
  dialog.id = 'v4-wa-dialog'; dialog.className = 'sheet v4-wa-sheet'; dialog.setAttribute('aria-labelledby', 'v4-wa-title');
  dialog.innerHTML = `<form method="dialog" class="v4-wa-form" novalidate>
    <div class="sheet-head"><h3 id="v4-wa-title">${bi('WhatsApp 沟通', 'WhatsApp chat')}</h3><button class="btn btn-icon" type="button" data-wa-close aria-label="关闭 Close"${tip('关闭，不保存', 'Close without saving')}><i class="ti ti-x" aria-hidden="true"></i></button></div>
    <div class="sheet-body">
      <p class="meta v4-wa-company" data-wa-company></p>
      <div data-wa-step="compose">
        <div data-wa-numbers></div>
        <div class="field"><label for="v4-wa-message">${bi('消息', 'Message')}</label><textarea id="v4-wa-message" name="message" rows="5" maxlength="${WA_TEXT_MAX}"></textarea></div>
        <div data-translate-for="#v4-wa-message" data-translate-label="消息|Message"></div>
        <p class="meta">${bi('点“打开 WhatsApp”后，在您自己的 WhatsApp 里确认发送', 'After “Open WhatsApp”, send it from your own WhatsApp')}</p>
      </div>
      <div data-wa-step="log" hidden>
        <p class="v4-wa-opened" data-wa-opened></p>
        <div class="field"><label for="v4-wa-summary">${bi('沟通内容', 'Summary')}</label><textarea id="v4-wa-summary" name="summary" rows="4" maxlength="2000"></textarea></div>
        <div class="form-grid"><div class="field"><label for="v4-wa-result">${bi('结果（可选）', 'Result (optional)')}</label><input id="v4-wa-result" name="result" maxlength="200"></div>
        <div class="field"><label for="v4-wa-next">${bi('下次跟进（可选）', 'Next follow-up (optional)')}</label><input id="v4-wa-next" name="next_follow_up_at" type="datetime-local"></div></div>
      </div>
      <p class="v4-form-status" role="status" aria-live="polite" data-wa-status></p>
    </div>
    <div class="sheet-foot" data-wa-foot="compose"><button class="btn" type="button" data-wa-log-only${tip('不打开 WhatsApp，只记录一次已经发生的沟通', 'Only log a chat that already happened, without opening WhatsApp')}>${bi('只记录', 'Log only')}</button><button class="btn btn-primary" type="button" data-wa-open${tip('在新标签页打开 WhatsApp，消息已填好，由您确认发送', 'Open WhatsApp in a new tab with the message filled in; you send it')}><i class="ti ti-brand-whatsapp" aria-hidden="true"></i>${bi('打开 WhatsApp', 'Open WhatsApp')}</button></div>
    <div class="sheet-foot" data-wa-foot="log" hidden><button class="btn" type="button" data-wa-close${tip('不记录，关闭', 'Close without logging')}>${bi('不记录', 'Skip')}</button><button class="btn btn-primary" type="submit"${tip('把这次沟通和号码记到跟进记录里', 'Save this chat and the number to the activity timeline')}>${bi('记录这次沟通', 'Log this chat')}</button></div>
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector('form');
  dialog.querySelectorAll('[data-wa-close]').forEach(button => button.addEventListener('click', () => dialog.close()));
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => { if (opener?.isConnected) opener.focus({ preventScroll: true }); });
  form.addEventListener('change', event => {
    if (event.target.name !== 'wa_number') return;
    const other = form.querySelector('.v4-wa-other');
    if (other) { other.hidden = Boolean(event.target.value); if (!other.hidden) form.typed.focus(); }
  });
  form.querySelector('[data-wa-open]').addEventListener('click', () => void openChat(dialog));
  form.querySelector('[data-wa-log-only]').addEventListener('click', () => {
    if (state?.onLogOnly) { const next = state.onLogOnly; dialog.close(); next(); } else showLogStep(dialog, null);
  });
  form.addEventListener('submit', event => { event.preventDefault(); void saveLog(dialog); });
  return dialog;
}

const statusOf = dialog => dialog.querySelector('[data-wa-status]');

async function resolveNumber(form) {
  const chosen = form.querySelector('[name="wa_number"]:checked')?.value || '';
  if (chosen) return { e164: chosen, display: state.data?.items?.find(item => item.e164 === chosen)?.display || chosen };
  const typed = form.typed?.value.trim() || '';
  if (!typed) throw Object.assign(new Error('number'), { words: ['请填写对方的 WhatsApp 号码', 'Enter the WhatsApp number'] });
  const payload = await managementRequest(`/api/crm/companies/${encodeURIComponent(state.companyId)}/chat-numbers?check=${encodeURIComponent(typed)}`);
  if (!payload?.check?.ok) throw Object.assign(new Error('number'), { words: ['号码不正确，请带上国家区号，例如 +971 50 123 4567', 'Check the number and include the country code, e.g. +971 50 123 4567'] });
  return { e164: payload.check.e164, display: payload.check.display };
}

async function openChat(dialog) {
  const form = dialog.querySelector('form'); const status = statusOf(dialog);
  const button = form.querySelector('[data-wa-open]'); button.disabled = true; status.innerHTML = '';
  try {
    const number = await resolveNumber(form);
    const link = waLink(number.e164, form.message.value.trim());
    if (!link) throw Object.assign(new Error('number'), { words: ['号码不正确', 'The number is not valid'] });
    window.open(link, '_blank', 'noopener,noreferrer');
    showLogStep(dialog, { ...number, link });
  } catch (error) {
    status.innerHTML = bi(...(error.words || errorText(error)));
    if (error.words && form.typed && !form.typed.closest('[hidden]')) form.typed.focus();
  } finally { button.disabled = false; }
}

function showLogStep(dialog, number) {
  const form = dialog.querySelector('form');
  state.number = number;
  dialog.querySelector('[data-wa-step="compose"]').hidden = true; dialog.querySelector('[data-wa-foot="compose"]').hidden = true;
  dialog.querySelector('[data-wa-step="log"]').hidden = false; dialog.querySelector('[data-wa-foot="log"]').hidden = false;
  dialog.querySelector('#v4-wa-title').innerHTML = bi('记录这次沟通', 'Log this chat');
  dialog.querySelector('[data-wa-opened]').innerHTML = number
    ? `${bi(`已打开 WhatsApp：${number.display}`, `WhatsApp opened: ${number.display}`)} <a class="btn btn-sm" href="${esc(number.link)}" target="_blank" rel="noopener noreferrer"${tip('如果 WhatsApp 没有打开，点这里再打开一次', 'If WhatsApp did not open, open it again here')}>${bi('再次打开', 'Open again')}</a>`
    : bi('记录一次已经发生的 WhatsApp 沟通', 'Log a WhatsApp chat that already happened');
  form.summary.value = form.message.value.trim();
  statusOf(dialog).innerHTML = '';
  form.summary.focus();
}

async function saveLog(dialog) {
  const form = dialog.querySelector('form'); const status = statusOf(dialog);
  const summary = form.summary.value.trim();
  if (!summary) { status.innerHTML = bi('请填写沟通内容', 'Enter a summary'); form.summary.focus(); return; }
  const body = { activity_type: 'WHATSAPP', summary, result: form.result.value.trim() || undefined, occurred_at: new Date().toISOString(),
    next_follow_up_at: fromLocalInput(form.next_follow_up_at.value) || undefined, channel_address: state.number?.e164 || undefined };
  const url = state.opportunityId ? `/api/crm/opportunities/${encodeURIComponent(state.opportunityId)}/activities`
    : `/api/manual-companies/${encodeURIComponent(state.manualCompanyId)}/activities`;
  const submit = form.querySelector('[type="submit"]'); submit.disabled = true; status.innerHTML = bi('正在保存', 'Saving');
  try {
    await managementRequest(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    dialog.close(); toast('已记录这次 WhatsApp 沟通', 'WhatsApp chat logged');
    notifyCrmChange({ type: 'activity', companyId: state.companyId });
  } catch (error) { status.innerHTML = bi(...errorText(error)); }
  finally { submit.disabled = false; }
}

/**
 * Opens the sheet for one company. Give opportunityId (assessed prospect) or manualCompanyId (added by hand).
 * onLogOnly: optional handler for "Log only" (e.g. the plain activity sheet); default logs here without a number.
 */
export async function openWhatsAppSheet({ companyId, companyName = '', countryCode = '', opportunityId = null, manualCompanyId = null, opener: from = document.activeElement, onLogOnly = null } = {}) {
  if (!companyId || (!opportunityId && !manualCompanyId)) return;
  const dialog = ensureDialog();
  const form = dialog.querySelector('form');
  state = { companyId, opportunityId, manualCompanyId, data: null, number: null, onLogOnly }; opener = from;
  form.reset();
  dialog.querySelector('#v4-wa-title').innerHTML = bi('WhatsApp 沟通', 'WhatsApp chat');
  dialog.querySelector('[data-wa-step="compose"]').hidden = false; dialog.querySelector('[data-wa-foot="compose"]').hidden = false;
  dialog.querySelector('[data-wa-step="log"]').hidden = true; dialog.querySelector('[data-wa-foot="log"]').hidden = true;
  dialog.querySelector('[data-wa-company]').textContent = `${companyName}${countryCode ? ` · ${countryCode}` : ''}`;
  form.message.value = greeting(companyName);
  form.next_follow_up_at.value = '';
  statusOf(dialog).innerHTML = '';
  const host = dialog.querySelector('[data-wa-numbers]');
  host.innerHTML = `<p class="meta" aria-busy="true">${bi('正在读取号码', 'Loading numbers')}</p>`;
  if (!dialog.open) dialog.showModal();
  try {
    state.data = await managementRequest(`/api/crm/companies/${encodeURIComponent(companyId)}/chat-numbers`);
    if (state.data?.company_name && !companyName) dialog.querySelector('[data-wa-company]').textContent = state.data.company_name;
  } catch { state.data = { items: [], calling_code: null }; }
  if (!dialog.open || state?.companyId !== companyId) return;
  host.innerHTML = numbersMarkup(state.data);
  (form.querySelector('[name="wa_number"]:checked:not([value=""])') ? form.message : form.typed)?.focus();
  form.message.setSelectionRange?.(form.message.value.length, form.message.value.length);
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-wa-chat][data-company-id]');
    if (!button) return;
    event.preventDefault();
    const d = button.dataset;
    void openWhatsAppSheet({ companyId: d.companyId, companyName: d.companyName || '', countryCode: d.countryCode || '', opportunityId: d.opportunityId || null, manualCompanyId: d.manualCompanyId || null, opener: button });
  });
}
