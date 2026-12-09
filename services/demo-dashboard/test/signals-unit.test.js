// Trade and website signals (migration 085): pure rules and clients with doubles only (no live website,
// UN Comtrade or ImportYeti call).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { classifyActivity, parseSitemap, sitemapsFromRobots, copyrightYear, careersLinks, buyingRoleText, WebsiteActivityChecker, MAX_REQUESTS } from '../src/signals/websiteActivity.js';
import { parseComtradeRecords, ComtradeClient } from '../src/signals/comtrade.js';
import { parseSearch, chooseMatch, parseProfile, ImportYetiClient } from '../src/signals/importYeti.js';
import { signalBoost, rankMarkets } from '../src/signals/service.js';
import { hsCodesFor, normalizeHsCodes, hsMatches } from '../src/signals/hsCategories.js';
import { comtradeCode, COMTRADE_CHINA } from '../src/signals/comtradeReporters.js';
import { merchantRouteAllowed } from '../src/merchant/auth.js';
import { MERCHANT_PROVIDER_KEYS, providerOf } from '../src/credentials/providerCatalog.js';
import { testRequest } from '../src/credentials/providerTester.js';

const NOW = new Date('2026-12-09T00:00:00Z');
const daysAgo = n => new Date(NOW.getTime() - n * 86_400_000);

test('website activity levels: active, recent, quiet, dormant, unknown, unreachable', () => {
  assert.equal(classifyActivity({ reachable: false }, NOW).level, 'UNREACHABLE');
  assert.equal(classifyActivity({ reachable: true, sitemap_latest: daysAgo(10) }, NOW).level, 'ACTIVE');
  assert.equal(classifyActivity({ reachable: true, product_pages_updated_90d: 3, sitemap_latest: daysAgo(10) }, NOW).reasons.includes('PRODUCT_PAGES_UPDATED'), true);
  assert.deepEqual(classifyActivity({ reachable: true, hiring: true }, NOW), { level: 'ACTIVE', reasons: ['HIRING_BUYING_ROLE'] });
  assert.equal(classifyActivity({ reachable: true, last_modified: daysAgo(200) }, NOW).level, 'RECENT');
  assert.equal(classifyActivity({ reachable: true, last_modified: daysAgo(30) }, NOW).level, 'RECENT', 'a header alone is never ACTIVE');
  assert.equal(classifyActivity({ reachable: true, last_modified: daysAgo(0.5) }, NOW).level, 'UNKNOWN', 'a header stamped by a cache is ignored');
  assert.equal(classifyActivity({ reachable: true, copyright_year: 2025 }, NOW).level, 'RECENT');
  assert.equal(classifyActivity({ reachable: true, sitemap_latest: daysAgo(500) }, NOW).level, 'QUIET');
  assert.equal(classifyActivity({ reachable: true, sitemap_latest: daysAgo(900) }, NOW).level, 'DORMANT');
  assert.equal(classifyActivity({ reachable: true, copyright_year: 2021 }, NOW).level, 'DORMANT');
  assert.equal(classifyActivity({ reachable: true }, NOW).level, 'UNKNOWN');
});

test('page readers: sitemap, robots sitemap lines, copyright year, careers links, buying roles', () => {
  const map = parseSitemap('<urlset><url><loc>https://a.example/products/x</loc><lastmod>2026-11-01</lastmod></url><url><loc>https://a.example/about</loc></url></urlset>');
  assert.equal(map.urls.length, 2);
  assert.equal(map.urls[0].lastmod.toISOString().slice(0, 10), '2026-11-01');
  assert.equal(map.urls[1].lastmod, null);
  assert.deepEqual(parseSitemap('<sitemapindex><sitemap><loc>https://a.example/s1.xml</loc></sitemap></sitemapindex>').sitemaps.map(item => item.loc), ['https://a.example/s1.xml']);
  assert.deepEqual(sitemapsFromRobots('User-agent: *\nDisallow: /cart\nSitemap: https://a.example/sitemap_index.xml'), ['https://a.example/sitemap_index.xml']);
  assert.equal(copyrightYear('<footer>© 2019–2025 Alpha LLC</footer>', NOW), 2025);
  assert.equal(copyrightYear('<footer>Copyright 2023 Alpha</footer>', NOW), 2023);
  assert.equal(copyrightYear('<p>Founded 1998</p>', NOW), null);
  assert.deepEqual(careersLinks('<a href="/careers">Careers</a><a href="https://other.example/jobs">Jobs</a><a href="/about">About</a>', 'https://www.a.example/'), ['https://www.a.example/careers']);
  assert.match(buyingRoleText('<h2>Open roles</h2><p>Senior Buyer – Womenswear, Dubai</p>'), /Senior Buyer/);
  assert.match(buyingRoleText('<p>Buscamos Comprador de moda</p>'), /Comprador/);
  assert.equal(buyingRoleText('<p>Software engineer</p>'), null);
});

