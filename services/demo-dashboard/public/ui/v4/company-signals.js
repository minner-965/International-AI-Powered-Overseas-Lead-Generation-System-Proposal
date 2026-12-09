// 客户信号 / Buyer signals card in Company Detail (migration 085): website activity and US import records,
// with the bonus points they add. Signals only add points; nothing here lowers a company's score.
// API: GET /api/signals/companies/:id, POST .../website, POST .../imports
import { bi, esc, stateBlock } from './crm.js';
import { tip } from './tooltips.js';
import { managementRequest } from '../../phase7-ui.js';
import { toast } from './toast.js';

export const ACTIVITY = Object.freeze({
  ACTIVE: ['活跃', 'Active', 'ok'], RECENT: ['一年内有更新', 'Updated this year', 'info'], QUIET: ['较少更新', 'Rarely updated', ''],
  DORMANT: ['长期未更新', 'Not updated for years', 'warn'], UNKNOWN: ['看不出更新时间', 'No dates found', ''], UNREACHABLE: ['网站打不开', 'Website down', 'bad']
});
export const IMPORT_STATUS = Object.freeze({
  MATCHED: ['找到进口记录', 'Import records found', 'ok'], NOT_FOUND: ['没有找到进口记录', 'No import records found', ''],
  AMBIGUOUS: ['有多家同名公司，未能确定', 'Several companies match; not sure which', 'warn'], FAILED: ['查询失败', 'Lookup failed', 'bad']
});
export const REASONS = Object.freeze({
  IMPORTS_RECENT: ['近一年有进口', 'Imported in the last year', 8], IMPORTS_BEFORE: ['以前有进口', 'Imported before', 4],
  IMPORTS_CATEGORY: ['进口过你的类目', 'Imported your category', 4], IMPORTS_FROM_CHINA: ['从中国进过货', 'Bought from China', 3],
  WEBSITE_ACTIVE: ['网站近期活跃', 'Website active lately', 5], WEBSITE_RECENT: ['网站一年内有更新', 'Website updated this year', 2],
  HIRING_BUYING_ROLE: ['在招采购相关职位', 'Hiring for buying roles', 2],
  WEBSITE_DORMANT: ['网站多年没更新，可能已停业，自动首封往后排', 'Website not updated for years; may have closed. Later in the first-touch order', 0],
  WEBSITE_UNREACHABLE: ['网站打不开，自动首封往后排', 'Website down; later in the first-touch order', 0]
});
const CAN_NOT = Object.freeze({
  US_ONLY: ['进口记录目前只覆盖美国公司', 'Import records cover US companies only'],
  NOT_CONFIGURED: ['先在"API 密钥"页填写 ImportYeti 密钥', 'Add an ImportYeti key on the API keys page first'],
  OWN_KEY_NEEDED: ['请在"API 密钥"页填写你自己的 ImportYeti 密钥（按次扣你的点数）', 'Add your own ImportYeti key on the API keys page (uses your credits)']
});
const ERRORS = Object.freeze({
  SIGNAL_DAILY_LIMIT: ['今天的检查次数已用完，明天再试', 'Daily limit reached; try tomorrow'],
  SIGNAL_WEBSITE_MISSING: ['这家企业没有官网地址', 'This company has no website'],
  IMPORTYETI_KEY_REJECTED: ['ImportYeti 密钥无效，请到"API 密钥"页检查', 'The ImportYeti key was rejected; check the API keys page'],
  IMPORTYETI_NO_CREDITS: ['ImportYeti 点数已用完', 'No ImportYeti credits left'],
  IMPORTYETI_RATE_LIMITED: ['ImportYeti 请求太频繁，稍后再试', 'ImportYeti asks to slow down; try later']
});
const pill = ([zh, en, tone]) => `<span class="pill ${tone}">${bi(zh, en)}</span>`;
const day = value => value ? String(value).slice(0, 10) : '—';

