// 扫描名片 / Scan business card, on the 手动添加企业 page. Take or choose a photo -> it is turned
// upright (EXIF) and reduced to 1600 px / JPEG 0.85 in the browser -> POST
// /api/manual-companies/card-scan (read on SIM's own server, nothing stored) -> the person checks
// and corrects the fields -> "用这些信息添加企业" opens the normal add-company form prefilled; type,
// market and category are still chosen there. Several cards can be scanned one after another.
import { bi, esc } from './crm.js';
import { tip } from './tooltips.js';
import { managementRequest } from '../../phase7-ui.js';

const API = '/api/manual-companies/card-scan';
export const MAX_SIDE = 1600;
export const JPEG_QUALITY = 0.85;
export const MAX_UPLOAD = 8 * 1024 * 1024;
const LOW = 0.6;

export const SCAN_REASONS = Object.freeze({
  CARD_SCAN_NOT_READY: ['名片识别还没有安装好，请联系管理员', 'Card scanning is not set up yet; ask the administrator'],
  CARD_SCAN_RATE_LIMITED: ['识别次数太频繁，请稍等一分钟再试', 'Too many scans; wait a minute and try again'],
  CARD_SCAN_BUSY: ['识别繁忙，请稍后再试', 'Card reading is busy; try again shortly'],
  CARD_SCAN_TIMEOUT: ['识别时间过长，请换一张更清晰的照片', 'Reading took too long; use a clearer photo'],
  CARD_IMAGE_TOO_LARGE: ['照片超过 8 MB', 'The photo is larger than 8 MB'],
  CARD_IMAGE_TYPE: ['请使用 JPG、PNG 或 WebP 照片', 'Use a JPG, PNG or WebP photo'],
  CARD_IMAGE_UNREADABLE: ['这张照片无法读取，请重新拍摄', 'This photo cannot be read; take it again'],
  CARD_IMAGE_DIMENSIONS: ['照片尺寸过大，请重新拍摄', 'The photo is too large; take it again'],
  CARD_IMAGE_REQUIRED: ['请先拍照或选择名片照片', 'Take or choose a photo of the card first'],
  CARD_IMAGE_DECODE: ['这种图片格式无法读取，请换成 JPG 或 PNG', 'This image format cannot be read; use JPG or PNG']
});
export function scanErrorText(error, { admin = false } = {}) {
  const pair = SCAN_REASONS[error?.code];
  if (pair && error.code === 'CARD_SCAN_NOT_READY' && admin) return [`${pair[0]}（运行 npm run ocr:data）`, `${pair[1]} (run npm run ocr:data)`];
  if (pair) return pair;
  if (error?.status === 403) return ['当前账号没有此操作权限', 'Your account cannot do this'];
  return ['识别未完成，请重试', 'The card could not be read; please retry'];
}

const PHONE_KIND = Object.freeze({ mobile: ['手机', 'Mobile'], phone: ['电话', 'Phone'], fax: ['传真', 'Fax'] });
const FREE_MAIL = /@(gmail|googlemail|hotmail|outlook|live|msn|yahoo|ymail|aol|icloud|me|mac|proton|protonmail|gmx|zoho|yandex|qq|foxmail|163|126|yeah|sina|sohu|aliyun|139|189|bol|uol|terra|ig|prodigy)\./i;

/**
 * Photo -> upright JPEG blob, long edge at most 1600 px (EXIF orientation applied by
 * createImageBitmap). Falls back to the original file when the browser cannot decode it but it is
 * a type the server reads.
 */
export async function prepareImage(file, { maxSide = MAX_SIDE, quality = JPEG_QUALITY } = {}) {
  let bitmap = null;
  try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { bitmap = null; }
  if (!bitmap) {
    if (/^image\/(jpeg|png|webp)$/.test(file.type) && file.size <= MAX_UPLOAD) return { blob: file, width: null, height: null, resized: false };
    throw Object.assign(new Error('decode'), { code: 'CARD_IMAGE_DECODE' });
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale)); const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff'; context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (!blob) throw Object.assign(new Error('encode'), { code: 'CARD_IMAGE_DECODE' });
  return { blob, width, height, resized: scale < 1 };
}

/** POST the prepared image; market (optional) helps read numbers written without a country code. */
export function scanCard(blob, market = '') {
  const query = market ? `?market_code=${encodeURIComponent(market)}` : '';
  return managementRequest(`${API}${query}`, { method: 'POST', headers: { 'content-type': blob.type || 'image/jpeg' }, body: blob });
}

