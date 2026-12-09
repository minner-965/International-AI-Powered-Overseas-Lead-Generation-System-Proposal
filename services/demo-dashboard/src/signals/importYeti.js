// ImportYeti client (US import records from customs bills of lading; paid API, https://docs.importyeti.com).
//   GET https://data.importyeti.com/v1.0/company/search?name=..&page_size=..   free
//   GET https://data.importyeti.com/v1.0/company/{company}                      1 data credit
// The key goes in the IYApiKey header. The response field names below were not checked against a real
// account yet (the documentation site refuses automated reading), so the parser accepts the common
// spellings and reports FIELDS_UNRECOGNIZED instead of guessing when none of them is present.
const BASE = 'https://data.importyeti.com/v1.0';
const fail = (code, message, status = 502) => Object.assign(new Error(message), { code, status });
const pick = (obj, ...keys) => { for (const key of keys) if (obj && obj[key] !== undefined && obj[key] !== null) return obj[key]; return undefined; };
const num = value => { const n = Number(value); return Number.isFinite(n) && n >= 0 ? Math.round(n) : null; };
const day = value => { const t = Date.parse(String(value || '')); return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null; };
const domainOf = value => { try { return new URL(/^https?:/i.test(value) ? value : `https://${value}`).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };
export const normalizeName = value => String(value || '').toLowerCase().replace(/&/g, ' and ').replace(/\b(inc|llc|l\.l\.c|ltd|co|corp|corporation|company|limited)\b\.?/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

function list(body) {
  if (Array.isArray(body)) return body;
  for (const key of ['data', 'results', 'companies', 'items']) {
    const value = body?.[key];
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') { const inner = list(value); if (inner.length) return inner; }
  }
  return [];
}

export function parseSearch(body) {
  return list(body).map(item => {
    const websites = pick(item, 'website', 'websites', 'domain', 'domains');
    return {
      ref: String(pick(item, 'key', 'slug', 'company', 'company_key', 'id') ?? '').trim(),
      name: String(pick(item, 'name', 'company_name', 'title') ?? '').trim(),
      websites: (Array.isArray(websites) ? websites : websites ? [websites] : []).map(String),
      country: String(pick(item, 'country', 'country_code', 'address_country') ?? '').trim() || null
    };
  }).filter(item => item.ref && item.name);
}

/** Choose the search result for a company: same website domain, else a single exact name match. */
export function chooseMatch(results, { name, website }) {
  const domain = domainOf(website || '');
  if (domain) {
    const byDomain = results.filter(item => item.websites.some(site => domainOf(site) === domain));
    if (byDomain.length === 1) return { status: 'MATCHED', match: byDomain[0] };
    if (byDomain.length > 1) return { status: 'AMBIGUOUS', candidates: byDomain };
  }
  const wanted = normalizeName(name);
  const byName = results.filter(item => normalizeName(item.name) === wanted);
  if (byName.length === 1) return { status: 'MATCHED', match: byName[0] };
  if (byName.length > 1) return { status: 'AMBIGUOUS', candidates: byName };
  return { status: 'NOT_FOUND' };
}

export function parseProfile(body, now = new Date()) {
  const root = body?.data && !Array.isArray(body.data) ? body.data : body || {};
  const shipmentsTotal = num(pick(root, 'total_shipments', 'shipments_total', 'shipment_count', 'num_shipments', 'total_shipment_count'));
  const shipments12m = num(pick(root, 'shipments_12m', 'shipments_last_12_months', 'recent_shipments', 'shipments_last_year'));
  const last = day(pick(root, 'last_shipment_date', 'most_recent_shipment', 'latest_shipment_date', 'last_shipment'));
  const first = day(pick(root, 'first_shipment_date', 'earliest_shipment_date', 'first_shipment'));
  const hsRaw = pick(root, 'hs_codes', 'hscodes', 'top_hs_codes', 'products') || [];
  const hsCodes = [...new Set((Array.isArray(hsRaw) ? hsRaw : []).map(item => String(typeof item === 'object' ? pick(item, 'hs_code', 'code', 'hs') ?? '' : item).replace(/\D/g, '')).filter(code => code.length >= 4).map(code => code.slice(0, 6)))].slice(0, 30);
  const partnersRaw = pick(root, 'suppliers', 'trading_partners', 'top_suppliers', 'partners') || [];
  const suppliers = (Array.isArray(partnersRaw) ? partnersRaw : []).map(item => ({
    name: String(pick(item, 'name', 'supplier_name', 'company_name') ?? '').slice(0, 200),
    country: String(pick(item, 'country', 'country_code', 'supplier_country') ?? '').slice(0, 60) || null,
    shipments: num(pick(item, 'shipments', 'shipment_count', 'total_shipments', 'count'))
  })).filter(item => item.name).sort((a, b) => (b.shipments || 0) - (a.shipments || 0)).slice(0, 10);
  const china = suppliers.filter(item => /^(cn|chn|china)$/i.test(String(item.country || '').trim()) || /china/i.test(item.country || ''));
  const recognized = shipmentsTotal !== null || last !== null || hsCodes.length > 0 || suppliers.length > 0;
  return {
    recognized,
    shipments_total: shipmentsTotal,
    shipments_12m: shipments12m,
    first_shipment_on: first,
    last_shipment_on: last,
    china_shipments: china.length ? china.reduce((sum, item) => sum + (item.shipments || 0), 0) : (suppliers.length ? 0 : null),
    top_suppliers: suppliers,
    hs_codes: hsCodes,
    matched_name: String(pick(root, 'name', 'company_name', 'title') ?? '').slice(0, 300) || null,
    matched_website: String([].concat(pick(root, 'website', 'websites', 'domain') ?? [])[0] ?? '').slice(0, 300) || null
  };
}

export class ImportYetiClient {
  constructor({ fetchImpl = fetch, timeoutMs = 20_000 } = {}) { this.fetchImpl = fetchImpl; this.timeoutMs = timeoutMs; }

  async get(path, key) {
    let response;
    try { response = await this.fetchImpl(`${BASE}${path}`, { headers: { accept: 'application/json', IYApiKey: key }, signal: AbortSignal.timeout(this.timeoutMs) }); }
    catch (error) { throw fail(error?.name === 'TimeoutError' ? 'IMPORTYETI_TIMEOUT' : 'IMPORTYETI_UNREACHABLE', 'ImportYeti did not answer', 504); }
    if (response.status === 401 || response.status === 403) throw fail('IMPORTYETI_KEY_REJECTED', 'ImportYeti rejected the key');
    if (response.status === 402) throw fail('IMPORTYETI_NO_CREDITS', 'The ImportYeti account has no data credits left', 402);
    if (response.status === 404) return null;
    if (response.status === 429) throw fail('IMPORTYETI_RATE_LIMITED', 'ImportYeti asks to slow down; try again later', 429);
    if (!response.ok) throw fail('IMPORTYETI_FAILED', `ImportYeti answered ${response.status}`);
    try { return await response.json(); } catch { throw fail('IMPORTYETI_BAD_RESPONSE', 'ImportYeti sent an unreadable answer'); }
  }

  async search(name, key) { return parseSearch(await this.get(`/company/search?${new URLSearchParams({ name: String(name).slice(0, 200), page_size: '10' })}`, key) || []); }
  async profile(ref, key) { const body = await this.get(`/company/${encodeURIComponent(ref)}`, key); return body ? parseProfile(body) : null; }
}
