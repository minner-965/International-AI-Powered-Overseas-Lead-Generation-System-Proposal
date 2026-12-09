// 续费与付款 / Billing card on the merchant 我的 (Me) page (migration 084): current status, plans, pay with a connected
// provider (Stripe card page or Alipay), the result after coming back, and the payment history.
// Coming back from the provider (?billing=success&checkout=…) only polls the checkout; the server records a payment
// solely from the provider's verified callback.
// API: GET /api/merchant/billing, POST /api/merchant/billing/checkout, GET /api/merchant/billing/checkouts/:id.
import { bi, esc, stateBlock } from './crm.js';
import { tip } from './tooltips.js';
import { managementRequest } from '../../phase7-ui.js';
import { dateText } from './account.js';

const API = '/api/merchant/billing';
export const PROVIDERS = Object.freeze({
  STRIPE: { zh: '银行卡', en: 'Card (Stripe)', icon: 'credit-card', tipZh: '跳转到 Stripe 安全付款页，用银行卡（含 Visa / Mastercard / 银联）付款', tipEn: 'Opens the secure Stripe page to pay by card' },
  ALIPAY: { zh: '支付宝', en: 'Alipay', icon: 'brand-alipay', tipZh: '跳转到支付宝付款页，电脑扫码或手机支付宝付款', tipEn: 'Opens Alipay to pay by scanning or in the Alipay app' }
});
const ERRORS = Object.freeze({
  PAYMENT_PROVIDER_UNAVAILABLE: ['这个付款方式暂未开通，请换一种或联系 SIM', 'This payment method is not available; choose another or contact SIM'],
  PAYMENT_PROVIDER_NOT_ALLOWED: ['这个套餐不支持该付款方式', 'This plan cannot be paid this way'],
  PAYMENT_PLAN_NOT_FOUND: ['这个套餐已下架，请刷新后重新选择', 'This plan is no longer offered; reload and choose again'],
  PAYMENT_PUBLIC_URL_MISSING: ['在线支付暂未开通，请联系 SIM 付款', 'Online payment is not available yet; contact SIM to pay'],
  PAYMENT_PROVIDER_ERROR: ['付款页暂时打不开，请稍后再试', 'The payment page could not be opened; please try again shortly'],
  MERCHANT_DISABLED: ['账号已停用，请联系 SIM', 'This account is disabled; contact SIM']
});
export const billingErrorText = code => ERRORS[code] || ['未能打开付款页，请重试', 'Could not open the payment page; please retry'];

/** Status line: [zh, en, tone]. */
export function billingStatus(merchant, now = new Date()) {
  if (!merchant) return ['状态待确认', 'Unknown', ''];
  if (merchant.status === 'EXPIRED') return ['已到期', 'Expired', 'bad'];
  if (merchant.status === 'DISABLED') return ['已停用', 'Disabled', 'bad'];
  if (merchant.status === 'ACTIVE' && merchant.paid_until && new Date(merchant.paid_until) > now) return [`已付费到 ${dateText(merchant.paid_until)}`, `Paid until ${dateText(merchant.paid_until)}`, 'ok'];
  if (merchant.status === 'TRIAL') return [`试用中 · ${dateText(merchant.trial_ends_at)} 到期`, `Trial · ends ${dateText(merchant.trial_ends_at)}`, 'info'];
  return ['已开通', 'Active', 'ok'];
}
/** "¥1,999.00" style price; plain "CNY 1999" when the browser lacks the currency. */
export function priceText(amount, currency) {
  try { return new Intl.NumberFormat('zh-CN', { style: 'currency', currency, maximumFractionDigits: 2 }).format(Number(amount)); }
  catch { return `${currency} ${amount}`; }
}
/** ?billing=success&checkout=<uuid> → { kind, checkout } or null. */
export function billingReturn(search) {
  const params = new URLSearchParams(search || '');
  const kind = params.get('billing'); const checkout = params.get('checkout') || '';
  if (!['success', 'cancel'].includes(kind) || !/^[0-9a-f-]{36}$/i.test(checkout)) return null;
  return { kind, checkout: checkout.toLowerCase() };
}
/** Checkout status → what the merchant reads after coming back. */
export function resultState(checkout, { timedOut = false, cancelled = false } = {}) {
  if (checkout?.status === 'PAID') return 'PAID';
  if (['FAILED', 'EXPIRED', 'CANCELLED'].includes(checkout?.status) || cancelled) return 'UNFINISHED';
  return timedOut ? 'PROCESSING' : 'WAITING';
}
export function resultMarkup(state, checkout) {
  if (!state) return '';
  const until = checkout?.paid_until ? dateText(checkout.paid_until) : '';
  const [icon, tone, zh, en, noteZh, noteEn] = {
    WAITING: ['loader', 'info', '正在确认付款…', 'Confirming your payment…', '通常几秒钟内完成，请不要关闭页面', 'This usually takes a few seconds; please keep this page open'],
    PAID: ['circle-check', 'ok', '付款成功', 'Payment received', until ? `服务已延长到 ${until}` : '服务期限已更新', until ? `Your service now runs until ${until}` : 'Your service period is updated'],
    PROCESSING: ['clock-hour-4', 'warn', '付款处理中', 'Payment processing', '支付机构确认后会自动更新，稍后刷新本页查看；不要重复付款', 'It updates automatically once confirmed; reload later and do not pay again'],
    UNFINISHED: ['alert-triangle', 'warn', '付款未完成', 'Payment not completed', '没有扣款时可以重新选择套餐付款', 'If you were not charged, choose a plan and pay again']
  }[state];
  return `<div class="v4-pay-result ${tone}" role="status" aria-live="polite"><i class="ti ti-${icon}" aria-hidden="true"></i><span class="t">${bi(zh, en)}<small>${bi(noteZh, noteEn)}</small></span></div>`;
}