const phoneLine = phone => `${phone.value}${PHONE_KIND[phone.kind] ? ` (${PHONE_KIND[phone.kind][0]} ${PHONE_KIND[phone.kind][1]})` : ''}`;
/** Scan result -> the values shown in the editable form. */
export function formValues(result = {}, markets = []) {
  const f = result.fields || {};
  const codes = new Set(markets.map(m => m.code));
  const country = f.country_code?.value && codes.has(f.country_code.value) ? f.country_code.value : '';
  return {
    company_name: f.company_name?.value || '', website: f.website?.value || '', person_name: f.person_name?.value || '', job_title: f.title?.value || '',
    email: f.emails?.[0]?.value || '', other_emails: (f.emails || []).slice(1).map(e => e.value).join(', '),
    phones: (f.phones || []).map(phoneLine).join('\n'), address: f.address?.value || '', market_code: country
  };
}
/** Form values -> add-company prefill (notes carry phones, address, title and extra e-mails). */
export function prefillFrom(values) {
  const notes = [values.phones ? `电话 / Phone:\n${values.phones}` : '', values.address ? `地址 / Address: ${values.address}` : '',
    values.job_title ? `职位 / Title: ${values.job_title}` : '', values.other_emails ? `其他邮箱 / Other emails: ${values.other_emails}` : ''].filter(Boolean);
  const body = notes.length ? `名片 / Business card\n${notes.join('\n')}` : '';
  return {
    company_name: values.company_name.trim(), website: values.website.trim(), market_code: values.market_code || '', notes: body.slice(0, 2000),
    contact: { email: values.email.trim(), person_name: values.person_name.trim(), job_title: values.job_title.trim(), contact_kind: values.person_name.trim() ? 'PERSON' : 'GENERAL' }
  };
}

const state = { opener: null, options: null, onUse: null, market: '', file: null, prepared: null, previewUrl: '', result: null, busy: false, added: '' };
const flag = field => field && field.confidence < LOW ? ` <span class="pill warn">${bi('请核对', 'Check')}</span>` : '';
const input = (id, name, zh, en, value, { type = 'text', wide = false, max = 200, check = null, area = false } = {}) => `<div class="field${wide ? ' wide' : ''}"><label for="${id}">${bi(zh, en)}${flag(check)}</label>${area ? `<textarea id="${id}" name="${name}" maxlength="${max}" rows="3">${esc(value)}</textarea>` : `<input id="${id}" name="${name}" type="${type}" maxlength="${max}" value="${esc(value)}" autocomplete="off">`}</div>`;

function dialog() {
  let box = document.getElementById('card-scan-dialog');
  if (box) return box;
  box = document.createElement('dialog'); box.id = 'card-scan-dialog'; box.className = 'sheet v4-manual-sheet v4-card-sheet'; box.setAttribute('aria-labelledby', 'card-scan-title');
  document.body.append(box);
  box.addEventListener('click', event => {
    if (event.target === box || event.target.closest('[data-card-close]')) { box.close(); return; }
    if (event.target.closest('[data-card-camera]')) { box.querySelector('#card-scan-camera')?.click(); return; }
    if (event.target.closest('[data-card-choose]')) { box.querySelector('#card-scan-file')?.click(); return; }
    if (event.target.closest('[data-card-read]')) { void read(); return; }
    if (event.target.closest('[data-card-again]')) { reset(); render(); box.querySelector('[data-card-camera]')?.focus(); return; }
    if (event.target.closest('[data-card-use]')) use();
  });
  box.addEventListener('change', event => { if (event.target.matches('#card-scan-file, #card-scan-camera') && event.target.files?.[0]) void choose(event.target.files[0]); });
  box.addEventListener('close', () => { reset(); state.opener?.focus?.({ preventScroll: true }); });
  return box;
}
function clearPreview() { if (state.previewUrl) URL.revokeObjectURL(state.previewUrl); state.previewUrl = ''; }
function reset() { clearPreview(); state.seq = (state.seq || 0) + 1; Object.assign(state, { file: null, prepared: null, result: null, busy: false }); }

