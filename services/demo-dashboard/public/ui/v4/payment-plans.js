// 在线支付套餐 / Online payment plans card in 系统设置 (Settings, administrator only, migration 084): the plans
// merchants can pay online, which providers are connected (missing setting names only, never values), and the
// recent checkouts with their outcome.
// API: GET/PUT /api/admin/payment-plans, GET /api/admin/payment-checkouts.
import { bi, esc, stateBlock } from './crm.js';
import { tip } from './tooltips.js';
import { sessionReady } from './session.js';
import { managementRequest } from '../../phase7-ui.js';
import { toast } from './toast.js';
import { dateText } from './account.js';
import { priceText } from './billing.js';

const PROVIDER_NAMES = Object.freeze({ STRIPE: ['Stripe（银行卡）', 'Stripe (cards)'], ALIPAY: ['支付宝', 'Alipay'] });
const CHECKOUT_STATUS = Object.freeze({ CREATED: ['等待付款', 'Waiting', ''], PAID: ['已付款', 'Paid', 'ok'], EXPIRED: ['已过期', 'Expired', ''], FAILED: ['未成功', 'Failed', 'bad'], CANCELLED: ['已取消', 'Cancelled', ''] });
const ERRORS = Object.freeze({
  PAYMENT_PLAN_ALIPAY_CNY_ONLY: ['支付宝只能收人民币（CNY）价格', 'Alipay takes CNY prices only'],
  PAYMENT_PLAN_INVALID: ['请检查套餐填写', 'Check the plan fields']
});
const FIELD_ERRORS = Object.freeze({ code: ['套餐代码：2–40 位大写字母、数字或下划线', 'Plan code: 2–40 capital letters, digits or _'], months: ['月数为 1–36 的整数', 'Months: a whole number from 1 to 36'],
  amount: ['价格须大于 0，最多两位小数', 'Price must be above 0 with at most two decimals'], currency: ['币种为 3 位字母，如 CNY', 'Currency: 3 letters such as CNY'],
  providers: ['至少选一种付款方式', 'Choose at least one payment method'], name_zh: ['请填写中文名称', 'Enter the Chinese name'], name_en: ['请填写英文名称', 'Enter the English name'] });
export const planErrorText = (code, field) => ERRORS[code] && code !== 'PAYMENT_PLAN_INVALID' ? ERRORS[code] : FIELD_ERRORS[field] || ERRORS[code] || ['未能保存，请重试', 'Could not save; please retry'];

/** Form → plan body, or { problem } (exported for tests). */
export function planBody(form) {
  const value = name => String(form[name]?.value ?? '').trim();
  const providers = [...form.querySelectorAll('[name="providers"]:checked')].map(input => input.value);
  const body = { code: value('code').toUpperCase(), name_zh: value('name_zh'), name_en: value('name_en'), months: Number(value('months')), amount: value('amount'),
    currency: value('currency').toUpperCase(), providers, enabled: form.enabled?.checked === true, sort_order: Number(value('sort_order') || 0) };
  if (!/^[A-Z0-9_]{2,40}$/.test(body.code)) return { problem: FIELD_ERRORS.code };
  if (!body.name_zh) return { problem: FIELD_ERRORS.name_zh };
  if (!body.name_en) return { problem: FIELD_ERRORS.name_en };
  if (!Number.isInteger(body.months) || body.months < 1 || body.months > 36) return { problem: FIELD_ERRORS.months };
  if (!/^\d+(\.\d{1,2})?$/.test(body.amount) || Number(body.amount) <= 0) return { problem: FIELD_ERRORS.amount };
  if (!/^[A-Z]{3}$/.test(body.currency)) return { problem: FIELD_ERRORS.currency };
  if (!providers.length) return { problem: FIELD_ERRORS.providers };
  if (providers.includes('ALIPAY') && body.currency !== 'CNY') return { problem: ERRORS.PAYMENT_PLAN_ALIPAY_CNY_ONLY };
  return { body };
}

