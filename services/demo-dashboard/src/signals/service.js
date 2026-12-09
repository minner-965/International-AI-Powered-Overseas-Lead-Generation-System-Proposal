// Trade and website signals (migration 085): checks, stored results, daily limits and the bonus they add.
// Signals only ever add points ("有就加分，没有不扣分"): a dormant or unreachable website is shown and moves the
// company later in the automatic first-touch order, but it never lowers the stored score.
import { assertCompanyVisible } from '../merchant/scope.js';
import { WebsiteActivityChecker } from './websiteActivity.js';
import { ComtradeClient } from './comtrade.js';
import { ImportYetiClient, chooseMatch } from './importYeti.js';
import { hsCodesFor, normalizeHsCodes, hsMatches } from './hsCategories.js';
import { COMTRADE_CHINA, COMTRADE_WORLD, comtradeCode } from './comtradeReporters.js';

const DAY = 86_400_000;
const fail = (code, message, status = 400, extra = {}) => Object.assign(new Error(message), { code, status, ...extra });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const int = (value, fallback) => { const n = Number.parseInt(String(value ?? ''), 10); return Number.isFinite(n) && n >= 0 ? n : fallback; };

/** Points a company gets from its latest signals (0-20) and why. Pure; exported for tests and the UI. */
export function signalBoost({ website = null, imports = null } = {}, now = new Date()) {
  const reasons = [];
  let points = 0;
  if (imports?.status === 'MATCHED') {
    const recent = (imports.shipments_12m || 0) > 0 || (imports.last_shipment_on && now - new Date(imports.last_shipment_on) <= 365 * DAY);
    if (recent) { points += 8; reasons.push('IMPORTS_RECENT'); }
    else if ((imports.shipments_total || 0) > 0) { points += 4; reasons.push('IMPORTS_BEFORE'); }
    if (imports.category_match) { points += 4; reasons.push('IMPORTS_CATEGORY'); }
    if ((imports.china_shipments || 0) > 0) { points += 3; reasons.push('IMPORTS_FROM_CHINA'); }
  }
  if (website) {
    if (website.activity_level === 'ACTIVE') { points += 5; reasons.push('WEBSITE_ACTIVE'); }
    else if (website.activity_level === 'RECENT') { points += 2; reasons.push('WEBSITE_RECENT'); }
    if (website.hiring) { points += 2; reasons.push('HIRING_BUYING_ROLE'); }
  }
  const notes = [];
  if (website?.activity_level === 'DORMANT') notes.push('WEBSITE_DORMANT');
  if (website?.activity_level === 'UNREACHABLE') notes.push('WEBSITE_UNREACHABLE');
  return { points: Math.min(points, 20), reasons, notes };
}

/** Market table from stored figures: latest year with data per market, China share, growth. Pure. */
export function rankMarkets(rows, markets) {
  const byMarket = new Map(markets.map(iso => [iso, { market: iso, years: new Map() }]));
  for (const row of rows) {
    const entry = byMarket.get(row.reporter_iso);
    if (!entry || row.trade_value_usd === null || row.trade_value_usd === undefined) continue;
    const year = entry.years.get(row.period) || { china: 0, world: 0, chinaSeen: false, worldSeen: false };
    if (row.partner_code === COMTRADE_CHINA) { year.china += Number(row.trade_value_usd); year.chinaSeen = true; }
    if (row.partner_code === COMTRADE_WORLD) { year.world += Number(row.trade_value_usd); year.worldSeen = true; }
    entry.years.set(row.period, year);
  }
  const out = [...byMarket.values()].map(entry => {
    const years = [...entry.years.keys()].sort((a, b) => b - a);
    const latest = years.find(year => entry.years.get(year).chinaSeen || entry.years.get(year).worldSeen);
    if (!latest) return { market: entry.market, year: null, from_china_usd: null, total_usd: null, china_share: null, growth: null };
    const now = entry.years.get(latest);
    const before = entry.years.get(latest - 1);
    const chinaShare = now.worldSeen && now.world > 0 && now.chinaSeen ? Math.round(now.china / now.world * 1000) / 10 : null;
    const growth = before?.chinaSeen && before.china > 0 && now.chinaSeen ? Math.round((now.china - before.china) / before.china * 1000) / 10 : null;
    return { market: entry.market, year: latest, from_china_usd: now.chinaSeen ? Math.round(now.china) : null, total_usd: now.worldSeen ? Math.round(now.world) : null, china_share: chinaShare, growth };
  });
  return out.sort((a, b) => (b.from_china_usd ?? -1) - (a.from_china_usd ?? -1) || (b.total_usd ?? -1) - (a.total_usd ?? -1) || a.market.localeCompare(b.market))
    .map((row, index) => ({ ...row, rank: row.from_china_usd === null && row.total_usd === null ? null : index + 1 }));
}