function pickMarkup() {
  const markets = (state.options?.markets || []).map(m => `<option value="${esc(m.code)}"${m.code === state.market ? ' selected' : ''}>${esc(m.name_zh || m.name_en)} / ${esc(m.name_en)}</option>`).join('');
  return `${state.added ? `<p class="v4-card-added" role="status">${bi(`已添加 ${state.added}，可以继续扫描下一张`, `${state.added} added; scan the next card`)}</p>` : ''}
    <div class="v4-card-pick">
      <button class="btn" type="button" data-card-camera${tip('打开手机相机拍名片正面，尽量拍平、对准、光线充足', 'Open the camera and photograph the front of the card, flat and well lit')}><i class="ti ti-camera" aria-hidden="true"></i>${bi('拍照', 'Take photo')}</button>
      <button class="btn" type="button" data-card-choose${tip('从相册或电脑里选一张名片照片（JPG、PNG、WebP）', 'Choose a card photo from the gallery or computer (JPG, PNG, WebP)')}><i class="ti ti-photo" aria-hidden="true"></i>${bi('选择图片', 'Choose photo')}</button>
      <input id="card-scan-camera" type="file" accept="image/*" capture="environment" hidden>
      <input id="card-scan-file" type="file" accept="image/jpeg,image/png,image/webp,image/*" hidden>
    </div>
    <div class="form-grid">${`<div class="field"><label for="card-scan-market">${bi('名片所在国家（可选）', 'Country on the card (optional)')}</label><select id="card-scan-market" name="scan_market"${tip('没有国际区号的电话号码按这个国家识别', 'Numbers without a country code are read for this country')}><option value="">自动判断 / Detect</option>${markets}</select></div>`}</div>
    ${state.previewUrl ? `<figure class="v4-card-preview"><img src="${esc(state.previewUrl)}" alt="名片照片预览 Card photo preview"></figure>` : `<p class="meta">${bi('照片只用来识别文字，识别完不保存。', 'The photo is only read for its text and is not kept.')}</p>`}`;
}
function resultMarkup() {
  const f = state.result.fields || {};
  const v = formValues(state.result, state.options?.markets || []);
  const markets = (state.options?.markets || []).map(m => `<option value="${esc(m.code)}"${m.code === v.market_code ? ' selected' : ''}>${esc(m.name_zh || m.name_en)} / ${esc(m.name_en)}</option>`).join('');
  const free = v.email && FREE_MAIL.test(v.email);
  return `<p class="meta">${bi('请核对并修改识别结果，再用来添加企业。标“请核对”的内容可能不准。', 'Check and correct the fields before adding the company. Items marked “Check” may be wrong.')}</p>
    <form class="v4-card-form" data-card-form novalidate><div class="form-grid">
      ${input('card-company', 'company_name', '公司名称', 'Company name', v.company_name, { wide: true, check: f.company_name || { confidence: 0 } })}
      ${input('card-website', 'website', '公司网址或域名', 'Website or domain', v.website, { max: 300, check: f.website?.source === 'email' ? { confidence: 0.5 } : f.website || { confidence: 0 } })}
      <div class="field"><label for="card-market">${bi('国家 / 市场', 'Country / market')}${f.country_code && !v.market_code ? ` <span class="pill warn">${bi('不在已开放市场', 'Not an active market')}</span>` : ''}</label><select id="card-market" name="market_code"><option value="">请选择 / Choose</option>${markets}</select></div>
      ${input('card-person', 'person_name', '联系人姓名', 'Person name', v.person_name, { max: 160, check: f.person_name })}
      ${input('card-title', 'job_title', '职位', 'Job title', v.job_title, { max: 160, check: f.title })}
      ${input('card-email', 'email', '邮箱', 'Email', v.email, { type: 'email', max: 254, check: f.emails?.[0] })}
      ${input('card-other-emails', 'other_emails', '其他邮箱', 'Other emails', v.other_emails, { max: 500 })}
      ${input('card-phones', 'phones', '电话（每行一个）', 'Phones (one per line)', v.phones, { wide: true, max: 600, area: true, check: (f.phones || []).find(p => p.confidence < LOW) })}
      ${input('card-address', 'address', '地址', 'Address', v.address, { wide: true, max: 500, check: f.address })}
    </div></form>
    ${free ? `<p class="meta">${bi('这是个人免费邮箱（如 Gmail、QQ），保存为业务邮箱时需要填写公布它的网页。', 'This is a free mailbox (Gmail, QQ …); saving it needs the page that publishes it.')}</p>` : ''}
    <details class="v4-card-raw"><summary>${bi('识别出的原文', 'Recognised text')}</summary><pre tabindex="0" aria-label="识别出的原文 Recognised text">${esc(state.result.text || '')}</pre></details>`;
}
function render() {
  const box = dialog();
  const body = state.result ? resultMarkup() : pickMarkup();
  const canRead = Boolean(state.prepared) && !state.busy;
  const foot = state.result
    ? `<button class="btn" type="button" data-card-again${tip('清空结果，再拍或再选一张名片', 'Clear the result and scan another card')}><i class="ti ti-refresh" aria-hidden="true"></i>${bi('再扫一张', 'Scan another')}</button><button class="btn btn-primary" type="button" data-card-use${tip('打开“添加企业”并填好这些信息；公司类型、市场和类目仍需你选择后保存', 'Open “Add company” with these details; you still choose type, market and category and save')}>${bi('用这些信息添加企业', 'Use to add company')}</button>`
    : `<button class="btn" type="button" data-card-close${tip('关闭，不识别', 'Close without reading')}>${bi('取消', 'Cancel')}</button><button class="btn btn-primary" type="button" data-card-read${canRead ? '' : ' disabled'}${tip('识别照片里的公司、联系人、邮箱和电话', 'Read the company, person, email and phone numbers from the photo')}>${state.busy ? `<i class="ti ti-loader" aria-hidden="true"></i>${bi('正在识别', 'Reading')}` : `<i class="ti ti-scan" aria-hidden="true"></i>${bi('识别', 'Read card')}`}</button>`;
  box.innerHTML = `<div class="sheet-head"><h3 id="card-scan-title">${bi('扫描名片', 'Scan business card')}</h3><button class="btn btn-icon" type="button" data-card-close aria-label="关闭 Close"${tip('关闭', 'Close')}><i class="ti ti-x" aria-hidden="true"></i></button></div>
    <div class="sheet-body"${state.busy ? ' aria-busy="true"' : ''}>${body}<p class="v4-form-status" role="status" aria-live="polite"></p></div><div class="sheet-foot">${foot}</div>`;
}
const status = pair => { const node = dialog().querySelector('.v4-form-status'); if (node) node.innerHTML = pair ? bi(...pair) : ''; };