/** Provider connection rows (exported for tests). Only setting names are shown. */
export function providerStatusMarkup(providers, publicUrlSet) {
  const rows = (providers || []).map(item => {
    const [zh, en] = PROVIDER_NAMES[item.code] || [item.code, item.code];
    const pill = item.connected ? `<span class="pill ok"><i class="ti ti-circle-check" aria-hidden="true"></i>${bi('已连接', 'Connected')}</span>`
      : !item.listed ? `<span class="pill">${bi('未启用', 'Not enabled')}</span>` : `<span class="pill warn">${bi('缺少设置', 'Settings missing')}</span>`;
    const missing = !item.connected && item.missing?.length ? `<small class="meta">${bi(`缺少：${item.missing.join('、')}`, `Missing: ${item.missing.join(', ')}`)}</small>`
      : !item.listed ? `<small class="meta">${bi('在 PAYMENT_PROVIDERS 中加入后启用', 'Add it to PAYMENT_PROVIDERS to enable')}</small>` : '';
    return `<li><span class="k">${bi(zh, en)}${missing}</span><span class="v">${pill}</span></li>`;
  }).join('');
  const url = publicUrlSet ? '' : `<li><span class="k">${bi('对外网址', 'Public address')}<small class="meta">${bi('缺少：PUBLIC_BASE_URL（付款返回和回调地址需要它）', 'Missing: PUBLIC_BASE_URL (needed for return and callback addresses)')}</small></span><span class="v"><span class="pill warn">${bi('缺少设置', 'Settings missing')}</span></span></li>`;
  return `<ul class="review-list v4-pay-providers">${rows}${url}</ul>`;
}
export function plansTableMarkup(plans) {
  if (!plans?.length) return `<p class="meta">${bi('还没有套餐，在下面添加第一个', 'No plans yet; add the first one below')}</p>`;
  return `<div class="table-wrap"><table class="v4-pay-table"><thead><tr><th>${bi('套餐', 'Plan')}</th><th>${bi('月数', 'Months')}</th><th>${bi('价格', 'Price')}</th><th>${bi('付款方式', 'Methods')}</th><th>${bi('状态', 'Status')}</th><th><span class="sr-only">操作 Actions</span></th></tr></thead><tbody>${plans.map(plan => `<tr>
    <td class="m-main"><b>${esc(plan.name_zh)}</b> <span class="meta">${esc(plan.name_en)}</span><br><code>${esc(plan.code)}</code></td><td>${esc(plan.months)}</td><td>${esc(priceText(plan.amount, plan.currency))}</td>
    <td>${plan.providers.map(code => bi(...(PROVIDER_NAMES[code] || [code, code]))).join(' · ')}</td>
    <td>${plan.enabled ? `<span class="pill ok">${bi('上架', 'On sale')}</span>` : `<span class="pill">${bi('已下架', 'Off')}</span>`}</td>
    <td class="m-side"><button class="btn btn-sm" type="button" data-plan-edit="${esc(plan.code)}"${tip('把这个套餐填到下面的表单里修改', 'Load this plan into the form below to change it')}>${bi('修改', 'Edit')}</button></td></tr>`).join('')}</tbody></table></div>`;
}
export function planFormMarkup(plan = null, { busy = false } = {}) {
  const off = busy ? ' disabled' : '';
  const value = (key, fallback = '') => esc(plan?.[key] ?? fallback);
  const providers = plan?.providers || ['STRIPE', 'ALIPAY'];
  return `<form class="v4-pay-form" novalidate data-plan-form>
    <h4 class="v4-pay-sub">${plan ? bi(`修改套餐 ${plan.code}`, `Edit plan ${plan.code}`) : bi('添加套餐', 'Add a plan')}</h4>
    <div class="form-grid">
      <div class="field"><label for="pp-code">${bi('套餐代码', 'Plan code')}</label><input id="pp-code" name="code" value="${value('code')}" maxlength="40" autocomplete="off" spellcheck="false"${plan ? ' readonly' : ''}${off}></div>
      <div class="field"><label for="pp-zh">${bi('中文名称', 'Chinese name')}</label><input id="pp-zh" name="name_zh" value="${value('name_zh')}" maxlength="100"${off}></div>
      <div class="field"><label for="pp-en">${bi('英文名称', 'English name')}</label><input id="pp-en" name="name_en" value="${value('name_en')}" maxlength="100"${off}></div>
      <div class="field"><label for="pp-months">${bi('月数', 'Months')}</label><input id="pp-months" name="months" type="number" min="1" max="36" step="1" inputmode="numeric" value="${value('months', 12)}"${off}></div>
      <div class="field"><label for="pp-amount">${bi('价格', 'Price')}</label><input id="pp-amount" name="amount" inputmode="decimal" value="${value('amount')}"${off}></div>
      <div class="field"><label for="pp-currency">${bi('币种', 'Currency')}</label><input id="pp-currency" name="currency" maxlength="3" value="${value('currency', 'CNY')}" autocomplete="off"${off}></div>
      <div class="field"><label for="pp-sort">${bi('排序', 'Sort order')}</label><input id="pp-sort" name="sort_order" type="number" step="1" value="${value('sort_order', 0)}"${off}></div>
    </div>
    <fieldset class="field v4-pay-methods"><legend class="lbl">${bi('付款方式', 'Payment methods')}</legend>
      <label class="v4-check"${tip('Stripe 付款页：银行卡，及在 Stripe 后台开通的其他方式', 'Stripe page: cards and any other method enabled in Stripe')}><input type="checkbox" name="providers" value="STRIPE"${providers.includes('STRIPE') ? ' checked' : ''}${off}>${bi('Stripe（银行卡）', 'Stripe (cards)')}</label>
      <label class="v4-check"${tip('支付宝只收人民币（CNY）价格', 'Alipay takes CNY prices only')}><input type="checkbox" name="providers" value="ALIPAY"${providers.includes('ALIPAY') ? ' checked' : ''}${off}>${bi('支付宝', 'Alipay')}</label></fieldset>
    <ul class="review-list v3-automation-switches"><li><span class="k">${bi('上架', 'On sale')}</span><span class="v"><label class="v4-switch"${tip('下架后商家看不到这个套餐；已用过的套餐不会删除', 'When off, merchants no longer see the plan; used plans are never deleted')}><input type="checkbox" role="switch" name="enabled"${plan?.enabled === false ? '' : ' checked'}${off} aria-label="上架 On sale"><span aria-hidden="true"></span></label></span></li></ul>
    <p class="v4-form-status" role="status" aria-live="polite" data-plan-status></p>
    <div class="btns"><button class="btn btn-primary" type="submit"${off}${tip('保存套餐，每次修改都会留下记录', 'Save the plan; every change is recorded')}>${bi('保存套餐', 'Save plan')}</button>
      ${plan ? `<button class="btn" type="button" data-plan-new${off}${tip('清空表单，添加新的套餐', 'Clear the form to add a new plan')}>${bi('添加新套餐', 'New plan')}</button>` : ''}</div>
  </form>`;
}
export function checkoutsMarkup(list) {
  const items = list?.checkouts || [];
  if (!items.length) return `<p class="meta">${bi('还没有在线付款', 'No online payments yet')}</p>`;
  return `<ul class="review-list v4-pay-history">${items.slice(0, 20).map(item => { const [zh, en, tone] = CHECKOUT_STATUS[item.status] || CHECKOUT_STATUS.CREATED; const [pzh, pen] = PROVIDER_NAMES[item.provider] || [item.provider, item.provider];
    return `<li><span class="k">${esc(dateText(item.created_at))} · ${esc(item.company_name || '')} · ${bi(pzh, pen)}</span><span class="v">${esc(priceText(item.amount, item.currency))} · ${esc(item.plan_code)} <span class="pill ${tone}">${bi(zh, en)}</span></span></li>`; }).join('')}</ul>`;
}

