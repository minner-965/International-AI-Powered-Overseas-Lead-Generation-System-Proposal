// UN Comtrade client (free; https://comtrade.un.org/ApiDocs).
//   Without a key: GET https://comtradeapi.un.org/public/v1/preview/C/A/HS  (500 records, 1 period, 1 commodity code)
//   With a free key (header Ocp-Apim-Subscription-Key): GET https://comtradeapi.un.org/data/v1/get/C/A/HS
// Query: reporterCode (comma list), partnerCode (156 = China, 0 = World), cmdCode, flowCode=M (imports), period.
// Record fields used: reporterCode, partnerCode, cmdCode, period/refYear, primaryValue (US$), netWgt (kg).
const BASE = 'https://comtradeapi.un.org';
const fail = (code, message, status = 502) => Object.assign(new Error(message), { code, status });

export function parseComtradeRecords(body) {
  const rows = Array.isArray(body?.data) ? body.data : [];
  return rows.map(row => ({
    reporter_code: Number(row.reporterCode),
    partner_code: Number(row.partnerCode),
    hs_code: String(row.cmdCode || ''),
    period: Number(row.refYear || row.period),
    trade_value_usd: Number.isFinite(Number(row.primaryValue)) ? Number(row.primaryValue) : null,
    net_weight_kg: Number(row.netWgt) > 0 ? Number(row.netWgt) : null
  })).filter(row => row.reporter_code > 0 && Number.isInteger(row.partner_code) && /^\d{4,6}$/.test(row.hs_code) && row.period > 1989);
}

export class ComtradeClient {
  constructor({ fetchImpl = fetch, credentials = null, timeoutMs = 25_000, env = process.env } = {}) {
    this.fetchImpl = fetchImpl; this.credentials = credentials; this.timeoutMs = timeoutMs; this.env = env;
  }

  async key() {
    if (this.credentials) return (await this.credentials.getCredential({ provider: 'comtrade', field: 'api_key' })) || '';
    return String(this.env.COMTRADE_API_KEY || '').trim();
  }

  /** Yearly imports of one HS code by the given reporters from the given partners in one year. */
  async imports({ hsCode, reporterCodes, partnerCodes = [156, 0], period }) {
    const key = await this.key();
    const params = new URLSearchParams({ reporterCode: reporterCodes.join(','), partnerCode: partnerCodes.join(','), cmdCode: hsCode, flowCode: 'M', period: String(period) });
    const url = `${BASE}/${key ? 'data/v1/get' : 'public/v1/preview'}/C/A/HS?${params}`;
    let response;
    try {
      response = await this.fetchImpl(url, { headers: { accept: 'application/json', ...(key ? { 'Ocp-Apim-Subscription-Key': key } : {}) }, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (error) {
      throw fail(error?.name === 'TimeoutError' ? 'COMTRADE_TIMEOUT' : 'COMTRADE_UNREACHABLE', 'UN Comtrade did not answer', 504);
    }
    if (response.status === 401 || response.status === 403) throw fail('COMTRADE_KEY_REJECTED', 'UN Comtrade rejected the key', 502);
    if (response.status === 429) throw fail('COMTRADE_RATE_LIMITED', 'UN Comtrade asks to slow down; try again later', 429);
    if (!response.ok) throw fail('COMTRADE_FAILED', `UN Comtrade answered ${response.status}`, 502);
    let body; try { body = await response.json(); } catch { throw fail('COMTRADE_BAD_RESPONSE', 'UN Comtrade sent an unreadable answer'); }
    return { keyed: Boolean(key), records: parseComtradeRecords(body) };
  }
}