const CHECKOUT_STATUS = Object.freeze({ CREATED: ['等待付款', 'Waiting', ''], PAID: ['已付款', 'Paid', 'ok'], EXPIRED: ['已过期', 'Expired', ''], FAILED: ['未成功', 'Failed', 'bad'], CANCELLED: ['已取消', 'Cancelled', ''] });
const methodText = code => PROVIDERS[code] ? [PROVIDERS[code].zh, PROVIDERS[code].en] : code === 'BANK' ? ['银行转账', 'Bank transfer'] : code === 'WECHAT' ? ['微信', 'WeChat'] : ['SIM 登记', 'Recorded by SIM'];

/** Card body (exported for tests). */
export function billingMarkup(data, { selected = null, busy = false, result = '' } = {}) {
  const [zh, en, tone] = billingStatus(data.merchant);
  const head = `<div class="v4-pay-status"><span class="pill ${tone}">${bi(zh, en)}</span></div>${result}`;
  const plans = data.plans || [];
  let body;
  if (!data.online_available || !plans.length) {
    body = `<p class="v4-pay-off"><i class="ti ti-lock" aria-hidden="true"></i>${bi('在线支付暂未开通，请联系 SIM 付款', 'Online payment is not available yet; contact SIM to pay')}</p>`;
  } else {
    const chosen = plans.find(plan => plan.code === selected && plan.available_providers.length) || plans.find(plan => plan.available_providers.length);
    const cards = plans.map(plan => {
      const usable = plan.available_providers.length > 0;
      return `<label class="v4-pay-plan${usable ? '' : ' is-off'}"${tip(`${plan.name_zh}：${plan.months} 个月，${priceText(plan.amount, plan.currency)}`, `${plan.name_en}: ${plan.months} month${plan.months === 1 ? '' : 's'}, ${priceText(plan.amount, plan.currency)}`)}>
        <input type="radio" name="plan_code" value="${esc(plan.code)}"${plan.code === chosen?.code ? ' checked' : ''}${usable && !busy ? '' : ' disabled'}>
        <span class="n">${bi(plan.name_zh, plan.name_en)}</span><b class="p">${esc(priceText(plan.amount, plan.currency))}</b><span class="m">${bi(`${plan.months} 个月`, `${plan.months} month${plan.months === 1 ? '' : 's'}`)}</span></label>`;
    }).join('');
    const buttons = (chosen?.available_providers || []).map(code => {
      const p = PROVIDERS[code];
      return `<button class="btn ${code === 'STRIPE' ? 'btn-primary' : ''}" type="button" data-pay="${code}"${busy ? ' disabled' : ''}${tip(p.tipZh, p.tipEn)}><i class="ti ti-${p.icon}" aria-hidden="true"></i>${bi(p.zh, p.en)}</button>`;
    }).join('');
    body = `<fieldset class="v4-pay-plans"><legend class="sr-only">选择套餐 Choose a plan</legend>${cards}</fieldset>
      <div class="v4-pay-actions"><span class="meta">${chosen ? bi(`应付 ${priceText(chosen.amount, chosen.currency)}，付款后服务期限自动延长 ${chosen.months} 个月`, `Pay ${priceText(chosen.amount, chosen.currency)}; your service is extended by ${chosen.months} month${chosen.months === 1 ? '' : 's'} once paid`) : ''}</span><div class="btns">${buttons}</div></div>
      <p class="v4-form-status" role="status" aria-live="polite" data-pay-status></p>`;
  }
  return `${head}${body}${historyMarkup(data)}`;
}
export function historyMarkup(data) {
  const payments = data.payments || [];
  const open = (data.checkouts || []).filter(item => item.status !== 'PAID').slice(0, 5);
  const paid = payments.length ? `<ul class="review-list v4-pay-history">${payments.map(item => `<li><span class="k">${esc(dateText(item.paid_at))} · ${bi(...methodText(item.method))}</span><span class="v"><b>${esc(priceText(item.amount, item.currency))}</b> · ${bi(`到 ${dateText(item.paid_until)}`, `until ${dateText(item.paid_until)}`)}</span></li>`).join('')}</ul>`
    : `<p class="meta">${bi('还没有付款记录', 'No payments yet')}</p>`;
  const attempts = open.length ? `<ul class="review-list v4-pay-history">${open.map(item => { const [zh, en, tone] = CHECKOUT_STATUS[item.status] || CHECKOUT_STATUS.CREATED; return `<li><span class="k">${esc(dateText(item.created_at))} · ${bi(...methodText(item.provider))}</span><span class="v">${esc(priceText(item.amount, item.currency))} <span class="pill ${tone}">${bi(zh, en)}</span></span></li>`; }).join('')}</ul>` : '';
  return `<h4 class="v4-pay-sub">${bi('付款记录', 'Payment history')}</h4>${paid}${attempts ? `<h4 class="v4-pay-sub">${bi('最近的付款尝试', 'Recent payment attempts')}</h4>${attempts}` : ''}`;
}