async function choose(file) {
  state.market = dialog().querySelector('#card-scan-market')?.value || state.market || '';
  reset(); state.added = '';
  try {
    state.prepared = await prepareImage(file);
    if (state.prepared.blob.size > MAX_UPLOAD) throw Object.assign(new Error('large'), { code: 'CARD_IMAGE_TOO_LARGE' });
    state.previewUrl = URL.createObjectURL(state.prepared.blob);
    render(); dialog().querySelector('[data-card-read]')?.focus();
  } catch (error) { state.prepared = null; render(); status(scanErrorText(error)); }
}
async function read() {
  if (!state.prepared || state.busy) return;
  state.market = dialog().querySelector('#card-scan-market')?.value || '';
  state.busy = true; render(); status(['正在识别，通常需要几秒钟', 'Reading the card; this usually takes a few seconds']);
  const seq = state.seq;
  try {
    const result = await scanCard(state.prepared.blob, state.market);
    if (seq !== state.seq) return; // closed or restarted meanwhile
    state.result = result; state.busy = false; clearPreview(); render();
    dialog().querySelector('#card-company')?.focus();
  } catch (error) {
    if (seq !== state.seq) return;
    state.busy = false; render(); status(scanErrorText(error, { admin: Boolean(state.options?.is_admin) }));
  }
}
function use() {
  const form = dialog().querySelector('[data-card-form]');
  if (!form) return;
  const values = Object.fromEntries(['company_name', 'website', 'market_code', 'person_name', 'job_title', 'email', 'other_emails', 'phones', 'address'].map(name => [name, form.elements[name]?.value || '']));
  const prefill = prefillFrom(values);
  const onUse = state.onUse;
  dialog().close();
  reset();
  onUse?.(prefill);
}

/**
 * Open the scan sheet. options: the /api/manual-companies/options payload (markets, is_admin).
 * onUse(prefill): called with {company_name, website, market_code, notes, contact:{...}}.
 * added: company name just saved from the previous card (shows "scan the next card").
 */
export function openCardScan({ options = null, onUse = null, opener = null, added = '' } = {}) {
  const box = dialog();
  state.opener = opener || document.activeElement; state.options = options; state.onUse = onUse; state.added = added;
  reset(); render();
  if (!box.open) box.showModal();
  box.querySelector('[data-card-camera]')?.focus();
}
