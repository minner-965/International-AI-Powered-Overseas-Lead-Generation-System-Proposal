// Trade and website signals (migration 085) against a throwaway PostgreSQL database, over real HTTP.
// Website, UN Comtrade and ImportYeti are doubles: zero live calls.
//   CRM_PIPELINE_TEST_ADMIN_URL=postgresql://postgres@127.0.0.1:55432/postgres
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdir, readFile } from 'node:fs/promises';
import express from 'express';
import pg from 'pg';
import { SignalService } from '../src/signals/service.js';
import { MerchantService } from '../src/merchant/MerchantService.js';
import { createSignalsRouter } from '../src/signals/router.js';
import { SIM_FIRST_TOUCH_CANDIDATES_SQL } from '../src/outreach/firstTouchCandidates.js';
import { verifyTradeWebsiteSignalsMigration } from '../src/phase7/migrationRunner.js';

const adminUrl = process.env.CRM_PIPELINE_TEST_ADMIN_URL || process.env.MERCHANT_TEST_ADMIN_URL || '';
const migrations = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../database/migrations');
const NOW = new Date('2026-12-09T08:00:00Z');

async function withDatabase(run) {
  const name = `signals_it_${crypto.randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl }); await admin.connect();
  try { await admin.query(`CREATE DATABASE ${name}`); } finally { await admin.end(); }
  const url = new URL(adminUrl); url.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: url.toString(), max: 6 });
  // The forced DROP at cleanup can reach a client that is still closing; that notice is not a test failure.
  pool.on('error', () => {});
  try {
    for (const file of (await readdir(migrations)).filter(file => /^\d{3}_.*\.sql$/.test(file)).sort()) await pool.query(await readFile(path.join(migrations, file), 'utf8'));
    return await run(pool);
  } finally {
    await pool.end();
    const cleanup = new pg.Client({ connectionString: adminUrl }); await cleanup.connect();
    try { await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); } finally { await cleanup.end(); }
  }
}

async function merchant(pool, label) {
  const service = new MerchantService({ pool, env: { AUTH_REQUIRED: 'true' } });
  return (await service.createMerchant({ company_name: label, contact_name: 'Contact', login_email: `${label.toLowerCase()}@${label.toLowerCase()}.example` }, 'test')).merchant.id;
}

test('signals: migration 085, website and import checks per owner, reuse, limits, market ranking cache, first-touch order', { skip: !adminUrl }, async () => {
  await withDatabase(async pool => {
    const client = await pool.connect();
    try { assert.deepEqual(await verifyTradeWebsiteSignalsMigration(client), { trade_website_signals: true }); } finally { client.release(); }

    const company = async (name, domain, country, merchantId = null) => {
      const id = (await pool.query(`INSERT INTO leadgen.companies(company_name,normalized_domain,country_code,website_url) VALUES($1,$2,$3,$4) RETURNING id`, [name, domain, country, `https://${domain}`])).rows[0].id;
      if (merchantId) await pool.query(`INSERT INTO leadgen.merchant_companies(merchant_id,company_id,source,assigned_by) VALUES($1,$2,'ADMIN','t')`, [merchantId, id]);
      return id;
    };
    const alpha = await merchant(pool, 'Alpha');
    const beta = await merchant(pool, 'Beta');
    const usBuyer = await company('Alpha Imports LLC', 'alpha-imports.example', 'US', alpha);
    const aeBuyer = await company('Gulf Fashion', 'gulf.example', 'AE', alpha);
    const betaOnly = await company('Beta Only', 'beta-only.example', 'AE', beta);

    // Doubles.
    let websiteCalls = 0;
    const website = { check: async url => { websiteCalls += 1; return { url, reachable: true, http_status: 200, last_modified: null, sitemap_url: `${url}/sitemap.xml`, sitemap_latest: new Date('2026-11-20T00:00:00Z'),
      pages_updated_90d: 12, product_pages_updated_90d: 4, copyright_year: 2026, hiring: false, hiring_url: null, hiring_text: null, activity_level: 'ACTIVE', reasons: ['UPDATED_90D'], requests_made: 5, rule_version: 'website_activity_v1' }; } };
    const iyCalls = [];
    const importYeti = {
      search: async (name, key) => { iyCalls.push(['search', name, key]); return [{ ref: 'alpha-imports', name: 'Alpha Imports LLC', websites: ['alpha-imports.example'] }]; },
      profile: async (ref, key) => { iyCalls.push(['profile', ref, key]); return { recognized: true, shipments_total: 48, shipments_12m: 9, first_shipment_on: '2019-03-01', last_shipment_on: '2026-10-15', china_shipments: 30,
        top_suppliers: [{ name: 'Ningbo Garments', country: 'China', shipments: 30 }], hs_codes: ['620442'], matched_name: 'Alpha Imports LLC', matched_website: 'alpha-imports.example' }; }
    };
    const comtradeCalls = [];
    const comtrade = { imports: async ({ hsCode, reporterCodes, period }) => {
      comtradeCalls.push([hsCode, reporterCodes.join(','), period]);
      const records = [];
      for (const code of reporterCodes) {
        if (code === 76) continue; // Brazil has not reported
        const base = code === 784 ? 1000 : 400;
        records.push({ reporter_code: code, partner_code: 156, hs_code: hsCode, period, trade_value_usd: base + (period - 2023) * 100, net_weight_kg: null });
        records.push({ reporter_code: code, partner_code: 0, hs_code: hsCode, period, trade_value_usd: base * 2, net_weight_kg: null });
      }
      return { keyed: false, records };
    } };
    const keys = { SIM: null, [alpha]: null };
    const credentials = { resolveProvider: async ({ merchantId }) => {
      if (merchantId && keys[merchantId]) return { configured: true, source: 'MERCHANT', values: { api_key: keys[merchantId] } };
      return keys.SIM ? { configured: true, source: 'SIM', values: { api_key: keys.SIM } } : { configured: false, source: 'NONE', values: {} };
    } };
    const service = new SignalService({ pool, credentials, website, importYeti, comtrade, env: { SIGNAL_WEBSITE_DAILY_LIMIT: '3' }, now: () => NOW });

    // HTTP: a fake management auth that reads the scope from a header.
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => { const m = req.get('x-merchant'); req.workspaceScope = m ? { admin: false, merchantId: m, restrict: true } : undefined; next(); });
    const auth = { authenticate: (req, _res, next) => { req.managementUser = { identity: req.get('x-merchant') ? 'anna@alpha.example' : 'simon' }; next(); }, requireRoles: () => (_req, _res, next) => next() };
    app.use('/api/signals', createSignalsRouter({ service, managementAuth: auth }));
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ code: error.code, error: error.message }));
    const server = app.listen(0); await new Promise(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, merchantId = null) => {
      const response = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(merchantId ? { 'x-merchant': merchantId } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    try {
      // Merchant isolation: Alpha cannot read or check Beta's company.
      assert.equal((await call('GET', `/api/signals/companies/${betaOnly}`, undefined, alpha)).status, 404);
      assert.equal((await call('POST', `/api/signals/companies/${betaOnly}/website`, {}, alpha)).status, 404);

      // Website: stored with the merchant as owner, reused within 7 days, force re-checks, daily limit 3.
      let res = await call('POST', `/api/signals/companies/${aeBuyer}/website`, {}, alpha);
      assert.equal(res.status, 200);
      assert.equal(res.body.website.activity_level, 'ACTIVE');
      assert.deepEqual(res.body.boost, { points: 5, reasons: ['WEBSITE_ACTIVE'], notes: [] });
      assert.equal((await pool.query('SELECT merchant_id FROM leadgen.company_website_signals WHERE company_id=$1', [aeBuyer])).rows[0].merchant_id, alpha);
      await call('POST', `/api/signals/companies/${aeBuyer}/website`, {}, alpha);
      assert.equal(websiteCalls, 1, 'reused');
      await call('POST', `/api/signals/companies/${aeBuyer}/website`, { force: true }, alpha);
      assert.equal(websiteCalls, 2);
      const many = await call('POST', '/api/signals/websites', { company_ids: [usBuyer, aeBuyer, betaOnly], force: true }, alpha);
      assert.equal(many.status, 200);
      const byId = Object.fromEntries(many.body.results.map(item => [item.company_id, item]));
      assert.equal(byId[betaOnly].code, 'COMPANY_NOT_FOUND');
      assert.equal([byId[usBuyer], byId[aeBuyer]].filter(item => item.code === 'SIGNAL_DAILY_LIMIT').length, 1, 'the third check of the day hits the limit of 3');
      assert.equal((await call('POST', '/api/signals/websites', { company_ids: Array.from({ length: 21 }, () => crypto.randomUUID()) })).body.code, 'SIGNAL_TOO_MANY');

      // Import records: US only, key required, a merchant needs its own key (SIM key not shared by default).
      assert.equal((await call('POST', `/api/signals/companies/${aeBuyer}/imports`, {}, alpha)).body.code, 'SIGNAL_IMPORTS_US_ONLY');
      assert.equal((await call('POST', `/api/signals/companies/${usBuyer}/imports`, {})).body.code, 'SIGNAL_IMPORTYETI_NOT_CONFIGURED');
      keys.SIM = 'sim-iy-key';
      const view = await call('GET', `/api/signals/companies/${usBuyer}`, undefined, alpha);
      assert.deepEqual(view.body.can.imports, { available: false, reason: 'OWN_KEY_NEEDED' });
      assert.equal((await call('POST', `/api/signals/companies/${usBuyer}/imports`, {}, alpha)).body.code, 'SIGNAL_IMPORTYETI_OWN_KEY');
      keys[alpha] = 'alpha-iy-key';
      res = await call('POST', `/api/signals/companies/${usBuyer}/imports`, {}, alpha);
      assert.equal(res.status, 200);
      assert.equal(res.body.imports.status, 'MATCHED');
      assert.equal(res.body.imports.key_source, 'MERCHANT');
      assert.equal(res.body.imports.credits_used, 1);
      assert.equal(res.body.imports.shipments_total, 48);
      assert.deepEqual(iyCalls.map(item => item[2]), ['alpha-iy-key', 'alpha-iy-key'], "the merchant's own key was used");
      // Within 30 days SIM sees the same fact without spending a credit.
      res = await call('POST', `/api/signals/companies/${usBuyer}/imports`, {});
      assert.equal(iyCalls.length, 2);
      assert.equal(res.body.imports.merchant_id, alpha);

      // Append-only history.
      await assert.rejects(pool.query('UPDATE leadgen.company_import_signals SET shipments_total=1'), /HISTORY_APPEND_ONLY/);
      await assert.rejects(pool.query('DELETE FROM leadgen.company_website_signals'), /HISTORY_APPEND_ONLY/);

      // Market ranking: fetch and store, "no figure" rows for Brazil, second run reuses the stored figures.
      res = await call('POST', '/api/signals/market-ranking', { hs_codes: '620442', markets: ['AE', 'MX', 'BR', 'CN'] });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.markets, ['AE', 'MX', 'BR'], 'China itself is left out');
      assert.equal(comtradeCalls.length, 3, 'one request per year');
      assert.deepEqual(res.body.ranking.map(row => [row.market, row.rank, row.year]), [['AE', 1, 2025], ['MX', 2, 2025], ['BR', null, null]]);
      assert.equal(res.body.ranking[0].from_china_usd, 1200);
      assert.equal(res.body.ranking[0].growth, 9.1);
      assert.equal((await pool.query("SELECT count(*)::int n FROM leadgen.trade_market_stats WHERE reporter_iso='BR' AND trade_value_usd IS NULL")).rows[0].n, 6);
      await call('POST', '/api/signals/market-ranking', { hs_codes: '620442', markets: ['AE', 'MX', 'BR'] });
      assert.equal(comtradeCalls.length, 3, 'stored figures reused for 30 days');
      assert.equal((await call('POST', '/api/signals/market-ranking', { hs_codes: '62' })).body.code, 'SIGNAL_HS_INVALID');
      assert.equal((await call('POST', '/api/signals/market-ranking', { category: 'NOPE' })).body.code, 'SIGNAL_HS_REQUIRED');

      // Categories endpoint lists HS codes per category.
      const cats = await call('GET', '/api/signals/categories');
      assert.ok(cats.body.categories.find(item => item.code === 'DRESSES').hs_codes.includes('620442'));

      // The first-touch order query still runs with the new ordering terms.
      await pool.query(SIM_FIRST_TOUCH_CANDIDATES_SQL, [['PRECISION'], 10]);
    } finally { server.close(); }
  });
});