const state = { data: null, error: false, busy: false, selected: null, result: '' };
function render(root) {
  const host = root.querySelector('[data-pay-body]');
  if (!host) return;
  if (state.error) { host.innerHTML = stateBlock('error', '付款信息暂未读取', 'Billing unavailable', { retry: true }); return; }
  if (!state.data) { host.innerHTML = stateBlock('loading', '正在读取', 'Loading'); return; }
  host.innerHTML = billingMarkup(state.data, state);
}
async function load(root) {
  state.error = false;
  try { state.data = await managementRequest(API); } catch { state.error = true; state.data = null; }
  render(root);
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
/** After coming back from the provider: poll up to ~60 s; the URL is cleaned so a reload does not poll again. */
async function followReturn(root, back) {
  try { const url = new URL(location.href); url.searchParams.delete('billing'); url.searchParams.delete('checkout'); history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash || '#me'}`); } catch { /* keep the URL */ }
  let checkout = null; const started = Date.now();
  state.result = resultMarkup(back.kind === 'cancel' ? 'UNFINISHED' : 'WAITING'); render(root);
  if (back.kind === 'cancel') return;
  while (Date.now() - started < 60_000) {
    try { checkout = (await managementRequest(`${API}/checkouts/${encodeURIComponent(back.checkout)}`))?.checkout; } catch { checkout = null; }
    const now = resultState(checkout);
    if (now !== 'WAITING') { state.result = resultMarkup(now, checkout); break; }
    await wait(Date.now() - started < 15_000 ? 2000 : 4000);
  }
  if (resultState(checkout) === 'WAITING') state.result = resultMarkup('PROCESSING', checkout);
  await load(root);
}

/** Mounts the card into `slot` (called by me.js for merchants). */
export function mountBilling(slot) {
  if (!slot || slot.dataset.mounted) return;
  slot.dataset.mounted = 'true';
  slot.innerHTML = `<section class="card v4-pay-card" aria-labelledby="billing-title"><div class="ph"><div><h3 id="billing-title">${bi('续费与付款', 'Billing')}</h3></div><i class="ti ti-wallet v4-pay-icon" aria-hidden="true"></i></div><div class="pb" data-pay-body></div></section>`;
  render(slot);
  slot.addEventListener('click', async event => {
    if (event.target.closest('[data-state-retry]')) { void load(slot); return; }
    const button = event.target.closest('[data-pay]');
    if (!button || state.busy) return;
    const plan = slot.querySelector('input[name="plan_code"]:checked')?.value;
    if (!plan) return;
    state.busy = true; state.selected = plan; render(slot);
    const status = () => slot.querySelector('[data-pay-status]');
    if (status()) status().innerHTML = bi('正在打开付款页…', 'Opening the payment page…');
    try {
      const device = globalThis.matchMedia?.('(max-width: 900px)').matches ? 'mobile' : 'desktop';
      const started = await managementRequest(`${API}/checkout`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ plan_code: plan, provider: button.dataset.pay, device }) });
      if (!/^https:\/\//.test(started?.url || '')) throw Object.assign(new Error('no url'), { code: 'PAYMENT_PROVIDER_ERROR' });
      location.assign(started.url);
    } catch (error) {
      state.busy = false; render(slot);
      if (status()) status().innerHTML = bi(...billingErrorText(error.code));
    }
  });
  slot.addEventListener('change', event => { if (event.target.name === 'plan_code') { state.selected = event.target.value; render(slot); slot.querySelector(`input[name="plan_code"][value="${CSS.escape(state.selected)}"]`)?.focus(); } });
  const back = billingReturn(location.search);
  if (back) { if (location.hash !== '#me') location.hash = '#me'; void load(slot).then(() => followReturn(slot, back)); }
  else void load(slot);
  // Back button from the provider page (page restored from cache): the buttons work again.
  globalThis.addEventListener?.('pageshow', event => { if (event.persisted) { state.busy = false; void load(slot); } });
  document.addEventListener('crm:viewchange', event => { if (event.detail?.view === 'me' && !state.busy) void load(slot); });
}