test('website checker: robots, home, careers and sitemap within the request budget; disallowed pages are skipped', async () => {
  const calls = [];
  const pages = {
    'https://shop.example/robots.txt': { reachable: true, html: 'User-agent: *\nDisallow: /private\nSitemap: https://shop.example/sitemap_index.xml' },
    'https://shop.example/': { reachable: true, http_status: 200, html: '<footer>© 2026 Shop</footer><a href="/careers">Careers</a><a href="/private/jobs">Jobs</a>', last_modified: null },
    'https://shop.example/careers': { reachable: true, html: '<p>We are hiring a Purchasing Manager</p>' },
    'https://shop.example/sitemap_index.xml': { reachable: true, html: '<sitemapindex><sitemap><loc>https://shop.example/sitemap_products.xml</loc><lastmod>2026-12-01</lastmod></sitemap></sitemapindex>' },
    'https://shop.example/sitemap_products.xml': { reachable: true, html: `<urlset>${[5, 20, 40, 400].map((d, i) => `<url><loc>https://shop.example/products/p${i}</loc><lastmod>${daysAgo(d).toISOString()}</lastmod></url>`).join('')}<url><loc>https://shop.example/blog/x</loc><lastmod>${daysAgo(3).toISOString()}</lastmod></url></urlset>` }
  };
  const fake = { userAgent: 'SIMLeadResearch/1.0', fetchPage: async url => { calls.push(url); return pages[url] || { reachable: false, http_status: 404 }; } };
  const result = await new WebsiteActivityChecker({ checker: fake, now: () => NOW }).check('shop.example');
  assert.ok(!calls.some(url => url.includes('/private')), 'robots.txt Disallow respected');
  assert.ok(calls.length <= MAX_REQUESTS);
  assert.equal(result.activity_level, 'ACTIVE');
  assert.equal(result.hiring, true);
  assert.equal(result.copyright_year, 2026);
  assert.equal(result.pages_updated_90d, 4);
  assert.equal(result.product_pages_updated_90d, 3);
  assert.equal(result.sitemap_url, 'https://shop.example/sitemap_index.xml');
  const down = await new WebsiteActivityChecker({ checker: { userAgent: 'x', fetchPage: async () => ({ reachable: false, http_status: null }) }, now: () => NOW }).check('https://gone.example');
  assert.equal(down.activity_level, 'UNREACHABLE');
  await assert.rejects(new WebsiteActivityChecker({ checker: fake }).check('http://'), { code: 'SIGNAL_WEBSITE_INVALID' });
});

test('UN Comtrade: records parsed, public endpoint without a key, data endpoint with the key header', async () => {
  const body = { data: [
    { reporterCode: 784, partnerCode: 156, cmdCode: '620442', refYear: 2025, primaryValue: 1200.5, netWgt: 30 },
    { reporterCode: 784, partnerCode: 0, cmdCode: '620442', period: '2025', primaryValue: 5000, netWgt: 0 },
    { reporterCode: 0, partnerCode: 0, cmdCode: 'TOTAL', refYear: 2025, primaryValue: 1 }
  ] };
  assert.deepEqual(parseComtradeRecords(body), [
    { reporter_code: 784, partner_code: 156, hs_code: '620442', period: 2025, trade_value_usd: 1200.5, net_weight_kg: 30 },
    { reporter_code: 784, partner_code: 0, hs_code: '620442', period: 2025, trade_value_usd: 5000, net_weight_kg: null }
  ]);
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url, headers: init.headers }); return new Response(JSON.stringify(body), { status: 200 }); };
  await new ComtradeClient({ fetchImpl, env: {} }).imports({ hsCode: '620442', reporterCodes: [784, 484], period: 2025 });
  assert.match(seen[0].url, /^https:\/\/comtradeapi\.un\.org\/public\/v1\/preview\/C\/A\/HS\?/);
  assert.match(seen[0].url, /reporterCode=784%2C484/);
  assert.match(seen[0].url, /partnerCode=156%2C0/);
  assert.match(seen[0].url, /flowCode=M/);
  assert.equal(seen[0].headers['Ocp-Apim-Subscription-Key'], undefined);
  const credentials = { getCredential: async () => 'free-key-123' };
  await new ComtradeClient({ fetchImpl, credentials }).imports({ hsCode: '6204', reporterCodes: [784], period: 2024 });
  assert.match(seen[1].url, /\/data\/v1\/get\/C\/A\/HS\?/);
  assert.equal(seen[1].headers['Ocp-Apim-Subscription-Key'], 'free-key-123');
  const limited = new ComtradeClient({ fetchImpl: async () => new Response('', { status: 429 }), env: {} });
  await assert.rejects(limited.imports({ hsCode: '6204', reporterCodes: [784], period: 2024 }), { code: 'COMTRADE_RATE_LIMITED' });
});