export class SignalService {
  constructor({ pool, credentials = null, website = null, comtrade = null, importYeti = null, env = process.env, now = () => new Date() } = {}) {
    this.pool = pool; this.credentials = credentials; this.env = env; this.now = now;
    this.website = website || new WebsiteActivityChecker();
    this.comtrade = comtrade || new ComtradeClient({ credentials, env });
    this.importYeti = importYeti || new ImportYetiClient();
    // Checks still running per owner and kind, so parallel checks cannot pass the daily limit together.
    this.inflight = new Map();
    this.limits = {
      website: int(env.SIGNAL_WEBSITE_DAILY_LIMIT, 300),
      importSim: int(env.IMPORTYETI_DAILY_LIMIT, 50),
      importMerchantOnSimKey: int(env.IMPORTYETI_MERCHANT_SIM_KEY_DAILY_LIMIT, 0),
      importMerchantOwnKey: int(env.IMPORTYETI_MERCHANT_OWN_KEY_DAILY_LIMIT, 200),
      websiteReuseDays: int(env.SIGNAL_WEBSITE_REUSE_DAYS, 7),
      importReuseDays: int(env.SIGNAL_IMPORT_REUSE_DAYS, 30),
      marketReuseDays: int(env.SIGNAL_MARKET_REUSE_DAYS, 30)
    };
  }

  async company(scope, companyId) {
    if (!UUID.test(String(companyId || ''))) throw fail('COMPANY_NOT_FOUND', 'Company not found', 404);
    await assertCompanyVisible(this.pool, scope, companyId);
    const row = (await this.pool.query('SELECT id,company_name,country_code,website_url,normalized_domain FROM leadgen.companies WHERE id=$1', [companyId])).rows[0];
    if (!row) throw fail('COMPANY_NOT_FOUND', 'Company not found', 404);
    return row;
  }

  async latest(companyId) {
    const [website, imports] = await Promise.all([
      this.pool.query('SELECT * FROM leadgen.company_website_signals WHERE company_id=$1 ORDER BY checked_at DESC,id DESC LIMIT 1', [companyId]),
      this.pool.query('SELECT * FROM leadgen.company_import_signals WHERE company_id=$1 ORDER BY checked_at DESC,id DESC LIMIT 1', [companyId])
    ]);
    return { website: website.rows[0] || null, imports: imports.rows[0] || null };
  }

  async importAvailability(scope, company) {
    if (String(company.country_code || '').toUpperCase() !== 'US') return { available: false, reason: 'US_ONLY' };
    const resolved = this.credentials ? await this.credentials.resolveProvider({ merchantId: scope?.merchantId || null, provider: 'importyeti' }) : { configured: false, source: 'NONE' };
    if (!resolved.configured) return { available: false, reason: 'NOT_CONFIGURED' };
    if (scope?.merchantId && resolved.source !== 'MERCHANT' && this.limits.importMerchantOnSimKey === 0) return { available: false, reason: 'OWN_KEY_NEEDED' };
    return { available: true, key_source: resolved.source };
  }

  /** Latest signals of a company, the bonus and what can be run now. */
  async companySignals(scope, companyId) {
    const company = await this.company(scope, companyId);
    const latest = await this.latest(companyId);
    return {
      company_id: company.id, country_code: company.country_code, website: latest.website, imports: latest.imports,
      boost: signalBoost(latest, this.now()),
      can: { website: Boolean(company.website_url || company.normalized_domain), imports: await this.importAvailability(scope, company) }
    };
  }

  /** Reserve one check against the daily limit (count saved today + running now); returns a release function. */
  async reserve(kind, table, scope, limit, extra = '') {
    const key = `${kind}|${scope?.merchantId || 'SIM'}`;
    const running = this.inflight.get(key) || 0;
    this.inflight.set(key, running + 1);
    try {
      if (await this.countToday(table, scope, extra) + running >= limit) throw fail('SIGNAL_DAILY_LIMIT', 'Daily check limit reached', 429);
    } catch (error) { this.release(key); throw error; }
    return () => this.release(key);
  }

  release(key) { const n = (this.inflight.get(key) || 1) - 1; if (n > 0) this.inflight.set(key, n); else this.inflight.delete(key); }