const state = { data: null, list: null, error: false, busy: false, editing: null };
function render(root) {
  const host = root.querySelector('[data-pp-body]');
  if (!host) return;
  if (state.error) { host.innerHTML = stateBlock('error', '在线支付设置暂未读取', 'Payment settings unavailable', { retry: true }); return; }
  if (!state.data) { host.innerHTML = stateBlock('loading', '正在读取', 'Loading'); return; }
  const plan = state.data.plans.find(item => item.code === state.editing) || null;
  host.innerHTML = `<h4 class="v4-pay-sub">${bi('付款方式连接', 'Provider connection')}</h4>${providerStatusMarkup(state.data.providers, state.data.public_url_set)}
    <h4 class="v4-pay-sub">${bi('套餐', 'Plans')}</h4>${plansTableMarkup(state.data.plans)}${planFormMarkup(plan, { busy: state.busy })}
    <h4 class="v4-pay-sub">${bi('最近的在线付款', 'Recent online payments')}</h4>${checkoutsMarkup(state.list)}`;
}
const say = (root, pair) => { const status = root.querySelector('[data-plan-status]'); if (status) status.innerHTML = bi(...pair); };
async function load(root) {
  state.error = false;
  try { [state.data, state.list] = await Promise.all([managementRequest('/api/admin/payment-plans'), managementRequest('/api/admin/payment-checkouts').catch(() => null)]); }
  catch { state.error = true; state.data = null; }
  render(root);
}