test('ImportYeti: search parsed, match by website domain or a single exact name, profile fields, key header', async () => {
  const results = parseSearch({ data: [
    { key: 'alpha-imports', name: 'Alpha Imports LLC', website: 'https://www.alpha.example' },
    { key: 'alpha-imports-2', name: 'Alpha Imports Inc', website: 'alpha-other.example' },
    { key: 'beta', name: 'Beta Trading Co' }
  ] });
  assert.equal(results.length, 3);
  assert.equal(chooseMatch(results, { name: 'Alpha Imports', website: 'alpha.example' }).match.ref, 'alpha-imports');
  assert.equal(chooseMatch(results, { name: 'Alpha Imports', website: '' }).status, 'AMBIGUOUS');
  assert.equal(chooseMatch(results, { name: 'Beta Trading Company', website: '' }).match.ref, 'beta');
  assert.equal(chooseMatch(results, { name: 'Gamma', website: 'gamma.example' }).status, 'NOT_FOUND');
  const profile = parseProfile({ data: { name: 'Alpha Imports LLC', total_shipments: 120, last_shipment_date: '2026-10-02', hs_codes: [{ code: '6204.42' }, '610443'],
    suppliers: [{ name: 'Ningbo Garments', country: 'China', shipments: 40 }, { name: 'Dhaka Knit', country: 'Bangladesh', shipments: 60 }] } });
  assert.equal(profile.recognized, true);
  assert.equal(profile.shipments_total, 120);
  assert.equal(profile.last_shipment_on, '2026-10-02');
  assert.deepEqual(profile.hs_codes, ['620442', '610443']);
  assert.equal(profile.top_suppliers[0].name, 'Dhaka Knit');
  assert.equal(profile.china_shipments, 40);
  assert.equal(parseProfile({ something: 'else' }).recognized, false);
  const seen = [];
  const client = new ImportYetiClient({ fetchImpl: async (url, init) => { seen.push({ url, init }); return new Response(JSON.stringify({ data: [] }), { status: 200 }); } });
  await client.search('Alpha & Sons', 'iy-key');
  assert.match(seen[0].url, /^https:\/\/data\.importyeti\.com\/v1\.0\/company\/search\?name=Alpha\+%26\+Sons&page_size=10$/);
  assert.equal(seen[0].init.headers.IYApiKey, 'iy-key');
  const noCredits = new ImportYetiClient({ fetchImpl: async () => new Response('{}', { status: 402 }) });
  await assert.rejects(noCredits.profile('x', 'k'), { code: 'IMPORTYETI_NO_CREDITS' });
});

test('signal bonus only adds points (max 20); a dormant site is a note, not a deduction', () => {
  assert.deepEqual(signalBoost({}, NOW), { points: 0, reasons: [], notes: [] });
  const full = signalBoost({ imports: { status: 'MATCHED', shipments_12m: 3, category_match: true, china_shipments: 5 }, website: { activity_level: 'ACTIVE', hiring: true } }, NOW);
  assert.equal(full.points, 20);
  assert.deepEqual(full.reasons, ['IMPORTS_RECENT', 'IMPORTS_CATEGORY', 'IMPORTS_FROM_CHINA', 'WEBSITE_ACTIVE', 'HIRING_BUYING_ROLE']);
  assert.equal(signalBoost({ imports: { status: 'MATCHED', shipments_total: 9, last_shipment_on: '2023-01-01' } }, NOW).points, 4);
  const dormant = signalBoost({ website: { activity_level: 'DORMANT' }, imports: { status: 'NOT_FOUND' } }, NOW);
  assert.equal(dormant.points, 0);
  assert.deepEqual(dormant.notes, ['WEBSITE_DORMANT']);
});

