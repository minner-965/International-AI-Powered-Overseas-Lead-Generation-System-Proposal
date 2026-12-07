// 报价单与形式发票 / Quotes and PIs card in Company Detail (migration 083): list, editor sheet with a line
// table and live totals, issue (freezes the document), customer accepted / declined, void, new revision,
// quotation → proforma invoice, print / PDF and Excel. API under /api/crm (quotes, companies/:id/quotes).
import { bi, esc, stateBlock } from './crm.js';
import { tip } from './tooltips.js';
import { managementRequest } from '../../phase7-ui.js';
import { toast } from './toast.js';
import { INCOTERMS, QUOTE_CURRENCIES, openSellerProfileSheet } from './seller-profile.js';

export const QUOTE_STATUS = Object.freeze({ DRAFT: ['草稿', 'Draft', ''], ISSUED: ['已出具', 'Issued', 'info'], ACCEPTED: ['已接受', 'Accepted', 'ok'], DECLINED: ['已拒绝', 'Declined', 'bad'], VOID: ['已作废', 'Void', 'warn'] });
export const DOC_TYPE = Object.freeze({ QUOTE: ['报价单', 'Quotation'], PI: ['形式发票', 'Proforma invoice'] });
const EVENTS = Object.freeze({ CREATED: ['创建', 'Created'], UPDATED: ['修改草稿', 'Draft edited'], ISSUED: ['出具', 'Issued'], ACCEPTED: ['客户已接受', 'Accepted'],
  DECLINED: ['客户拒绝', 'Declined'], VOIDED: ['作废', 'Voided'], REVISED: ['生成新版本', 'Revised'], CONVERTED_TO_PI: ['转为形式发票', 'Made into a PI'], EXPORTED: ['打印或导出', 'Printed or exported'] });
const MAX_LINES = 200;

