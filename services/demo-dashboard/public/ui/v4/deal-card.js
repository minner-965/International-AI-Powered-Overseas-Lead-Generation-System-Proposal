// 商机与分级 / Deal and grade card in Company Detail (migration 079): amount, currency, expected
// close date, win probability (empty = the stage default), customer grade A-D, plus the health
// score and key-customer flags. API: GET/PUT /api/crm/companies/:id/deal.
import { bi, esc, stateBlock } from './crm.js';
import { tip } from './tooltips.js';
import { managementRequest } from '../../phase7-ui.js';
import { toast } from './toast.js';
import { FLAG_NAMES } from './sales-reports.js';
import { mountQuotesCard } from './quotes.js';
import { mountCompanySignals } from './company-signals.js';

export const CURRENCIES = Object.freeze(['USD', 'EUR', 'GBP', 'AED', 'SAR', 'MXN', 'BRL', 'AUD', 'CAD', 'SGD', 'CNY']);
const GRADES = Object.freeze({ A: ['重点', 'Key'], B: ['良好', 'Good'], C: ['一般', 'Normal'], D: ['较低', 'Low'] });
const HEALTH = Object.freeze({ GOOD: ['健康', 'Healthy', 'ok'], FAIR: ['一般', 'Fair', 'warn'], POOR: ['需关注', 'Needs attention', 'bad'] });
const ESTIMATE_PARTS = Object.freeze({ stage: ['当前阶段', 'Stage'], history: ['这家客户以往成交率', 'Past win rate with this customer'], follow_ups: ['近 7 天跟进次数', 'Follow-ups in the last 7 days'],
  amount: ['金额与以往成交单相比', 'Amount against past won deals'], dwell: ['在当前阶段停留天数', 'Days in the current stage'] });
const ESTIMATE_ADVICE = Object.freeze({ STALLED_IN_STAGE: ['在当前阶段停了 14 天以上，建议推进或确认客户意向', 'More than 14 days in this stage; move it on or check the customer’s intent'],
  NO_RECENT_FOLLOW_UP: ['近 7 天没有跟进记录，联系一次能提高赢率', 'No follow-up in 7 days; one contact raises the chance'],
  LOW_PAST_WIN_RATE: ['这家客户以往成交率偏低', 'Few past deals with this customer were won'],
  AMOUNT_UNUSUAL: ['金额和以往成交单差别较大，请确认报价', 'The amount is far from past won deals; check the quote'] });
/** "建议赢率" block: the estimate, each weighted part and what pulls it down (exported for tests). */
export function estimateMarkup(deal) {
  const e = deal.estimate;
  if (!e || !e.parts?.length) return '';
  const parts = e.parts.map(part => `<li><span class="k">${bi(...(ESTIMATE_PARTS[part.key] || [part.key, part.key]))}</span><span class="v">${part.points} × ${Math.round(part.weight * 100)}%</span></li>`).join('');
  const advice = (e.advice || []).map(code => `<li>${bi(...(ESTIMATE_ADVICE[code] || [code, code]))}</li>`).join('');
  return `<details class="v4-health-parts" data-win-estimate><summary>${bi(`建议赢率 ${e.score}%，怎么算`, `Suggested ${e.score}%: how it is counted`)}</summary><ul class="review-list">${parts}</ul>${advice ? `<ul class="v4-mini-list">${advice}</ul>` : ''}</details>`;
}
const PARTS = Object.freeze([['profile', '资料完整', 'Profile', 25], ['timely', '跟进及时', 'On time', 35], ['moving', '商机推进', 'Deal moving', 25], ['answered', '客户互动', 'Customer answers', 15]]);