test('market ranking: latest year with data, China share, growth, markets without data last', () => {
  const rows = [
    { reporter_iso: 'AE', partner_code: 156, period: 2025, trade_value_usd: 600 }, { reporter_iso: 'AE', partner_code: 0, period: 2025, trade_value_usd: 1000 },
    { reporter_iso: 'AE', partner_code: 156, period: 2024, trade_value_usd: 500 },
    { reporter_iso: 'MX', partner_code: 156, period: 2025, trade_value_usd: null }, { reporter_iso: 'MX', partner_code: 156, period: 2024, trade_value_usd: 900 },
    { reporter_iso: 'MX', partner_code: 0, period: 2024, trade_value_usd: 3000 }
  ];
  const ranking = rankMarkets(rows, ['AE', 'MX', 'BR']);
  assert.deepEqual(ranking.map(row => [row.market, row.rank, row.year]), [['MX', 1, 2024], ['AE', 2, 2025], ['BR', null, null]]);
  assert.equal(ranking[1].china_share, 60);
  assert.equal(ranking[1].growth, 20);
  assert.equal(ranking[0].china_share, 30);
});

test('HS codes: category map, input cleanup, prefix match; Comtrade codes for markets', () => {
  assert.ok(hsCodesFor('dresses').includes('620442'));
  assert.deepEqual(hsCodesFor('UNKNOWN_THING'), []);
  assert.deepEqual(normalizeHsCodes('6204.42, 610443；6204.42'), ['620442', '610443']);
  assert.throws(() => normalizeHsCodes('62'), { code: 'SIGNAL_HS_INVALID' });
  assert.ok(hsMatches('620442', ['6204']));
  assert.ok(hsMatches('6204', ['620442']));
  assert.ok(!hsMatches('9503', ['6204']));
  assert.equal(comtradeCode('ae'), 784);
  assert.equal(comtradeCode('US'), 842);
  assert.equal(comtradeCode('CN'), COMTRADE_CHINA);
  assert.equal(comtradeCode('XX'), null);
});

test('merchant routes, provider catalog and key test requests include the signals', () => {
  for (const [method, path] of [['GET', '/api/signals/categories'], ['GET', '/api/signals/companies/0b6f3a5e-1111-4222-8333-944445555666'],
    ['POST', '/api/signals/companies/0b6f3a5e-1111-4222-8333-944445555666/website'], ['POST', '/api/signals/companies/0b6f3a5e-1111-4222-8333-944445555666/imports'],
    ['POST', '/api/signals/websites'], ['POST', '/api/signals/market-ranking'], ['PUT', '/api/merchant/provider-credentials/importyeti']]) assert.ok(merchantRouteAllowed(method, path), `${method} ${path}`);
  assert.ok(!merchantRouteAllowed('PUT', '/api/merchant/provider-credentials/comtrade'), 'Comtrade key is SIM only');
  assert.ok(MERCHANT_PROVIDER_KEYS.includes('importyeti'));
  assert.equal(providerOf('comtrade').scope, 'SIM');
  assert.equal(testRequest('importyeti', { api_key: 'k' }).init.headers.IYApiKey, 'k');
  assert.equal(testRequest('comtrade', {}), null);
  assert.match(testRequest('comtrade', { api_key: 'k' }).url, /data\/v1\/get/);
});

test('UI: signals card, market ranking and their mounts', async () => {
  const { signalsCardMarkup, REASONS } = await import('../public/ui/v4/company-signals.js');
  const { rankingMarkup, usd } = await import('../public/ui/v4/market-ranking.js');
  const html = signalsCardMarkup({ website: { activity_level: 'DORMANT', checked_at: '2026-12-01', copyright_year: 2019, reasons: [] }, imports: null,
    boost: { points: 0, reasons: [], notes: ['WEBSITE_DORMANT'] }, can: { website: true, imports: { available: false, reason: 'US_ONLY' } } });
  assert.match(html, /客户信号/);
  assert.match(html, /长期未更新/);
  assert.match(html, /只覆盖美国公司/);
  assert.match(html, /data-signal-run="website"/);
  assert.doesNotMatch(html, /data-signal-run="imports"/);
  for (const button of html.match(/<button[^>]*>/g)) assert.match(button, /data-tip=/);
  assert.ok(Object.values(REASONS).every(([zh, en]) => zh && en));
  const table = rankingMarkup({ hs_codes: ['620442'], errors: [], ranking: [{ market: 'AE', rank: 1, year: 2025, from_china_usd: 12_300_000, total_usd: 20_000_000, china_share: 61.5, growth: -3.2 }] });
  assert.match(table, /US\$ 12\.3M/);
  assert.match(table, /61\.5%/);
  assert.match(table, /-3\.2%/);
  assert.equal(usd(null), '—');
  const index = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.equal((index.match(/id="market-ranking-root"/g) || []).length, 2);
  assert.match(index, /\/ui\/v4\/market-ranking\.js/);
  const deal = await readFile(new URL('../public/ui/v4/deal-card.js', import.meta.url), 'utf8');
  assert.match(deal, /mountCompanySignals\(host, companyId\)/);
});