export const statusPill = status => { const [zh, en, tone] = QUOTE_STATUS[status] || QUOTE_STATUS.DRAFT; return `<span class="pill ${tone}">${bi(zh, en)}</span>`; };
const typeName = type => DOC_TYPE[type] || DOC_TYPE.QUOTE;
/** "USD 1,234.56" */
export const amountText = (amount, currency) => amount === null || amount === undefined || amount === '' ? '—'
  : `${currency || ''} ${Number(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.trim();
const dayText = value => value ? String(value).slice(0, 10) : '';
const localToday = (days = 0) => { const date = new Date(Date.now() + days * 86_400_000); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; };

// ---------- totals (same half-up cent rule as the server) ----------
const num = value => { const text = String(value ?? '').trim(); if (text === '') return null; const n = Number(text); return Number.isFinite(n) ? n : NaN; };
function lineCents(quantity, price) {
  const q = num(quantity); const p = num(price);
  if (q === null || p === null || !(q > 0) || !(p >= 0)) return null;
  return (BigInt(Math.round(q * 1000)) * BigInt(Math.round(p * 10000)) + 50_000n) / 100_000n;
}
const toCents = value => { const n = num(value); return n === null || !(n >= 0) ? 0n : BigInt(Math.round(n * 100)); };
/** Live totals from the form's raw values; a line without a valid quantity and price counts as empty (null). */
export function quoteTotalsPreview(lines, header = {}) {
  const cents = lines.map(line => lineCents(line.quantity, line.unit_price));
  const subtotal = cents.reduce((sum, value) => sum + (value ?? 0n), 0n);
  let total = subtotal - toCents(header.discount_amount) + toCents(header.extra_charges);
  if (total < 0n) total = 0n;
  const pctValue = num(header.deposit_percent);
  const pct = pctValue === null || Number.isNaN(pctValue) ? null : BigInt(Math.round(Math.min(100, Math.max(0, pctValue)) * 100));
  const deposit = pct === null ? null : (total * pct + 5_000n) / 10_000n;
  const out = value => value === null ? null : Number(value) / 100;
  return { lines: cents.map(out), subtotal: out(subtotal), total: out(total), deposit_amount: out(deposit), balance: deposit === null ? null : out(total - deposit) };
}

const TEXT_HEADER = ['port', 'payment_terms', 'delivery_time', 'extra_charges_label', 'notes'];
const BUYER = ['company_name', 'contact_name', 'email', 'phone', 'country', 'address'];
/** Raw form values → request body, or a problem [zh, en]. Empty line rows are dropped. Exported for tests. */
export function quoteBody(values) {
  const currency = String(values.currency || '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return { problem: ['币种请填三个字母，例如 USD', 'Use a 3-letter currency such as USD'] };
  const body = { currency, incoterm: String(values.incoterm || '').trim().toUpperCase() || null, valid_until: String(values.valid_until || '').trim() || null };
  for (const key of TEXT_HEADER) body[key] = String(values[key] ?? '').trim() || null;
  const money = (key, zh, en) => { const n = num(values[key]); if (n === null) return 0; if (!(n >= 0)) throw [zh, en]; return Math.round(n * 100) / 100; };
  try {
    body.discount_amount = money('discount_amount', '折扣请填 0 或正数', 'Discount must be 0 or more');
    body.extra_charges = money('extra_charges', '其他费用请填 0 或正数', 'Extra charges must be 0 or more');
  } catch (problem) { return { problem }; }
  const pct = num(values.deposit_percent);
  if (pct !== null && !(pct >= 0 && pct <= 100)) return { problem: ['定金比例请填 0 到 100', 'Deposit: 0 to 100%'] };
  body.deposit_percent = pct;
  body.buyer = Object.fromEntries(BUYER.map(key => [key, String(values.buyer?.[key] ?? '').trim()]).filter(([, value]) => value));
  const lines = [];
  for (const [index, raw] of (values.lines || []).entries()) {
    const row = Object.fromEntries(['product_name', 'model', 'description', 'unit', 'quantity', 'unit_price'].map(key => [key, String(raw[key] ?? '').trim()]));
    if (Object.values(row).every(value => value === '')) continue;
    const n = index + 1;
    if (!row.product_name) return { problem: [`第 ${n} 行请填写产品名称`, `Line ${n}: enter the product`] };
    const quantity = num(row.quantity); const price = num(row.unit_price);
    if (!(quantity > 0)) return { problem: [`第 ${n} 行数量要大于 0`, `Line ${n}: quantity must be more than 0`] };
    if (price === null || !(price >= 0)) return { problem: [`第 ${n} 行单价请填 0 或正数`, `Line ${n}: unit price must be 0 or more`] };
    lines.push({ product_name: row.product_name, model: row.model || null, description: row.description || null, unit: row.unit || null, quantity, unit_price: price });
  }
  if (lines.length > MAX_LINES) return { problem: [`最多 ${MAX_LINES} 行`, `At most ${MAX_LINES} lines`] };
  body.lines = lines;
  return { body };
}

// ---------- card ----------
const sellerHint = () => `<div class="v4-quote-hint" role="note"><span>${bi('出具报价单前，请先填写卖方资料（公司、地址、收款银行）', 'Before issuing, fill in your seller details (company, address, bank)')}</span><button class="btn btn-sm" type="button" data-seller-open${tip('填写打印在报价单和形式发票上的公司与银行资料', 'Enter the company and bank details printed on quotes and PIs')}>${bi('填写卖方资料', 'Seller details')}</button></div>`;

/** Card markup (exported for tests). */
export function quoteCardMarkup(data) {
  const items = data.items || [];
  const rows = items.map(item => {
    const [zh, en] = typeName(item.doc_type);
    return `<li><button class="v4-quote-row" type="button" data-quote-open="${esc(item.id)}"${tip('打开这份单据：查看、编辑、打印或更改状态', 'Open this document to view, edit, print or change its status')}>
      <span class="t"><b>${esc(item.label || item.doc_no)}</b><small>${bi(zh, en)} · ${esc(dayText(item.issued_at || item.created_at))}</small></span>
      <span class="f">${statusPill(item.status)}<span class="v4-quote-amt">${esc(amountText(item.total, item.currency))}</span></span></button></li>`;
  }).join('');
  return `<section class="card v4-quotes-card" aria-labelledby="quotes-title" data-quotes-card><div class="ph"><div><h3 id="quotes-title">${bi('报价单与形式发票', 'Quotes and PIs')}</h3><p>${bi('出具后内容固定，修改会生成新版本', 'Issued documents are fixed; changes make a new revision')}</p></div>
      <div class="btns"><button class="btn btn-primary" type="button" data-quote-new="QUOTE"${tip('给这家客户新建一份报价单草稿', 'Start a new quotation for this customer')}><i class="ti ti-file-plus" aria-hidden="true"></i>${bi('新建报价单', 'New quotation')}</button>
      <button class="btn" type="button" data-quote-new="PI"${tip('直接新建一份形式发票（PI）草稿', 'Start a new proforma invoice directly')}><i class="ti ti-file-invoice" aria-hidden="true"></i>${bi('新建形式发票', 'New PI')}</button></div></div>
    <div class="pb">${data.seller_profile_ready ? '' : sellerHint()}${rows ? `<ul class="v4-quote-list">${rows}</ul>` : stateBlock('empty', '还没有报价单', 'No quotes yet')}</div></section>`;
}

// ---------- editor ----------
let lineSeq = 0;
// Literal class names (the CSS audit looks for each one in the page code).
const LINE_FIELD_CLASS = Object.freeze({ product_name: 'v4-ql-product_name', model: 'v4-ql-model', unit: 'v4-ql-unit', quantity: 'v4-ql-quantity', unit_price: 'v4-ql-unit_price', description: 'v4-ql-description' });
const lineField = (key, id, zh, en, value, attrs = '') => `<div class="${LINE_FIELD_CLASS[key]}"><label for="${id}">${bi(zh, en)}</label>${key === 'description'
  ? `<textarea id="${id}" name="${key}" rows="1" maxlength="1000">${esc(value ?? '')}</textarea>`
  : `<input id="${id}" name="${key}" value="${esc(value ?? '')}"${attrs}>`}</div>`;
export function lineRowMarkup(line = {}, currency = '') {
  const n = ++lineSeq; const id = key => `ql-${n}-${key}`;
  return `<li class="v4-quote-line" data-quote-line>
    <span class="v4-ql-no" aria-hidden="true"></span>
    ${lineField('product_name', id('p'), '产品', 'Product', line.product_name, ' maxlength="200" required')}
    ${lineField('model', id('m'), '型号', 'Model', line.model, ' maxlength="100"')}
    ${lineField('unit', id('u'), '单位', 'Unit', line.unit, ' maxlength="20" placeholder="pcs"')}
    ${lineField('quantity', id('q'), '数量', 'Qty', line.quantity, ' type="number" inputmode="decimal" min="0" step="any"')}
    ${lineField('unit_price', id('r'), '单价', 'Unit price', line.unit_price, ' type="number" inputmode="decimal" min="0" step="any"')}
    <div class="v4-ql-amount"><span class="lbl">${bi('金额', 'Amount')}</span><output data-line-amount>${esc(line.amount !== undefined && line.amount !== null ? amountText(line.amount, currency) : '—')}</output></div>
    <button class="btn btn-icon v4-ql-remove" type="button" data-line-remove data-tip-q="off" aria-label="删除这一行 Remove line"${tip('删除这一行产品', 'Remove this line')}><i class="ti ti-trash" aria-hidden="true"></i></button>
    ${lineField('description', id('d'), '描述', 'Description', line.description)}
  </li>`;
}

const field = (id, name, zh, en, value, { type = 'text', max = 200, wide = false, area = false, attrs = '', hint = null } = {}) => `<div class="field${wide ? ' wide' : ''}"><label for="${id}">${bi(zh, en)}</label>${area
  ? `<textarea id="${id}" name="${name}" rows="2" maxlength="${max}"${hint ? tip(...hint) : ''}>${esc(value ?? '')}</textarea>`
  : `<input id="${id}" name="${name}" type="${type}" maxlength="${max}" value="${esc(value ?? '')}"${attrs}${hint ? tip(...hint) : ''}>`}</div>`;

function totalsMarkup(quote, totals) {
  const pi = quote.doc_type === 'PI';
  const row = (key, zh, en, value, cls = '') => `<div class="${cls}"><dt>${bi(zh, en)}</dt><dd data-total="${key}">${esc(amountText(value, quote.currency))}</dd></div>`;
  return `<dl class="v4-quote-totals">${row('subtotal', '小计', 'Subtotal', totals.subtotal)}${row('discount', '折扣', 'Discount', quote.discount_amount || 0)}${row('extra', '其他费用', 'Extra charges', quote.extra_charges || 0)}${row('total', '合计', 'Total', totals.total, 'is-total')}${pi ? `${row('deposit', `定金 ${quote.deposit_percent ?? 0}%`, `Deposit ${quote.deposit_percent ?? 0}%`, totals.deposit_amount ?? 0)}${row('balance', '尾款', 'Balance', totals.balance ?? totals.total)}` : ''}</dl>`;
}

function editFormMarkup(quote) {
  const b = quote.buyer || {};
  const pi = quote.doc_type === 'PI';
  const currencies = [...new Set([quote.currency || 'USD', ...QUOTE_CURRENCIES])];
  const lines = (quote.lines && quote.lines.length ? quote.lines : [{}]).map(line => lineRowMarkup(line, quote.currency)).join('');
  const totals = quoteTotalsPreview(quote.lines || [], quote);
  return `<h4 class="v4-quote-sub">${bi('客户', 'Buyer')}</h4>
    <div class="form-grid">
      ${field('qe-buyer-company', 'buyer.company_name', '客户公司', 'Company', b.company_name, { hint: ['留空时用这家企业的名称', 'Empty uses this company’s name'] })}
      ${field('qe-buyer-contact', 'buyer.contact_name', '联系人', 'Contact', b.contact_name)}
      ${field('qe-buyer-email', 'buyer.email', '邮箱', 'Email', b.email, { type: 'email', max: 320 })}
      ${field('qe-buyer-phone', 'buyer.phone', '电话', 'Phone', b.phone, { type: 'tel', max: 60 })}
      ${field('qe-buyer-country', 'buyer.country', '国家', 'Country', b.country, { max: 100 })}
      ${field('qe-buyer-address', 'buyer.address', '地址', 'Address', b.address, { max: 500 })}
    </div>
    <h4 class="v4-quote-sub">${bi('条款', 'Terms')}</h4>
    <div class="form-grid v4-quote-terms">
      <div class="field"><label for="qe-currency">${bi('币种', 'Currency')}</label><select id="qe-currency" name="currency">${currencies.map(code => `<option value="${esc(code)}"${code === quote.currency ? ' selected' : ''}>${esc(code)}</option>`).join('')}</select></div>
      <div class="field"><label for="qe-incoterm">${bi('贸易术语', 'Incoterm')}</label><select id="qe-incoterm" name="incoterm"><option value="">—</option>${INCOTERMS.map(code => `<option value="${code}"${code === quote.incoterm ? ' selected' : ''}>${code}</option>`).join('')}</select></div>
      ${field('qe-port', 'port', '港口', 'Port', quote.port, { max: 100 })}
      ${field('qe-valid', 'valid_until', '有效期至', 'Valid until', quote.valid_until, { type: 'date' })}
      ${field('qe-delivery', 'delivery_time', '交货期', 'Delivery time', quote.delivery_time, { hint: ['例如“收到定金后 30 天”', 'For example “30 days after deposit”'] })}
      ${pi ? field('qe-deposit', 'deposit_percent', '定金 %', 'Deposit %', quote.deposit_percent, { type: 'number', attrs: ' min="0" max="100" step="0.01" inputmode="decimal"' }) : ''}
      ${field('qe-payment', 'payment_terms', '付款方式', 'Payment terms', quote.payment_terms, { wide: true, area: true, max: 500 })}
    </div>
    <h4 class="v4-quote-sub">${bi('产品明细', 'Products')}</h4>
    <ol class="v4-quote-lines" data-quote-lines>${lines}</ol>
    <button class="btn btn-sm" type="button" data-line-add${tip('再加一行产品', 'Add another product line')}><i class="ti ti-plus" aria-hidden="true"></i>${bi('添加一行', 'Add line')}</button>
    <div class="v4-quote-sum">
      <div class="form-grid">
        ${field('qe-discount', 'discount_amount', '折扣金额', 'Discount', quote.discount_amount || '', { type: 'number', attrs: ' min="0" step="0.01" inputmode="decimal"' })}
        ${field('qe-extra', 'extra_charges', '其他费用', 'Extra charges', quote.extra_charges || '', { type: 'number', attrs: ' min="0" step="0.01" inputmode="decimal"', hint: ['例如运费、包装费，加在合计里', 'For example freight or packing; added to the total'] })}
        ${field('qe-extra-label', 'extra_charges_label', '费用名称', 'Charge name', quote.extra_charges_label, { max: 100, attrs: ' placeholder="Freight"', wide: true })}
      </div>
      ${totalsMarkup(quote, totals)}
    </div>
    ${field('qe-notes', 'notes', '备注', 'Notes', quote.notes, { wide: true, area: true, max: 2000, hint: ['打印在单据上，客户可以看到', 'Printed on the document; the buyer sees it'] })}`;
}

function readOnlyMarkup(quote) {
  const b = quote.buyer || {};
  const fact = (zh, en, value) => value ? `<div><dt>${bi(zh, en)}</dt><dd>${esc(value)}</dd></div>` : '';
  const rows = (quote.lines || []).map((line, index) => `<tr><td class="no">${index + 1}</td><td class="p"><b>${esc(line.product_name)}</b>${line.model ? `<small>${esc(line.model)}</small>` : ''}${line.description ? `<small>${esc(line.description)}</small>` : ''}</td>
    <td class="n" data-label="数量 Qty">${esc(Number(line.quantity).toLocaleString('en-US', { maximumFractionDigits: 3 }))} ${esc(line.unit || '')}</td><td class="n" data-label="单价 Unit price">${esc(Number(line.unit_price).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 }))}</td><td class="n" data-label="金额 Amount">${esc(amountText(line.amount, ''))}</td></tr>`).join('');
  const reason = quote.status_reason ? `<p class="v4-quote-reason">${bi('原因', 'Reason')}：${esc(quote.status_reason)}</p>` : '';
  return `${reason}<dl class="facts v4-quote-facts">${fact('客户公司', 'Company', b.company_name)}${fact('联系人', 'Contact', b.contact_name)}${fact('邮箱', 'Email', b.email)}
      ${fact('贸易术语', 'Incoterm', [quote.incoterm, quote.port].filter(Boolean).join(' '))}${fact('有效期至', 'Valid until', quote.valid_until)}${fact('交货期', 'Delivery time', quote.delivery_time)}
      ${fact('付款方式', 'Payment terms', quote.payment_terms)}${fact('出具时间', 'Issued', quote.issued_at ? new Date(quote.issued_at).toLocaleString('zh-CN', { hour12: false }) : '')}${fact('出具人', 'Issued by', quote.issued_by)}</dl>
    <div class="v4-quote-table-wrap"><table class="v4-quote-table"><thead><tr><th>${bi('序号', 'No.')}</th><th>${bi('产品', 'Product')}</th><th>${bi('数量', 'Qty')}</th><th>${bi('单价', 'Unit price')}</th><th>${bi('金额', 'Amount')}</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="v4-quote-sum">${quote.notes ? `<p class="meta">${esc(quote.notes)}</p>` : '<span></span>'}${totalsMarkup(quote, { subtotal: quote.subtotal, total: quote.total, deposit_amount: quote.deposit_amount, balance: quote.balance })}</div>`;
}

const actionButton = (action, zh, en, tipZh, tipEn, { cls = 'btn', icon = null, type = 'button', disabled = false } = {}) => `<button class="${cls}" type="${type}" data-quote-action="${action}"${disabled ? ' disabled' : ''}${tip(tipZh, tipEn)}>${icon ? `<i class="ti ti-${icon}" aria-hidden="true"></i>` : ''}${bi(zh, en)}</button>`;
function actionsMarkup(quote) {
  const out = [];
  const isQuote = quote.doc_type === 'QUOTE';
  const print = actionButton('print', '打印 / PDF', 'Print / PDF', quote.status === 'DRAFT' ? '在新标签页打开已保存的草稿（带“DRAFT”水印），可打印或另存为 PDF' : '在新标签页打开单据，可打印或另存为 PDF', quote.status === 'DRAFT' ? 'Open the saved draft (with a DRAFT mark) in a new tab to print or save as PDF' : 'Open the document in a new tab to print or save as PDF', { icon: 'printer', disabled: !quote.id });
  const xlsx = actionButton('xlsx', '下载 Excel', 'Download Excel', '下载同样内容的 Excel 表格', 'Download the same content as an Excel sheet', { icon: 'file-spreadsheet' });
  if (quote.status === 'DRAFT') {
    if (quote.id) out.push(actionButton('void', '作废', 'Void', '不再使用这份草稿；需要填写原因，记录会保留', 'Discard this draft; a reason is needed and the record is kept', { cls: 'btn btn-danger' }), print,
      actionButton('issue', '出具', 'Issue', '出具后内容固定，不能再修改；如需修改会生成新版本', 'Issuing fixes the content; later changes make a new revision', { icon: 'file-check' }));
    out.push(actionButton('save', '保存草稿', 'Save draft', '保存草稿，可以继续修改', 'Save the draft; you can keep editing', { cls: 'btn btn-primary', type: 'submit' }));
  } else {
    out.push(print, xlsx);
    if (quote.status === 'ISSUED') out.push(
      actionButton('void', '作废', 'Void', '这份单据不再有效；需要填写原因', 'This document is no longer valid; a reason is needed', { cls: 'btn btn-danger' }),
      actionButton('decline', '客户拒绝', 'Declined', '客户没有接受；需要填写原因', 'The buyer did not accept; a reason is needed', { cls: 'btn btn-danger' }),
      actionButton('accept', '客户已接受', 'Accepted', '记录客户已接受这份单据', 'Record that the buyer accepted this document', { icon: 'circle-check' }));
    if (['ISSUED', 'DECLINED'].includes(quote.status)) out.push(actionButton('revise', '修改（生成新版本）', 'Revise (new revision)', '复制成新的草稿版本（同一编号 Rev.+1）；已出具的旧版本会作废', 'Copy into a new draft revision (same number, Rev.+1); the issued one is voided', { icon: 'copy' }));
    if (isQuote && ['ISSUED', 'ACCEPTED'].includes(quote.status)) out.push(actionButton('pi', '转为形式发票', 'Make PI', '用这份报价单的产品和条款生成形式发票草稿（新的 PI 编号）', 'Create a proforma invoice draft from this quotation (new PI number)', { cls: 'btn btn-primary', icon: 'file-invoice' }));
  }
  return out.join('');
}

function historyMarkup(quote) {
  const events = quote.events || [];
  if (!events.length) return '';
  return `<details class="v4-quote-history"><summary>${bi(`操作记录（${events.length}）`, `History (${events.length})`)}</summary><ul class="v4-mini-list">${events.map(event => `<li><span>${bi(...(EVENTS[event.event] || [event.event, event.event]))}${event.detail?.reason ? ` · ${esc(event.detail.reason)}` : ''}</span><span class="meta">${esc(event.actor)} · ${esc(new Date(event.created_at).toLocaleString('zh-CN', { hour12: false }))}</span></li>`).join('')}</ul></details>`;
}

/** Editor sheet markup (exported for tests). `quote.id` is empty for a new, unsaved document. */
export function quoteEditorMarkup(quote) {
  const [zh, en] = typeName(quote.doc_type);
  const title = quote.id ? `${zh} ${quote.label || quote.doc_no}` : `新建${zh}`;
  const titleEn = quote.id ? `${en} ${quote.label || quote.doc_no}` : `New ${en.toLowerCase()}`;
  const editable = quote.status === 'DRAFT';
  const from = quote.source_quote_id ? `<p class="meta">${bi('由报价单转来', 'Made from a quotation')}</p>` : quote.previous_id ? `<p class="meta">${bi('上一版本的修改稿', 'Revision of an earlier version')}</p>` : '';
  return `<form class="v4-quote-form" data-quote-form novalidate>
    <div class="sheet-head"><h3 id="quote-editor-title">${bi(title, titleEn)}</h3><span class="v4-quote-head-pill">${statusPill(quote.status)}</span><button class="btn btn-icon" type="button" data-quote-close aria-label="关闭 Close"${tip(editable ? '关闭；未保存的修改不会保留' : '关闭', editable ? 'Close; unsaved changes are not kept' : 'Close')}><i class="ti ti-x" aria-hidden="true"></i></button></div>
    <div class="sheet-body">${quote.seller_profile_ready === false ? sellerHint() : ''}${from}${quote.id ? '' : `<p class="meta">${bi('保存后自动分配编号', 'A number is given when you save')}</p>`}
      ${editable ? editFormMarkup(quote) : readOnlyMarkup(quote)}${historyMarkup(quote)}</div>
    <div class="sheet-foot v4-quote-foot${editable ? '' : ' is-readonly'}"><div class="v4-quote-pending" data-quote-pending></div><p class="v4-form-status" role="status" aria-live="polite" data-quote-status></p><div class="btns v4-quote-actions">${actionsMarkup(quote)}</div></div>
  </form>`;
}

const PENDING = Object.freeze({
  issue: { text: ['出具后内容固定，不能再修改；如需修改请生成新版本。当前填写的内容会先保存。', 'Issuing fixes the content; to change it later, make a new revision. Your current entries are saved first.'], button: ['确认出具', 'Issue now'], reason: false },
  decline: { text: ['请填写客户拒绝的原因', 'Why did the buyer decline?'], button: ['确认客户拒绝', 'Confirm declined'], reason: true },
  void: { text: ['请填写作废原因，记录会保留', 'Why is it void? The record is kept'], button: ['确认作废', 'Confirm void'], reason: true }
});
export function pendingMarkup(kind) {
  const item = PENDING[kind];
  if (!item) return '';
  return `<div class="v4-quote-confirm" role="group" aria-label="${esc(item.button[0])} ${esc(item.button[1])}"><p>${bi(...item.text)}</p>${item.reason ? `<label class="sr-only" for="quote-reason">原因 Reason</label><textarea id="quote-reason" name="reason" rows="2" maxlength="500" data-quote-reason></textarea>` : ''}
    <div class="btns"><button class="btn" type="button" data-quote-pending-cancel${tip('取消，不做更改', 'Cancel without changes')}>${bi('取消', 'Cancel')}</button><button class="btn ${kind === 'issue' ? 'btn-primary' : 'btn-danger'}" type="button" data-quote-confirm="${kind}"${tip(...item.text)}>${bi(...item.button)}</button></div></div>`;
}

// ---------- runtime ----------
const ERRORS = Object.freeze({ CRM_SELLER_PROFILE_REQUIRED: ['出具前请先填写卖方资料', 'Fill in your seller details before issuing'], CRM_QUOTE_LINES_REQUIRED: ['请至少填写一行产品', 'Add at least one product line'],
  CRM_QUOTE_NOT_DRAFT: ['单据状态已变化，请关闭后重新打开', 'The document has changed; close and open it again'], CRM_QUOTE_FROZEN: ['单据已出具，不能修改；请生成新版本', 'The document is issued; make a new revision'],
  CRM_QUOTE_STATUS_INVALID: ['单据状态已变化，请关闭后重新打开', 'The document has changed; close and open it again'], CRM_QUOTE_ALREADY_REVISED: ['已经有更新的版本', 'A newer revision already exists'],
  CRM_REASON_REQUIRED: ['请填写原因', 'Give a reason'] });
const errorText = error => ERRORS[error?.code] || (error?.status === 400 ? ['有内容不符合要求，请检查后重试', 'Something is not valid; check and retry'] : error?.status === 404 ? ['单据不存在或无权查看', 'Document not found'] : ['未能完成，请重试', 'Could not complete; please retry']);
const ed = { quote: null, companyId: null, onChange: null, opener: null, busy: false };
const json = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });

function dialog() {
  let box = document.getElementById('quote-editor-dialog');
  if (box) return box;
  box = document.createElement('dialog'); box.id = 'quote-editor-dialog'; box.className = 'sheet v4-quote-sheet'; box.setAttribute('aria-labelledby', 'quote-editor-title');
  document.body.append(box);
  box.addEventListener('click', event => {
    if (event.target === box || event.target.closest('[data-quote-close]')) { box.close(); return; }
    if (event.target.closest('[data-seller-open]')) { openSellerProfileSheet({ opener: event.target.closest('[data-seller-open]') }); return; }
    if (event.target.closest('[data-line-add]')) { addLine(); return; }
    const remove = event.target.closest('[data-line-remove]');
    if (remove) { const list = box.querySelector('[data-quote-lines]'); remove.closest('[data-quote-line]').remove(); if (!list.children.length) addLine(); refreshTotals(); return; }
    if (event.target.closest('[data-quote-pending-cancel]')) { setPending(null); return; }
    const confirm = event.target.closest('[data-quote-confirm]');
    if (confirm) { void confirmPending(confirm.dataset.quoteConfirm); return; }
    const action = event.target.closest('[data-quote-action]');
    if (action && action.type !== 'submit') void runAction(action.dataset.quoteAction, action);
  });
  box.addEventListener('input', event => { if (event.target.closest('[data-quote-form]') && !event.target.matches('[data-quote-reason]')) refreshTotals(); });
  box.addEventListener('submit', event => { event.preventDefault(); void save(); });
  box.addEventListener('close', () => ed.opener?.focus?.({ preventScroll: true }));
  document.addEventListener('crm:sellerchange', () => { if (box.open && ed.quote) { ed.quote.seller_profile_ready = true; box.querySelectorAll('.v4-quote-hint').forEach(node => node.remove()); } });
  return box;
}

function renderEditor() {
  const box = dialog();
  ed.busy = false;
  box.innerHTML = quoteEditorMarkup(ed.quote);
  numberLines();
  refreshTotals();
}
const status = pair => { const node = dialog().querySelector('[data-quote-status]'); if (node) node.innerHTML = pair ? bi(...pair) : ''; };
function setBusy(busy) { ed.busy = busy; dialog().querySelectorAll('.sheet-foot button').forEach(button => { button.disabled = busy || (button.dataset.quoteAction === 'print' && !ed.quote?.id); }); }
function setPending(kind) {
  const host = dialog().querySelector('[data-quote-pending]');
  host.innerHTML = kind ? pendingMarkup(kind) : '';
  dialog().querySelector('.v4-quote-actions').hidden = Boolean(kind);
  status(null);
  (host.querySelector('[data-quote-reason]') || host.querySelector('[data-quote-confirm]'))?.focus();
  if (!kind) dialog().querySelector('.v4-quote-actions button')?.focus();
}
function numberLines() { dialog().querySelectorAll('[data-quote-line] .v4-ql-no').forEach((node, index) => { node.textContent = String(index + 1); }); }
function addLine() {
  const list = dialog().querySelector('[data-quote-lines]');
  if (!list) return;
  if (list.children.length >= MAX_LINES) { status([`最多 ${MAX_LINES} 行`, `At most ${MAX_LINES} lines`]); return; }
  list.insertAdjacentHTML('beforeend', lineRowMarkup({}, ed.quote?.currency));
  numberLines();
  list.lastElementChild.querySelector('input')?.focus();
}

function readForm() {
  const form = dialog().querySelector('[data-quote-form]');
  const value = name => form.elements[name]?.value ?? '';
  return { currency: value('currency'), incoterm: value('incoterm'), port: value('port'), valid_until: value('valid_until'), delivery_time: value('delivery_time'),
    deposit_percent: form.elements.deposit_percent ? value('deposit_percent') : null, payment_terms: value('payment_terms'), discount_amount: value('discount_amount'),
    extra_charges: value('extra_charges'), extra_charges_label: value('extra_charges_label'), notes: value('notes'),
    buyer: Object.fromEntries(BUYER.map(key => [key, value(`buyer.${key}`)])),
    lines: [...form.querySelectorAll('[data-quote-line]')].map(row => Object.fromEntries(['product_name', 'model', 'description', 'unit', 'quantity', 'unit_price'].map(key => [key, row.querySelector(`[name="${key}"]`)?.value ?? '']))) };
}
function refreshTotals() {
  const box = dialog();
  if (!box.querySelector('[data-quote-lines]')) return;
  const values = readForm();
  const totals = quoteTotalsPreview(values.lines, values);
  const currency = String(values.currency || '').toUpperCase();
  box.querySelectorAll('[data-quote-line]').forEach((row, index) => { row.querySelector('[data-line-amount]').textContent = totals.lines[index] === null ? '—' : amountText(totals.lines[index], currency); });
  const set = (key, value) => { const node = box.querySelector(`[data-total="${key}"]`); if (node) node.textContent = amountText(value, currency); };
  set('subtotal', totals.subtotal); set('discount', num(values.discount_amount) || 0); set('extra', num(values.extra_charges) || 0); set('total', totals.total);
  set('deposit', totals.deposit_amount ?? 0); set('balance', totals.balance ?? totals.total);
  const depositLabel = box.querySelector('[data-total="deposit"]')?.previousElementSibling;
  if (depositLabel) { const pct = num(values.deposit_percent) || 0; depositLabel.innerHTML = bi(`定金 ${pct}%`, `Deposit ${pct}%`); }
}

/** Saves the form (create or update). Returns the saved quote or null after showing a problem. */
async function saveForm({ quiet = false } = {}) {
  const { body, problem } = quoteBody(readForm());
  if (problem) { status(problem); return null; }
  setBusy(true);
  try {
    const saved = ed.quote.id
      ? await managementRequest(`/api/crm/quotes/${encodeURIComponent(ed.quote.id)}`, json('PUT', body))
      : await managementRequest(`/api/crm/companies/${encodeURIComponent(ed.companyId)}/quotes`, json('POST', { ...body, doc_type: ed.quote.doc_type }));
    ed.quote = saved;
    if (!quiet) { renderEditor(); toast('草稿已保存', 'Draft saved'); }
    ed.onChange?.();
    return saved;
  } catch (error) { setBusy(false); status(errorText(error)); return null; }
}
async function save() { if (!ed.busy) await saveForm(); }

async function post(path, body, done) {
  setBusy(true);
  try {
    ed.quote = await managementRequest(`/api/crm/quotes/${encodeURIComponent(ed.quote.id)}/${path}`, json('POST', body));
    renderEditor(); toast(...done); ed.onChange?.();
  } catch (error) {
    setBusy(false); status(errorText(error));
    if (error?.code === 'CRM_SELLER_PROFILE_REQUIRED') { const node = dialog().querySelector('[data-quote-status]'); node?.insertAdjacentHTML('beforeend', ` <button class="btn btn-sm" type="button" data-seller-open${tip('填写卖方资料后再出具', 'Enter the seller details, then issue')}>${bi('填写卖方资料', 'Seller details')}</button>`); }
  }
}

async function confirmPending(kind) {
  if (ed.busy) return;
  if (kind === 'issue') {
    setPending(null);
    if (ed.quote.status === 'DRAFT' && !await saveForm({ quiet: true })) return;
    await post('issue', {}, ['已出具，内容已固定', 'Issued; the content is now fixed']);
    return;
  }
  const reason = dialog().querySelector('[data-quote-reason]')?.value.trim() || '';
  if (!reason) { status(['请填写原因', 'Give a reason']); dialog().querySelector('[data-quote-reason]')?.focus(); return; }
  await post('status', { status: kind === 'void' ? 'VOID' : 'DECLINED', reason }, kind === 'void' ? ['已作废', 'Voided'] : ['已记录客户拒绝', 'Recorded as declined']);
}

/** Download the Excel file with the session cookie. */
async function downloadXlsx() {
  const response = await fetch(`/api/crm/quotes/${encodeURIComponent(ed.quote.id)}/xlsx`, { cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw Object.assign(new Error('Export failed'), { status: response.status });
  const name = (response.headers.get('content-disposition') || '').match(/filename="?([^";]+)"?/i)?.[1] || 'document.xlsx';
  const href = URL.createObjectURL(await response.blob());
  const anchor = Object.assign(document.createElement('a'), { href, download: name, hidden: true });
  document.body.append(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60000);
}

async function runAction(action) {
  if (ed.busy) return;
  if (action === 'print') { if (ed.quote.id) window.open(`/api/crm/quotes/${encodeURIComponent(ed.quote.id)}/print`, '_blank', 'noopener'); return; }
  if (action === 'xlsx') { setBusy(true); try { await downloadXlsx(); toast('Excel 已下载', 'Excel downloaded'); } catch { status(['未能下载，请重试', 'Could not download; please retry']); } finally { setBusy(false); } return; }
  if (['issue', 'decline', 'void'].includes(action)) { setPending(action); return; }
  if (action === 'accept') { await post('status', { status: 'ACCEPTED' }, ['已记录客户接受', 'Recorded as accepted']); return; }
  if (action === 'revise') { await post('revise', {}, ['已生成新版本草稿', 'New revision draft created']); return; }
  if (action === 'pi') await post('pi', {}, ['已生成形式发票草稿', 'Proforma invoice draft created']);
}

/** Opens the editor for an existing document (id) or a new one (docType) of a company. */
export async function openQuoteEditor({ id = null, companyId, docType = 'QUOTE', onChange = null, opener = null }) {
  const box = dialog();
  Object.assign(ed, { companyId, onChange, opener: opener || document.activeElement, busy: false });
  box.innerHTML = `<div class="sheet-head"><h3 id="quote-editor-title">${bi(...typeName(docType))}</h3><button class="btn btn-icon" type="button" data-quote-close aria-label="关闭 Close"${tip('关闭', 'Close')}><i class="ti ti-x" aria-hidden="true"></i></button></div><div class="sheet-body">${stateBlock('loading', '正在读取', 'Loading')}</div>`;
  if (!box.open) box.showModal();
  try {
    if (id) ed.quote = await managementRequest(`/api/crm/quotes/${encodeURIComponent(id)}`);
    else {
      const seller = await managementRequest('/api/crm/seller-profile');
      ed.quote = { id: null, doc_type: docType, status: 'DRAFT', editable: true, currency: seller.default_currency || 'USD', incoterm: seller.default_incoterm || null,
        port: seller.default_port || null, payment_terms: seller.default_payment_terms || null, valid_until: localToday(Number(seller.default_validity_days || 30)),
        deposit_percent: docType === 'PI' ? Number(seller.default_deposit_percent ?? 30) : null, discount_amount: 0, extra_charges: 0, buyer: {}, lines: [], seller_profile_ready: Boolean(seller.exists) };
    }
  } catch (error) { box.querySelector('.sheet-body').innerHTML = `<p role="alert">${bi(...errorText(error))}</p>`; return; }
  renderEditor();
  box.querySelector('.sheet-body input, .sheet-body button, .sheet-foot button')?.focus();
}

/** Appends the quotes card to `host` (Company Detail), after the deal card. */
export async function mountQuotesCard(host, companyId) {
  if (!host || !companyId) return;
  host.querySelector('[data-quotes-slot]')?.remove();
  const slot = document.createElement('div');
  slot.dataset.quotesSlot = '';
  slot.innerHTML = `<section class="card v4-quotes-card">${stateBlock('loading', '正在读取报价单', 'Loading quotes')}</section>`;
  host.append(slot);
  const load = async () => {
    if (!slot.isConnected) return;
    try { slot.innerHTML = quoteCardMarkup(await managementRequest(`/api/crm/companies/${encodeURIComponent(companyId)}/quotes`)); }
    catch { slot.innerHTML = `<section class="card v4-quotes-card">${stateBlock('error', '报价单暂未读取', 'Quotes unavailable', { retry: true })}</section>`; }
  };
  slot.addEventListener('click', event => {
    if (event.target.closest('[data-state-retry]')) { void load(); return; }
    const seller = event.target.closest('[data-seller-open]');
    if (seller) { openSellerProfileSheet({ opener: seller }); return; }
    const create = event.target.closest('[data-quote-new]');
    if (create) { void openQuoteEditor({ companyId, docType: create.dataset.quoteNew, onChange: load, opener: create }); return; }
    const open = event.target.closest('[data-quote-open]');
    if (open) void openQuoteEditor({ id: open.dataset.quoteOpen, companyId, onChange: load, opener: open });
  });
  const onSeller = () => { if (slot.isConnected) void load(); else document.removeEventListener('crm:sellerchange', onSeller); };
  document.addEventListener('crm:sellerchange', onSeller);
  await load();
}

/** Sheet with the quotes card of one company (used from the manual companies list). */
export function openQuotesSheet({ companyId, companyName = '', opener = null }) {
  let box = document.getElementById('quotes-list-dialog');
  if (!box) {
    box = document.createElement('dialog'); box.id = 'quotes-list-dialog'; box.className = 'sheet v4-quote-sheet'; box.setAttribute('aria-labelledby', 'quotes-list-title');
    document.body.append(box);
    box.addEventListener('click', event => { if (event.target === box || event.target.closest('[data-quotes-list-close]')) box.close(); });
    box.addEventListener('close', () => box._opener?.focus?.({ preventScroll: true }));
  }
  box._opener = opener || document.activeElement;
  box.innerHTML = `<div class="sheet-head"><h3 id="quotes-list-title">${bi(`报价单 · ${companyName}`, `Quotes · ${companyName}`)}</h3><button class="btn btn-icon" type="button" data-quotes-list-close aria-label="关闭 Close"${tip('关闭', 'Close')}><i class="ti ti-x" aria-hidden="true"></i></button></div><div class="sheet-body v4-quotes-sheet-body"></div>`;
  if (!box.open) box.showModal();
  void mountQuotesCard(box.querySelector('.sheet-body'), companyId);
  return box;
}