/** Card markup (exported for tests). */
export function dealCardMarkup(deal, { busy = false } = {}) {
  const health = deal.health ? HEALTH[deal.health.level] : null;
  const parts = deal.health ? PARTS.map(([key, zh, en, max]) => `<li><span class="k">${bi(zh, en)}</span><span class="v4-bar" aria-hidden="true"><span style="width:${Math.round(deal.health.parts[key] / max * 100)}%"></span></span><span class="v">${deal.health.parts[key]} / ${max}</span></li>`).join('') : '';
  const flags = (deal.flags || []).map(flag => `<span class="pill${flag === 'HIGH_INTENT' ? ' ok' : ' warn'}">${bi(...FLAG_NAMES[flag])}</span>`).join('');
  const currencies = [...new Set([...(deal.deal_currency ? [deal.deal_currency] : []), ...CURRENCIES])];
  const grade = Object.entries(GRADES).map(([key, [zh, en]]) => `<label class="v4-grade${deal.customer_grade === key ? ' is-on' : ''}"${tip(`客户分级 ${key}：${zh}。分级由您判断，和健康度分开`, `Grade ${key}: ${en}. Your own judgement, separate from health`)}><input type="radio" name="customer_grade" value="${key}"${deal.customer_grade === key ? ' checked' : ''}${busy ? ' disabled' : ''}><b>${key}</b><small>${bi(zh, en)}</small></label>`).join('');
  return `<section class="card v4-deal-card" aria-labelledby="deal-title" data-deal-card data-company-id="${esc(deal.company_id)}"><div class="ph"><div><h3 id="deal-title">${bi('商机与分级', 'Deal and grade')}</h3><p>${flags || bi('暂无提醒', 'No alerts')}</p></div>${health ? `<span class="pill ${health[2]}"${tip('健康度 0-100：资料完整、跟进及时、商机推进、客户互动四项相加', 'Health 0-100: profile, timely follow-up, deal movement and customer answers')}>${bi(`${health[0]} ${deal.health.score}`, `${health[1]} ${deal.health.score}`)}</span>` : ''}</div>
    <form class="pb" data-deal-form novalidate>
      <fieldset class="field"><legend class="lbl">${bi('客户分级', 'Customer grade')}</legend><div class="v4-grades" role="radiogroup">${grade}</div>${!deal.customer_grade && deal.suggested_grade ? `<p class="meta" data-suggested-grade>${bi(`按健康度建议 ${deal.suggested_grade} 级，确认后点选保存`, `Suggested from health: grade ${deal.suggested_grade}; pick it and save to confirm`)}</p>` : ''}</fieldset>
      <div class="form-grid">
        <div class="field"><label for="deal-amount">${bi('预计金额', 'Deal amount')}</label><input id="deal-amount" name="deal_amount" type="number" inputmode="decimal" min="0" step="0.01" value="${deal.deal_amount ?? ''}"${busy ? ' disabled' : ''}${tip('这单预计能成交的金额，用于报表的在谈金额', 'Expected value of this deal; used for the pipeline value in reports')}></div>
        <div class="field"><label for="deal-currency">${bi('币种', 'Currency')}</label><select id="deal-currency" name="deal_currency"${busy ? ' disabled' : ''}><option value="">—</option>${currencies.map(code => `<option value="${code}"${deal.deal_currency === code ? ' selected' : ''}>${code}</option>`).join('')}</select></div>
        <div class="field"><label for="deal-close">${bi('预计成交日', 'Expected close')}</label><input id="deal-close" name="expected_close_date" type="date" value="${esc(deal.expected_close_date || '')}"${busy ? ' disabled' : ''}></div>
        <div class="field"><label for="deal-probability">${bi('赢率 %', 'Win probability %')}</label><input id="deal-probability" name="win_probability" type="number" inputmode="numeric" min="0" max="100" step="1" value="${deal.win_probability ?? ''}" placeholder="${deal.estimated_win_probability ?? deal.default_win_probability}"${busy ? ' disabled' : ''}${tip(`留空时用建议赢率 ${deal.estimated_win_probability ?? deal.default_win_probability}%（按阶段、以往成交、近期跟进、金额和停留天数估算）`, `Empty uses the suggested ${deal.estimated_win_probability ?? deal.default_win_probability}% (stage, past wins, recent follow-ups, amount, days in stage)`)}></div>
      </div>
      ${estimateMarkup(deal)}
      ${parts ? `<details class="v4-health-parts"><summary>${bi('健康度怎么算', 'How health is counted')}</summary><ul class="review-list">${parts}</ul></details>` : ''}
      <p class="v4-form-status" role="status" aria-live="polite" data-deal-status></p>
      <div class="btns"><button class="btn btn-primary" type="submit"${busy ? ' disabled' : ''}${tip('保存金额、成交日、赢率和分级；每次修改都会留下记录', 'Save the amount, close date, probability and grade; every change is recorded')}>${bi('保存', 'Save')}</button></div>
    </form></section>`;
}

