// 卖方资料 / Seller details for quotes and PIs (migration 083): company, contact, bank and default terms printed
// on every quotation and proforma invoice. Mounted in Settings (#seller-profile-root) and, for every account,
// as a sheet opened from the company's quotes card. API: GET/PUT /api/crm/seller-profile.
import { bi, esc, stateBlock } from './crm.js';
import { tip } from './tooltips.js';
import { sessionReady } from './session.js';
import { managementRequest } from '../../phase7-ui.js';
import { toast } from './toast.js';

export const INCOTERMS = Object.freeze(['EXW', 'FCA', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP']);
export const QUOTE_CURRENCIES = Object.freeze(['USD', 'EUR', 'GBP', 'AED', 'SAR', 'MXN', 'BRL', 'AUD', 'CAD', 'SGD', 'CNY']);
const TEXT_FIELDS = ['company_name', 'company_name_local', 'address', 'phone', 'email', 'website', 'tax_id', 'bank_beneficiary', 'bank_name', 'bank_account', 'bank_swift',
  'bank_address', 'default_incoterm', 'default_port', 'default_payment_terms', 'footer_note', 'default_currency'];
const NUMBER_FIELDS = ['default_validity_days', 'default_deposit_percent'];

/** Form values → request body (only the given keys), or a problem [zh, en]. Exported for tests. */
export function sellerBody(values) {
  const body = {};
  for (const [key, raw] of Object.entries(values)) {
    if (TEXT_FIELDS.includes(key)) body[key] = String(raw ?? '').trim() || null;
    else if (NUMBER_FIELDS.includes(key)) body[key] = String(raw ?? '').trim() === '' ? null : Number(raw);
  }
  if (!body.company_name) return { problem: ['请填写公司英文名称', 'Enter the company name'] };
  if (body.email && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(body.email)) return { problem: ['邮箱格式不对', 'The email address is not valid'] };
  if (body.default_validity_days !== null && body.default_validity_days !== undefined && !(Number.isInteger(body.default_validity_days) && body.default_validity_days >= 1 && body.default_validity_days <= 365))
    return { problem: ['有效天数请填 1 到 365', 'Validity: 1 to 365 days'] };
  if (body.default_deposit_percent !== null && body.default_deposit_percent !== undefined && !(body.default_deposit_percent >= 0 && body.default_deposit_percent <= 100))
    return { problem: ['定金比例请填 0 到 100', 'Deposit: 0 to 100%'] };
  return { body };
}

const input = (id, name, zh, en, value, { type = 'text', max = 200, wide = false, area = false, busy = false, hint = null, extra = '' } = {}) => `<div class="field${wide ? ' wide' : ''}"><label for="${id}">${bi(zh, en)}</label>${area
  ? `<textarea id="${id}" name="${name}" rows="2" maxlength="${max}"${busy ? ' disabled' : ''}${hint ? tip(...hint) : ''}>${esc(value ?? '')}</textarea>`
  : `<input id="${id}" name="${name}" type="${type}" maxlength="${max}" value="${esc(value ?? '')}"${busy ? ' disabled' : ''}${hint ? tip(...hint) : ''}${extra}>`}</div>`;

/** The seller form (exported for tests). `prefix` keeps ids unique when the form is on the page twice. */
export function sellerFormMarkup(data, { busy = false, prefix = 'seller' } = {}) {
  const id = name => `${prefix}-${name}`;
  const currencies = [...new Set([data.default_currency || 'USD', ...QUOTE_CURRENCIES])];
  const select = (name, zh, en, options, value, hint) => `<div class="field"><label for="${id(name)}">${bi(zh, en)}</label><select id="${id(name)}" name="${name}"${busy ? ' disabled' : ''}${tip(...hint)}>${options}</select></div>`;
  return `<form class="v4-seller-form" data-seller-form novalidate>
    <h4 class="v4-quote-sub">${bi('公司', 'Company')}</h4>
    <div class="form-grid">
      ${input(id('company_name'), 'company_name', '公司英文名称', 'Company name', data.company_name, { busy, hint: ['打印在报价单抬头，客户看到的名称', 'Printed at the top of every document'], extra: ' required autocomplete="organization"' })}
      ${input(id('company_name_local'), 'company_name_local', '中文名称', 'Local name', data.company_name_local, { busy })}
      ${input(id('address'), 'address', '地址', 'Address', data.address, { wide: true, area: true, max: 500, busy })}
      ${input(id('phone'), 'phone', '电话', 'Phone', data.phone, { type: 'tel', max: 60, busy })}
      ${input(id('email'), 'email', '邮箱', 'Email', data.email, { type: 'email', max: 320, busy })}
      ${input(id('website'), 'website', '网站', 'Website', data.website, { max: 300, busy })}
      ${input(id('tax_id'), 'tax_id', '税号', 'Tax ID', data.tax_id, { max: 100, busy })}
    </div>
    <h4 class="v4-quote-sub">${bi('收款银行', 'Bank details')}</h4>
    <div class="form-grid">
      ${input(id('bank_beneficiary'), 'bank_beneficiary', '收款人', 'Beneficiary', data.bank_beneficiary, { busy })}
      ${input(id('bank_name'), 'bank_name', '银行名称', 'Bank name', data.bank_name, { busy })}
      ${input(id('bank_account'), 'bank_account', '账号', 'Account no.', data.bank_account, { max: 100, busy })}
      ${input(id('bank_swift'), 'bank_swift', 'SWIFT 代码', 'SWIFT / BIC', data.bank_swift, { max: 20, busy, hint: ['8 位或 11 位字母和数字', '8 or 11 letters and digits'] })}
      ${input(id('bank_address'), 'bank_address', '银行地址', 'Bank address', data.bank_address, { wide: true, area: true, max: 500, busy })}
    </div>
    <h4 class="v4-quote-sub">${bi('默认条款', 'Default terms')}</h4>
    <div class="form-grid">
      ${select('default_currency', '币种', 'Currency', currencies.map(code => `<option value="${esc(code)}"${code === data.default_currency ? ' selected' : ''}>${esc(code)}</option>`).join(''), data.default_currency, ['新报价单默认用这个币种', 'New documents start in this currency'])}
      ${select('default_incoterm', '贸易术语', 'Incoterm', `<option value="">—</option>${INCOTERMS.map(code => `<option value="${code}"${code === data.default_incoterm ? ' selected' : ''}>${code}</option>`).join('')}`, data.default_incoterm, ['例如 FOB、CIF，新报价单默认带上', 'For example FOB or CIF; new documents start with it'])}
      ${input(id('default_port'), 'default_port', '港口', 'Port', data.default_port, { max: 100, busy })}
      ${input(id('default_validity_days'), 'default_validity_days', '有效天数', 'Validity (days)', data.default_validity_days, { type: 'number', busy, hint: ['报价有效期，从出具当天算，1 到 365 天', 'How long a quote is valid, 1 to 365 days'], extra: ' min="1" max="365" step="1" inputmode="numeric"' })}
      ${input(id('default_deposit_percent'), 'default_deposit_percent', '形式发票定金 %', 'PI deposit %', data.default_deposit_percent, { type: 'number', busy, hint: ['形式发票默认的定金比例，0 到 100', 'Default deposit on a proforma invoice, 0 to 100'], extra: ' min="0" max="100" step="0.01" inputmode="decimal"' })}
      ${input(id('default_payment_terms'), 'default_payment_terms', '付款方式', 'Payment terms', data.default_payment_terms, { wide: true, area: true, max: 500, busy })}
      ${input(id('footer_note'), 'footer_note', '页脚说明', 'Footer note', data.footer_note, { wide: true, area: true, max: 1000, busy, hint: ['印在每份单据底部，例如“价格不含税”', 'Printed at the bottom of every document'] })}
    </div>
    ${data.updated_at ? `<p class="meta">${bi(`最近修改 ${new Date(data.updated_at).toLocaleString('zh-CN', { hour12: false })}`, `Last changed ${new Date(data.updated_at).toLocaleString('en-GB', { hour12: false })}`)}</p>` : ''}
    <p class="v4-form-status" role="status" aria-live="polite" data-seller-status></p>
    <div class="btns"><button class="btn btn-primary" type="submit"${busy ? ' disabled' : ''}${tip('保存卖方资料；已出具的单据保留出具时的资料，不受影响', 'Save the seller details; documents already issued keep the details they were issued with')}>${bi('保存卖方资料', 'Save seller details')}</button></div>
  </form>`;
}

const formValues = form => Object.fromEntries([...TEXT_FIELDS, ...NUMBER_FIELDS].filter(name => form.elements[name]).map(name => [name, form.elements[name].value]));
const errorText = error => error?.status === 409 ? ['已被他人修改，请刷新后重试', 'Changed by someone else; refresh and retry']
  : error?.status === 400 ? ['有内容不符合要求，请检查后重试', 'Something is not valid; check and retry'] : ['未能保存，请重试', 'Could not save; please retry'];

/** Wires one form host: load, render and save. Returns load(). */
function wire(root, { prefix, card, onSaved = null }) {
  const state = { data: null, busy: false, error: false };
  const render = () => {
    if (state.error) { root.innerHTML = `${card ? '<section class="card">' : ''}${stateBlock('error', '卖方资料暂未读取', 'Seller details unavailable', { retry: true })}${card ? '</section>' : ''}`; return; }
    if (!state.data) { root.innerHTML = card ? '' : stateBlock('loading', '正在读取', 'Loading'); return; }
    const form = sellerFormMarkup(state.data, { busy: state.busy, prefix });
    root.innerHTML = card
      ? `<section class="card v4-seller-card" aria-labelledby="${prefix}-title"><div class="ph"><div><h3 id="${prefix}-title">${bi('卖方资料（报价单和形式发票用）', 'Seller details for quotes and PIs')}</h3><p>${bi('公司、收款银行和默认条款，会打印在报价单和形式发票上', 'Company, bank and default terms printed on quotations and proforma invoices')}</p></div>${state.data.exists ? '' : `<span class="pill warn">${bi('未填写', 'Not set')}</span>`}</div><div class="pb">${form}</div></section>`
      : form;
  };
  const load = async () => {
    state.error = false;
    try { state.data = await managementRequest('/api/crm/seller-profile'); } catch { state.error = true; }
    render();
  };
  root.addEventListener('click', event => { if (event.target.closest('[data-state-retry]')) void load(); });
  root.addEventListener('submit', async event => {
    if (!event.target.matches('[data-seller-form]')) return;
    event.preventDefault();
    const values = formValues(event.target);
    const { body, problem } = sellerBody(values);
    if (problem) { event.target.querySelector('[data-seller-status]').innerHTML = bi(...problem); return; }
    state.data = { ...state.data, ...values }; state.busy = true; render();
    try {
      state.data = await managementRequest('/api/crm/seller-profile', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, expected_version: state.data.version }) });
      state.busy = false; render(); toast('卖方资料已保存', 'Seller details saved');
      document.dispatchEvent(new CustomEvent('crm:sellerchange'));
      onSaved?.(state.data);
    } catch (error) { state.busy = false; render(); const status = root.querySelector('[data-seller-status]'); if (status) status.innerHTML = bi(...errorText(error)); }
  });
  return load;
}

