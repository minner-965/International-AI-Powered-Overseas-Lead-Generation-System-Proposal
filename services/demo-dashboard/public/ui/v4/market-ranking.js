// 市场排序 / Market ranking (migration 085): which of the owner's markets import the most of a category from
// China, from UN Comtrade yearly customs statistics (country level; no company names).
// API: GET /api/signals/categories, POST /api/signals/market-ranking
import { bi, esc, stateBlock } from './crm.js';
import { tip } from './tooltips.js';
import { sessionReady } from './session.js';
import { managementRequest } from '../../phase7-ui.js';

const ERRORS = Object.freeze({
  SIGNAL_HS_INVALID: ['HS 编码要写 4 位或 6 位数字', 'HS codes have 4 or 6 digits'],
  SIGNAL_HS_TOO_MANY: ['最多填 12 个 HS 编码', 'Use at most 12 HS codes'],
  SIGNAL_HS_REQUIRED: ['请选择类目或填写 HS 编码', 'Choose a category or enter HS codes'],
  SIGNAL_MARKETS_REQUIRED: ['请先在业务范围里选择市场', 'Choose markets in your business scope first'],
  COMTRADE_RATE_LIMITED: ['UN Comtrade 请求太频繁，请稍后再试', 'UN Comtrade asks to slow down; try later']
});
const country = code => { try { return new Intl.DisplayNames(['zh-CN'], { type: 'region' }).of(code) || code; } catch { return code; } };
const countryEn = code => { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) || code; } catch { return code; } };
/** "US$ 12.3M" style amounts. */
export function usd(value) {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  if (n >= 1e9) return `US$ ${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `US$ ${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `US$ ${(n / 1e3).toFixed(0)}K`;
  return `US$ ${Math.round(n)}`;
}

/** Result table (exported for tests). */
export function rankingMarkup(result) {
  const max = Math.max(1, ...result.ranking.map(row => row.from_china_usd || 0));
  const rows = result.ranking.map(row => `<li class="v4-rank-row"><span class="n">${row.rank ?? '—'}</span><span class="t"><b>${bi(country(row.market), countryEn(row.market))}</b><small>${row.year ? bi(`${row.year} 年`, `${row.year}`) : bi('没有上报数据', 'No data reported')}</small></span>
      <span class="v4-bar" aria-hidden="true"><span style="width:${Math.round((row.from_china_usd || 0) / max * 100)}%"></span></span>
      <span class="v"><b>${esc(usd(row.from_china_usd))}</b><small>${row.china_share !== null ? bi(`占进口 ${row.china_share}%`, `${row.china_share}% of imports`) : ''}${row.growth !== null ? ` · ${bi(`同比 ${row.growth > 0 ? '+' : ''}${row.growth}%`, `${row.growth > 0 ? '+' : ''}${row.growth}% y/y`)}` : ''}</small></span></li>`).join('');
  const failed = result.errors?.length ? `<p class="meta">${bi(`有 ${result.errors.length} 项数据这次没读到，稍后再查一次`, `${result.errors.length} figures could not be read this time; try again later`)}</p>` : '';
  const codes = result.hs_codes.length > 4 ? `${result.hs_codes.slice(0, 4).join(', ')} …` : result.hs_codes.join(', ');
  const count = result.hs_codes.length;
  return `<p class="meta"${tip(`全部 HS 编码：${result.hs_codes.join('、')}`, `All HS codes: ${result.hs_codes.join(', ')}`)}>${bi(`${count} 个 HS 编码（${codes}）· 从中国进口金额（美元），按最新有数据的年份`, `${count} HS codes (${codes}) · imports from China (US$), latest year with data`)}</p>
    <ul class="v4-rank-list">${rows}</ul>${failed}<p class="meta">${bi('来源：联合国 UN Comtrade 各国海关年度统计，只到国家层面；部分国家上报较晚。', 'Source: UN Comtrade yearly customs statistics, country level only; some countries report late.')}</p>`;
}

const state = { categories: [], markets: [], result: null, busy: false, error: null, loaded: false };

function formMarkup() {
  if (!state.picked) state.picked = (state.categories.find(item => item.mine) || state.categories[0])?.code;
  const options = state.categories.map(item => `<option value="${esc(item.code)}"${item.code === state.picked ? ' selected' : ''}>${esc(`${item.name_zh || item.name_en} ${item.name_en}`)}</option>`).join('');
  return `<form data-ranking-form><div class="form-grid">
      <label class="field"><span class="lbl">${bi('类目', 'Category')}</span><select name="category"${tip('按这个类目对应的 HS 编码统计', 'Uses the HS codes of this category')}>${options}</select></label>
      <label class="field"><span class="lbl">${bi('或自己填 HS 编码（可选）', 'Or your own HS codes (optional)')}</span><input name="hs_codes" inputmode="numeric" placeholder="620442, 620443" autocomplete="off"${tip('4 位或 6 位，多个用逗号隔开；填了就不用上面的类目', '4 or 6 digits, separated by commas; overrides the category')}></label></div>
      <p class="meta">${state.markets.length ? bi(`比较 ${state.markets.length} 个市场：${state.markets.map(country).join('、')}`, `Comparing ${state.markets.length} markets: ${state.markets.map(countryEn).join(', ')}`) : bi('还没有选择市场', 'No markets chosen yet')}</p>
      <div class="btns"><button class="btn btn-primary" type="submit"${state.busy || !state.markets.length ? ' disabled' : ''}${tip('从联合国贸易数据库读取各市场从中国进口这个类目的金额并排序；第一次大约需要半分钟', 'Read each market\'s imports of this category from China from UN Comtrade and rank them; the first run takes about half a minute')}>${state.busy ? bi('正在读取…', 'Reading…') : bi('排序市场', 'Rank markets')}</button></div></form>`;
}

function render() {
  const root = document.getElementById('market-ranking-root');
  if (!root) return;
  if (!state.loaded) { root.innerHTML = `<section class="card">${stateBlock('loading', '正在读取类目', 'Loading categories')}</section>`; return; }
  const result = state.busy ? `<div role="status">${stateBlock('loading', '正在读取联合国贸易数据', 'Reading UN Comtrade data')}</div>` : state.error ? `<p class="meta" role="alert">${bi(...(ERRORS[state.error] || ['未能读取，请稍后重试', 'Could not read the data; please retry']))}</p>` : state.result ? rankingMarkup(state.result) : '';
  root.innerHTML = `<section class="card v4-market-ranking" aria-labelledby="market-ranking-title" aria-busy="${state.busy}"><div class="ph"><div><h3 id="market-ranking-title">${bi('市场排序', 'Market ranking')}</h3><p>${bi('看哪个市场从中国进口你的类目最多、增长最快，用来决定先开发哪里', 'See which markets import the most of your category from China and grow fastest')}</p></div></div><div class="pb">${formMarkup()}${result}</div></section>`;
}

async function load() {
  try { const data = await managementRequest('/api/signals/categories'); state.categories = data.categories || []; state.markets = data.markets || []; }
  catch { state.categories = []; }
  state.loaded = true; render();
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('market-ranking-root');
  if (root) {
    root.addEventListener('change', event => { if (event.target.name === 'category') state.picked = event.target.value; });
    root.addEventListener('submit', async event => {
      if (!event.target.matches('[data-ranking-form]')) return;
      event.preventDefault();
      const form = new FormData(event.target);
      state.picked = String(form.get('category') || '');
      const body = { category: state.picked, hs_codes: String(form.get('hs_codes') || '').trim() || null };
      state.busy = true; state.error = null; render();
      try { state.result = await managementRequest('/api/signals/market-ranking', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
      catch (error) { state.error = error?.code || 'FAILED'; }
      state.busy = false; render();
    });
    void sessionReady.then(load, load);
    render();
  }
}