/** Form values → request body; empty fields clear the value. */
export function dealBody(form) {
  const value = name => form[name]?.value?.trim?.() ?? '';
  const grade = form.querySelector('input[name="customer_grade"]:checked')?.value || null;
  return { deal_amount: value('deal_amount') === '' ? null : Number(value('deal_amount')), deal_currency: value('deal_currency') || null,
    expected_close_date: value('expected_close_date') || null, win_probability: value('win_probability') === '' ? null : Number(value('win_probability')), customer_grade: grade };
}
export function dealProblem(body) {
  if (body.deal_amount !== null && !(body.deal_amount >= 0)) return ['金额请填写正数', 'Enter a positive amount'];
  if (body.deal_amount !== null && !body.deal_currency) return ['请选择币种', 'Choose a currency'];
  if (body.win_probability !== null && !(Number.isInteger(body.win_probability) && body.win_probability >= 0 && body.win_probability <= 100)) return ['赢率请填 0 到 100 的整数', 'Use a whole number from 0 to 100'];
  return null;
}

export async function mountDealCard(host, companyId) {
  if (!host || !companyId) return;
  host.querySelector('[data-deal-card]')?.remove();
  const slot = document.createElement('div');
  slot.innerHTML = `<section class="card" data-deal-card>${stateBlock('loading', '正在读取商机', 'Loading deal')}</section>`;
  host.append(slot);
  // 报价单与形式发票 sits right after the deal card (quotes.js, migration 083).
  void mountQuotesCard(host, companyId);
  // 客户信号 (website activity, import records; migration 085) after the quotes card.
  void mountCompanySignals(host, companyId);
  let deal;
  try { deal = await managementRequest(`/api/crm/companies/${encodeURIComponent(companyId)}/deal`); }
  catch { slot.innerHTML = ''; return; }
  const render = (busy = false) => { slot.innerHTML = dealCardMarkup(deal, { busy }); };
  render();
  slot.addEventListener('click', event => {
    const label = event.target.closest('.v4-grade');
    if (label) slot.querySelectorAll('.v4-grade').forEach(item => item.classList.toggle('is-on', item === label));
  });
  slot.addEventListener('submit', async event => {
    if (!event.target.matches('[data-deal-form]')) return;
    event.preventDefault();
    const body = dealBody(event.target);
    const problem = dealProblem(body);
    if (problem) { event.target.querySelector('[data-deal-status]').innerHTML = bi(...problem); return; }
    render(true);
    try {
      deal = await managementRequest(`/api/crm/companies/${encodeURIComponent(companyId)}/deal`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, expected_version: deal.version }) });
      render(); toast('商机信息已保存', 'Deal saved');
    } catch (error) {
      render();
      const status = slot.querySelector('[data-deal-status]');
      if (status) status.innerHTML = bi(...(error?.status === 409 ? ['已被他人修改，请刷新后重试', 'Changed by someone else; refresh and retry'] : error?.code === 'CRM_CURRENCY_REQUIRED' ? ['请选择币种', 'Choose a currency'] : ['未能保存，请重试', 'Could not save; please retry']));
    }
  });
}