function websiteBlock(w, can) {
  const button = can ? `<button class="btn btn-sm" type="button" data-signal-run="website"${tip('读取官网首页、网站地图和招聘页，看最近有没有更新、上新品或招采购', 'Read the home page, sitemap and careers page for recent updates, new products and buying roles')}>${w ? bi('重新检查', 'Check again') : bi('检查网站活跃度', 'Check website activity')}</button>` : '';
  if (!w) return `<div class="v4-key-row"><span class="t"><b>${bi('网站活跃度', 'Website activity')}</b><small>${can ? bi('还没检查过', 'Not checked yet') : bi('没有官网地址，无法检查', 'No website to check')}</small></span><span class="f">${button}</span></div>`;
  const facts = [
    w.sitemap_latest || w.last_modified ? bi(`最近更新 ${day(w.sitemap_latest || w.last_modified)}`, `last update ${day(w.sitemap_latest || w.last_modified)}`) : '',
    w.pages_updated_90d !== null && w.pages_updated_90d !== undefined ? bi(`90 天内更新 ${w.pages_updated_90d} 页（产品页 ${w.product_pages_updated_90d ?? 0}）`, `${w.pages_updated_90d} pages updated in 90 days (${w.product_pages_updated_90d ?? 0} product pages)`) : '',
    w.copyright_year ? bi(`版权年份 ${w.copyright_year}`, `copyright ${w.copyright_year}`) : ''
  ].filter(Boolean).join(' · ');
  const hiring = w.hiring ? `<p class="meta">${bi('在招采购相关职位：', 'Hiring for buying roles: ')}<q>${esc(w.hiring_text || '')}</q>${w.hiring_url ? ` <a href="${esc(w.hiring_url)}" target="_blank" rel="noopener noreferrer">${bi('查看招聘页', 'Open careers page')}</a>` : ''}</p>` : '';
  return `<div class="v4-key-row"><span class="t"><b>${bi('网站活跃度', 'Website activity')} ${pill(ACTIVITY[w.activity_level] || ACTIVITY.UNKNOWN)}</b><small>${facts || bi('网页上没有找到日期', 'No dates on the pages')} · ${bi(`检查于 ${day(w.checked_at)}`, `checked ${day(w.checked_at)}`)}</small></span><span class="f">${button}</span></div>${hiring}`;
}

function importBlock(i, can) {
  const button = can?.available ? `<button class="btn btn-sm" type="button" data-signal-run="imports"${tip('用 ImportYeti 查美国海关提单：搜公司免费，找到后读取资料扣 1 点', 'Look up US customs records on ImportYeti: the search is free, reading a matched company uses 1 credit')}>${i ? bi('重新查询', 'Look up again') : bi('查进口记录', 'Look up import records')}</button>` : '';
  const why = !can?.available && CAN_NOT[can?.reason] ? `<small>${bi(...CAN_NOT[can.reason])}</small>` : '';
  if (!i) return `<div class="v4-key-row"><span class="t"><b>${bi('进口记录', 'Import records')}</b><small>${bi('美国海关提单（ImportYeti）', 'US customs bills of lading (ImportYeti)')}</small>${why}</span><span class="f">${button}</span></div>`;
  const facts = i.status === 'MATCHED' ? [
    i.shipments_total !== null ? bi(`共 ${i.shipments_total} 票`, `${i.shipments_total} shipments`) : '',
    i.shipments_12m !== null ? bi(`近一年 ${i.shipments_12m} 票`, `${i.shipments_12m} in 12 months`) : '',
    i.last_shipment_on ? bi(`最近一票 ${day(i.last_shipment_on)}`, `last ${day(i.last_shipment_on)}`) : '',
    i.category_match === true ? bi('进口过你的类目', 'imported your category') : i.category_match === false ? bi('没看到你的类目', 'not your category') : ''
  ].filter(Boolean).join(' · ') : '';
  const unchecked = i.error_code === 'FIELDS_UNRECOGNIZED' ? `<p class="meta">${bi('已找到这家公司，但返回的资料格式和预期不同，请到 ImportYeti 网站核对', 'Company found, but the returned data was not in the expected format; check it on ImportYeti')}</p>` : '';
  const suppliers = (i.top_suppliers || []).slice(0, 5).map(s => `<li><span>${esc(s.name)}${s.country ? ` · ${esc(s.country)}` : ''}</span>${s.shipments !== null && s.shipments !== undefined ? `<span>${bi(`${s.shipments} 票`, `${s.shipments} shipments`)}</span>` : ''}</li>`).join('');
  return `<div class="v4-key-row"><span class="t"><b>${bi('进口记录', 'Import records')} ${pill(IMPORT_STATUS[i.status] || IMPORT_STATUS.FAILED)}</b><small>${i.matched_name ? `${esc(i.matched_name)} · ` : ''}${facts}${facts ? ' · ' : ''}${bi(`查询于 ${day(i.checked_at)}`, `checked ${day(i.checked_at)}`)}</small>${why}</span><span class="f">${button}</span></div>${unchecked}${suppliers ? `<h4 class="v4-subhead">${bi('主要供应商', 'Main suppliers')}</h4><ul class="v4-mini-list">${suppliers}</ul>` : ''}`;
}