/** Sheet with the seller form, for accounts without the Settings page. Closes after a save. */
export function openSellerProfileSheet({ opener = null } = {}) {
  let box = document.getElementById('seller-profile-dialog');
  if (!box) {
    box = document.createElement('dialog'); box.id = 'seller-profile-dialog'; box.className = 'sheet v4-quote-sheet'; box.setAttribute('aria-labelledby', 'seller-sheet-title');
    box.innerHTML = `<div class="sheet-head"><h3 id="seller-sheet-title">${bi('卖方资料', 'Seller details')}</h3><button class="btn btn-icon" type="button" data-seller-close aria-label="关闭 Close"${tip('关闭，不保存', 'Close without saving')}><i class="ti ti-x" aria-hidden="true"></i></button></div><div class="sheet-body" data-seller-host></div>`;
    document.body.append(box);
    box.addEventListener('click', event => { if (event.target === box || event.target.closest('[data-seller-close]')) box.close(); });
    box.addEventListener('close', () => box._opener?.focus?.({ preventScroll: true }));
    box._load = wire(box.querySelector('[data-seller-host]'), { prefix: 'seller-sheet', card: false, onSaved: () => box.close() });
  }
  box._opener = opener || document.activeElement;
  if (!box.open) box.showModal();
  void box._load();
  return box;
}

if (typeof document !== 'undefined') {
  const settingsRoot = document.getElementById('seller-profile-root');
  const loadSettings = settingsRoot ? wire(settingsRoot, { prefix: 'seller', card: true }) : null;
  document.addEventListener('crm:viewchange', event => { if (event.detail?.view === 'settings') void loadSettings?.(); });
  sessionReady.then(() => { if (!document.getElementById('view-settings')?.hidden) void loadSettings?.(); });
}