function mount(root) {
  root.innerHTML = `<section class="card crm-panel v4-pay-card" aria-labelledby="payment-plans-title"><header class="card-header crm-panel-header"><div><h3 id="payment-plans-title" class="card-title">${bi('在线支付套餐', 'Online payment plans')}</h3><p class="crm-panel-summary">${bi('商家在“我的”页面选择套餐，用银行卡或支付宝付款，付款确认后服务期限自动延长', 'Merchants choose a plan on the Me page and pay by card or Alipay; the service period extends once the payment is confirmed')}</p></div><button class="btn btn-sm" type="button" data-pp-refresh${tip('重新读取套餐、连接状态和最近付款', 'Reload plans, connection status and recent payments')}><i class="ti ti-refresh" aria-hidden="true"></i>${bi('刷新', 'Refresh')}</button></header><div class="card-body" data-pp-body></div></section>`;
  render(root);
  root.addEventListener('click', event => {
    if (event.target.closest('[data-state-retry], [data-pp-refresh]')) { void load(root); return; }
    const edit = event.target.closest('[data-plan-edit]');
    if (edit) { state.editing = edit.dataset.planEdit; render(root); root.querySelector('#pp-zh')?.focus(); return; }
    if (event.target.closest('[data-plan-new]')) { state.editing = null; render(root); root.querySelector('#pp-code')?.focus(); }
  });
  root.addEventListener('submit', async event => {
    const form = event.target.closest('[data-plan-form]');
    if (!form) return;
    event.preventDefault();
    const { body, problem } = planBody(form);
    if (problem) { say(root, problem); return; }
    const controls = [...form.querySelectorAll('input, button')].filter(el => !el.disabled);
    state.busy = true; controls.forEach(el => { el.disabled = true; });
    try {
      const saved = await managementRequest('/api/admin/payment-plans', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      state.busy = false; state.editing = saved.plan.code; await load(root); toast('套餐已保存', 'Plan saved');
    } catch (error) {
      state.busy = false; controls.forEach(el => { el.disabled = false; });
      say(root, planErrorText(error.code));
    }
  });
  return () => load(root);
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('payment-plans-root');
  if (root) {
    sessionReady.then(user => {
      if (user && user.role !== 'ADMIN') { root.remove(); return; }
      const reload = mount(root);
      document.addEventListener('crm:viewchange', event => { if (event.detail?.view === 'settings') void reload(); });
      if (!document.getElementById('view-settings')?.hidden) void reload();
    });
  }
}