  async countToday(table, scope, extra = '') {
    const params = [scope?.merchantId || null, new Date(this.now().getTime() - DAY)];
    return (await this.pool.query(`SELECT count(*)::int n FROM leadgen.${table} WHERE merchant_id IS NOT DISTINCT FROM $1 AND checked_at>$2 ${extra}`, params)).rows[0].n;
  }

  async checkWebsite(scope, companyId, actor, { force = false } = {}) {
    const company = await this.company(scope, companyId);
    const site = company.website_url || (company.normalized_domain ? `https://${company.normalized_domain}` : '');
    if (!site) throw fail('SIGNAL_WEBSITE_MISSING', 'This company has no website', 422);
    const { website } = await this.latest(companyId);
    if (!force && website && this.now() - new Date(website.checked_at) < this.limits.websiteReuseDays * DAY) return { reused: true, website };
    const done = await this.reserve('website', 'company_website_signals', scope, this.limits.website);
    try {
      const result = await this.website.check(site);
      const row = (await this.pool.query(`INSERT INTO leadgen.company_website_signals(company_id,merchant_id,url,activity_level,http_status,last_modified,sitemap_url,sitemap_latest,
          pages_updated_90d,product_pages_updated_90d,copyright_year,hiring,hiring_url,hiring_text,reasons,requests_made,rule_version,checked_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
      [company.id, scope?.merchantId || null, result.url.slice(0, 2000), result.activity_level, result.http_status, result.last_modified, result.sitemap_url?.slice(0, 2000) || null, result.sitemap_latest,
        result.pages_updated_90d, result.product_pages_updated_90d, result.copyright_year, result.hiring, result.hiring_url?.slice(0, 2000) || null, result.hiring_text,
        result.reasons, result.requests_made, result.rule_version, String(actor || 'workspace').slice(0, 320)])).rows[0];
      return { reused: false, website: row };
    } finally { done(); }
  }

  /** Several companies (at most 20), three at a time; one failure does not stop the others. */
  async checkWebsites(scope, companyIds, actor, options = {}) {
    const ids = [...new Set((Array.isArray(companyIds) ? companyIds : []).map(String))];
    if (!ids.length) throw fail('SIGNAL_COMPANIES_REQUIRED', 'Choose at least one company');
    if (ids.length > 20) throw fail('SIGNAL_TOO_MANY', 'Check at most 20 companies at a time');
    const results = [];
    let next = 0;
    const worker = async () => {
      while (next < ids.length) {
        const id = ids[next++];
        try { const out = await this.checkWebsite(scope, id, actor, options); results.push({ company_id: id, ok: true, reused: out.reused, activity_level: out.website.activity_level }); }
        catch (error) { results.push({ company_id: id, ok: false, code: error.code || 'SIGNAL_FAILED' }); if (error.code === 'SIGNAL_DAILY_LIMIT') next = ids.length; }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    return { results: ids.map(id => results.find(item => item.company_id === id) || { company_id: id, ok: false, code: 'SIGNAL_NOT_RUN' }) };
  }

  /** HS codes of the owner's categories (merchant scope, or SIM's approved categories). */
  async ownerCategoryHs(scope) {
    const rows = scope?.merchantId
      ? (await this.pool.query(`SELECT DISTINCT s.normalized_category c FROM leadgen.merchant_scope m JOIN leadgen.dpv_product_category_scopes s ON s.id=ANY(m.category_scope_ids) WHERE m.merchant_id=$1`, [scope.merchantId])).rows
      : (await this.pool.query(`SELECT DISTINCT s.normalized_category c FROM leadgen.dpv_product_category_scopes s WHERE s.scope_status='ACTIVE' AND s.scope_revision_id=(
          SELECT r.id FROM leadgen.dpv_product_category_scope_revisions r WHERE r.approval_status='APPROVED' AND r.effective_from<=now() AND (r.effective_to IS NULL OR r.effective_to>now())
          ORDER BY r.revision DESC LIMIT 1)`)).rows;
    return [...new Set(rows.flatMap(row => hsCodesFor(row.c)))];
  }

  async checkImports(scope, companyId, actor, { force = false } = {}) {
    const company = await this.company(scope, companyId);
    const { imports } = await this.latest(companyId);
    if (!force && imports && imports.status !== 'FAILED' && this.now() - new Date(imports.checked_at) < this.limits.importReuseDays * DAY) return { reused: true, imports };
    const availability = await this.importAvailability(scope, company);
    if (!availability.available) {
      const map = { US_ONLY: ['SIGNAL_IMPORTS_US_ONLY', 'Import records cover US companies only', 422], NOT_CONFIGURED: ['SIGNAL_IMPORTYETI_NOT_CONFIGURED', 'Add an ImportYeti key on the API keys page first', 409], OWN_KEY_NEEDED: ['SIGNAL_IMPORTYETI_OWN_KEY', 'Add your own ImportYeti key on the API keys page', 409] };
      throw fail(...map[availability.reason]);
    }
    const ownKey = availability.key_source === 'MERCHANT';
    const limit = !scope?.merchantId ? this.limits.importSim : ownKey ? this.limits.importMerchantOwnKey : this.limits.importMerchantOnSimKey;
    const done = await this.reserve(ownKey ? 'imports-own' : 'imports', 'company_import_signals', scope, limit, `AND key_source ${ownKey ? "='MERCHANT'" : "<>'MERCHANT'"}`);
    try {
      const key = (await this.credentials.resolveProvider({ merchantId: scope?.merchantId || null, provider: 'importyeti' })).values.api_key;
      const categoryHs = await this.ownerCategoryHs(scope);
      const base = { company_id: company.id, merchant_id: scope?.merchantId || null, category_hs: categoryHs, key_source: availability.key_source, checked_by: String(actor || 'workspace').slice(0, 320) };
      let record;
      try {
        const results = await this.importYeti.search(company.company_name, key);
        const choice = chooseMatch(results, { name: company.company_name, website: company.website_url || company.normalized_domain });
        if (choice.status !== 'MATCHED') record = { ...base, status: choice.status, credits_used: 0 };
        else {
          const profile = await this.importYeti.profile(choice.match.ref, key);
          if (!profile) record = { ...base, status: 'NOT_FOUND', provider_ref: choice.match.ref, matched_name: choice.match.name, credits_used: 1 };
          else record = { ...base, ...profile, status: 'MATCHED', provider_ref: choice.match.ref, matched_name: profile.matched_name || choice.match.name,
            matched_website: profile.matched_website || choice.match.websites[0] || null, credits_used: 1,
            category_match: categoryHs.length && profile.hs_codes.length ? profile.hs_codes.some(code => hsMatches(code, categoryHs)) : null,
            error_code: profile.recognized ? null : 'FIELDS_UNRECOGNIZED' };
        }
      } catch (error) {
        if (['IMPORTYETI_KEY_REJECTED', 'IMPORTYETI_NO_CREDITS', 'IMPORTYETI_RATE_LIMITED'].includes(error.code)) throw error;
        record = { ...base, status: 'FAILED', credits_used: 0, error_code: String(error.code || 'IMPORTYETI_FAILED').slice(0, 80) };
      }
      const row = (await this.pool.query(`INSERT INTO leadgen.company_import_signals(company_id,merchant_id,status,provider_ref,matched_name,matched_website,shipments_total,shipments_12m,
          first_shipment_on,last_shipment_on,china_shipments,top_suppliers,hs_codes,category_hs,category_match,credits_used,key_source,error_code,checked_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18,$19) RETURNING *`,
      [record.company_id, record.merchant_id, record.status, record.provider_ref || null, record.matched_name || null, record.matched_website || null, record.shipments_total ?? null, record.shipments_12m ?? null,
        record.first_shipment_on || null, record.last_shipment_on || null, record.china_shipments ?? null, JSON.stringify(record.top_suppliers || []), record.hs_codes || [], record.category_hs || [],
        record.category_match ?? null, record.credits_used || 0, record.key_source || null, record.error_code || null, record.checked_by])).rows[0];
      return { reused: false, imports: row };
    } finally { done(); }
  }

  /** Markets the owner works on: merchant scope, or SIM's active research markets. */
  async ownerMarkets(scope) {
    if (scope?.merchantId) return (await this.pool.query('SELECT market_codes FROM leadgen.merchant_scope WHERE merchant_id=$1', [scope.merchantId])).rows[0]?.market_codes || [];
    return (await this.pool.query("SELECT market_code FROM leadgen.research_market_registry WHERE status='ACTIVE' ORDER BY market_code")).rows.map(row => row.market_code);
  }

  /**
   * Rank markets by imports of the category from China (UN Comtrade). Figures fetched in the last 30 days are
   * reused; missing ones are fetched (one request per HS code and year) and stored.
   */
  async marketRanking(scope, { category = '', hs_codes: hsInput = null, markets: marketInput = null } = {}, actor = 'workspace') {
    const hsCodes = hsInput && (Array.isArray(hsInput) ? hsInput.length : String(hsInput).trim()) ? normalizeHsCodes(hsInput) : hsCodesFor(category);
    if (!hsCodes.length) throw fail('SIGNAL_HS_REQUIRED', 'Choose a category or enter HS codes', 400);
    const markets = [...new Set((Array.isArray(marketInput) && marketInput.length ? marketInput : await this.ownerMarkets(scope)).map(item => String(item).toUpperCase()))]
      .filter(iso => /^[A-Z]{2}$/.test(iso) && iso !== 'CN' && comtradeCode(iso));
    if (!markets.length) throw fail('SIGNAL_MARKETS_REQUIRED', 'Choose at least one market', 400);
    if (markets.length > 30) throw fail('SIGNAL_TOO_MANY', 'Compare at most 30 markets at a time', 400);
    const codes = markets.map(comtradeCode);
    const year = this.now().getUTCFullYear();
    const periods = [year - 1, year - 2, year - 3];
    const since = new Date(this.now().getTime() - this.limits.marketReuseDays * DAY);
    const fresh = (await this.pool.query(`SELECT DISTINCT hs_code,period,reporter_code FROM leadgen.trade_market_stats WHERE hs_code=ANY($1) AND period=ANY($2) AND reporter_code=ANY($3) AND fetched_at>$4`,
      [hsCodes, periods, codes, since])).rows;
    const have = new Set(fresh.map(row => `${row.hs_code}|${row.period}|${row.reporter_code}`));
    const errors = [];
    let fetched = 0;
    for (const hs of hsCodes) {
      for (const period of periods) {
        const missing = codes.filter(code => !have.has(`${hs}|${period}|${code}`));
        if (!missing.length) continue;
        try {
          const { records } = await this.comtrade.imports({ hsCode: hs, reporterCodes: missing, partnerCodes: [COMTRADE_CHINA, COMTRADE_WORLD], period });
          fetched += 1;
          const seen = new Set(records.map(row => `${row.reporter_code}|${row.partner_code}`));
          const rows = [...records];
          // Record "asked, no figure" too, so a market that has not reported is not fetched again for 30 days.
          for (const code of missing) for (const partner of [COMTRADE_CHINA, COMTRADE_WORLD]) if (!seen.has(`${code}|${partner}`)) rows.push({ reporter_code: code, partner_code: partner, hs_code: hs, period, trade_value_usd: null, net_weight_kg: null });
          const iso = Object.fromEntries(markets.map(item => [comtradeCode(item), item]));
          const keep = rows.filter(row => iso[row.reporter_code] && [COMTRADE_CHINA, COMTRADE_WORLD].includes(row.partner_code));
          if (keep.length) {
            await this.pool.query(`INSERT INTO leadgen.trade_market_stats(hs_code,reporter_code,reporter_iso,partner_code,period,trade_value_usd,net_weight_kg,fetched_by,merchant_id)
              SELECT * FROM unnest($1::text[],$2::int[],$3::text[],$4::int[],$5::int[],$6::numeric[],$7::numeric[],$8::text[],$9::uuid[])`,
            [keep.map(() => hs), keep.map(row => row.reporter_code), keep.map(row => iso[row.reporter_code]), keep.map(row => row.partner_code), keep.map(() => period),
              keep.map(row => row.trade_value_usd), keep.map(row => row.net_weight_kg), keep.map(() => String(actor).slice(0, 320)), keep.map(() => scope?.merchantId || null)]);
          }
        } catch (error) {
          errors.push({ hs_code: hs, period, code: error.code || 'COMTRADE_FAILED' });
          if (['COMTRADE_RATE_LIMITED', 'COMTRADE_KEY_REJECTED'].includes(error.code)) break;
        }
      }
    }
    // Newest row per (hs, reporter, partner, period).
    const rows = (await this.pool.query(`SELECT DISTINCT ON (hs_code,reporter_code,partner_code,period) hs_code,reporter_iso,partner_code,period,trade_value_usd
        FROM leadgen.trade_market_stats WHERE hs_code=ANY($1) AND period=ANY($2) AND reporter_code=ANY($3)
        ORDER BY hs_code,reporter_code,partner_code,period,fetched_at DESC,id DESC`, [hsCodes, periods, codes])).rows
      .map(row => ({ ...row, trade_value_usd: row.trade_value_usd === null ? null : Number(row.trade_value_usd) }));
    return { category: category || null, hs_codes: hsCodes, markets, periods, fetched_requests: fetched, errors, ranking: rankMarkets(rows, markets), source: 'UN_COMTRADE' };
  }
}