/** Card markup (exported for tests). */
export function signalsCardMarkup(data, { busy = '' } = {}) {
  const boost = data.boost || { points: 0, reasons: [], notes: [] };
  const reasons = [...boost.reasons, ...boost.notes].map(code => { const [zh, en, pts] = REASONS[code] || [code, code, 0]; return `<li><span>${bi(zh, en)}</span>${pts ? `<b>+${pts}</b>` : ''}</li>`; }).join('');
  const busyNote = busy ? `<p class="meta" role="status">${busy === 'website' ? bi('正在读取官网，大约需要 10 到 30 秒…', 'Reading the website, about 10–30 seconds…') : bi('正在查询进口记录…', 'Looking up import records…')}</p>` : '';
  return `<section class="card v4-signals" data-signals-card aria-labelledby="signals-title" aria-busy="${busy ? 'true' : 'false'}"><div class="ph"><div><h3 id="signals-title">${bi('客户信号', 'Buyer signals')}</h3><p>${bi('有信号就加分，没有不扣分；只读取公开网页和公开的海关记录', 'Signals only add points; only public pages and public customs records are read')}</p></div><div class="btns"><span class="pill ${boost.points ? 'ok' : ''}"${tip('按下面的信号加的分，满分 20', 'Points from the signals below, out of 20')}>${bi(`加 ${boost.points} 分`, `+${boost.points} points`)}</span></div></div>
    <div class="pb">${busyNote}<div class="v4-key-list">${websiteBlock(data.website, data.can?.website)}${importBlock(data.imports, data.can?.imports)}</div>
    ${reasons ? `<h4 class="v4-subhead">${bi('加分与提示', 'Points and notes')}</h4><ul class="v4-mini-list v4-signal-reasons">${reasons}</ul>` : ''}<p class="meta" data-signal-status></p></div></section>`;
}

export async function mountCompanySignals(host, companyId) {
  if (!host || !companyId) return;
  host.querySelector('[data-signals-slot]')?.remove();
  const slot = document.createElement('div');
  slot.setAttribute('data-signals-slot', '');
  slot.innerHTML = `<section class="card">${stateBlock('loading', '正在读取客户信号', 'Loading buyer signals')}</section>`;
  host.append(slot);
  let data;
  try { data = await managementRequest(`/api/signals/companies/${encodeURIComponent(companyId)}`); }
  catch { slot.innerHTML = ''; return; }
  const render = busy => { slot.innerHTML = signalsCardMarkup(data, { busy }); };
  render('');
  slot.addEventListener('click', async event => {
    const button = event.target.closest('[data-signal-run]');
    if (!button || slot.querySelector('[aria-busy="true"]')) return;
    const kind = button.dataset.signalRun;
    render(kind);
    slot.querySelectorAll('button').forEach(item => { item.disabled = true; });
    try {
      data = await managementRequest(`/api/signals/companies/${encodeURIComponent(companyId)}/${kind}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ force: true }) });
      render('');
      toast(...(kind === 'website' ? ['网站活跃度已更新', 'Website activity updated'] : ['进口记录已更新', 'Import records updated']));
    } catch (error) {
      render('');
      const status = slot.querySelector('[data-signal-status]');
      if (status) status.innerHTML = bi(...(ERRORS[error?.code] || ['未能完成，请稍后重试', 'Could not finish; please retry']));
    }
  });
}
