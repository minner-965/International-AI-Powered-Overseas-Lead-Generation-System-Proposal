// Website activity of a prospect's public website (optimization plan, section 6).
// Looks only at public pages the site's robots.txt allows: the home page (Last-Modified header and copyright
// year), the sitemap (<lastmod> dates; product pages counted separately) and one careers page linked from the
// home page (open roles for buying / purchasing). At most MAX_REQUESTS requests per check, every address
// passes the same public-address check as the research crawler (no private networks, size and time limits).
import { load } from 'cheerio';
import { WebsiteReachabilityChecker, robotsAllowsPath } from '../contact/WebsiteReachabilityChecker.js';

export const WEBSITE_RULE_VERSION = 'website_activity_v1';
export const MAX_REQUESTS = 8;
const DAY = 86_400_000;
const PRODUCT_PATH = /\/(products?|shop|store|collections?|catalog(ue)?|items?|p|productos?|produtos?|produits?|produkte?|prodotti|urun(ler)?|new-?arrivals?|novedades|nouveautes)(\/|$|-)/i;
const CAREERS_LINK = /(careers?|jobs?|join[-\s]?us|vacanc|work[-\s]?with[-\s]?us|empleo|trabaja|vagas|carri[eè]res?|stellen|karriere|lavora|kariyer|recrut|وظائف)/i;
// Buying / purchasing roles in the main market languages (en, es, pt, fr, de, it, tr, ar).
const BUYING_ROLE = /\b(buyer|purchasing|procurement|sourcing|merchandiser|category manager|comprador[a]?|compras|acheteu[rs]e?|achats|eink[äa]ufer|einkauf|buyer|acquisti|satın ?alma)\b|مشتريات|مشتري/i;

const toDate = value => { const time = Date.parse(String(value || '').trim()); return Number.isFinite(time) ? new Date(time) : null; };
const latest = dates => dates.filter(Boolean).sort((a, b) => b - a)[0] || null;

/** Sitemap XML -> {urls:[{loc,lastmod}], sitemaps:[loc]} (sitemap index children listed separately). */
export function parseSitemap(xml) {
  const $ = load(String(xml || ''), { xmlMode: true });
  const urls = $('url').map((_, node) => ({ loc: $(node).find('loc').first().text().trim(), lastmod: toDate($(node).find('lastmod').first().text()) })).get().filter(item => item.loc);
  const sitemaps = $('sitemap').map((_, node) => ({ loc: $(node).find('loc').first().text().trim(), lastmod: toDate($(node).find('lastmod').first().text()) })).get().filter(item => item.loc);
  return { urls, sitemaps };
}

/** Sitemap lines from robots.txt. */
export function sitemapsFromRobots(text) {
  return String(text || '').split(/\r?\n/).map(line => line.match(/^\s*sitemap\s*:\s*(\S+)/i)?.[1]).filter(Boolean);
}

/** Highest copyright year on the page ("© 2019-2025", "Copyright 2024"). */
export function copyrightYear(html, now = new Date()) {
  const text = load(String(html || '')).root().text().replace(/\s+/g, ' ');
  const years = [];
  for (const match of text.matchAll(/(?:©|&copy;|\(c\)|copyright)\s*(?:[^0-9]{0,20})((?:19|20)\d{2})(?:\s*[-–—~]\s*((?:19|20)\d{2}))?/gi)) {
    for (const year of [match[1], match[2]]) if (year) years.push(Number(year));
  }
  const max = Math.max(...years.filter(year => year <= now.getUTCFullYear() + 1), 0);
  return max || null;
}

/** Careers page links on the home page, same site only. */
export function careersLinks(html, baseUrl) {
  const $ = load(String(html || ''));
  const base = new URL(baseUrl);
  const out = [];
  $('a[href]').each((_, node) => {
    const label = `${$(node).text()} ${$(node).attr('href')}`;
    if (!CAREERS_LINK.test(label)) return;
    try {
      const url = new URL($(node).attr('href'), base);
      if (url.hostname.replace(/^www\./, '') === base.hostname.replace(/^www\./, '') && !out.includes(url.href)) out.push(url.href);
    } catch {}
  });
  return out.slice(0, 3);
}

/** Short sentence around the first buying-role mention, or null. */
export function buyingRoleText(html) {
  const text = load(String(html || '')).root().text().replace(/\s+/g, ' ');
  const match = BUYING_ROLE.exec(text);
  if (!match) return null;
  return text.slice(Math.max(0, match.index - 80), match.index + 120).trim().slice(0, 300);
}

/**
 * Activity level from the collected facts (pure, exported for tests).
 *   UNREACHABLE  home page did not load
 *   ACTIVE       sitemap shows pages updated in the last 90 days, product pages updated, or hiring for buying roles
 *   RECENT       latest update within a year, or the copyright year is this year or last year
 * The Last-Modified header is weak evidence: caches and CDNs often stamp it with the time they fetched the page,
 * so it can only make a site RECENT (never ACTIVE), and a value from the last 2 days is ignored.
 *   DORMANT      latest update more than two years ago, or copyright three or more years old
 *   QUIET        dates exist but none of the above
 *   UNKNOWN      no date found at all
 */
export function classifyActivity(facts, now = new Date()) {
  if (!facts.reachable) return { level: 'UNREACHABLE', reasons: ['HOME_UNREACHABLE'] };
  const reasons = [];
  const header = facts.last_modified && (now - facts.last_modified) / DAY > 2 ? facts.last_modified : null;
  const sitemapAge = facts.sitemap_latest ? (now - facts.sitemap_latest) / DAY : null;
  const newest = latest([facts.sitemap_latest, header]);
  const age = newest ? (now - newest) / DAY : null;
  const year = now.getUTCFullYear();
  if (facts.hiring) reasons.push('HIRING_BUYING_ROLE');
  if (facts.product_pages_updated_90d > 0) reasons.push('PRODUCT_PAGES_UPDATED');
  if (sitemapAge !== null && sitemapAge <= 90) reasons.push('UPDATED_90D');
  if (reasons.length) return { level: 'ACTIVE', reasons };
  if (age !== null && age <= 365) return { level: 'RECENT', reasons: ['UPDATED_12M'] };
  if (facts.copyright_year && facts.copyright_year >= year - 1) return { level: 'RECENT', reasons: ['COPYRIGHT_CURRENT'] };
  if ((age !== null && age > 730) || (facts.copyright_year && facts.copyright_year <= year - 3)) {
    return { level: 'DORMANT', reasons: [age !== null && age > 730 ? 'NOT_UPDATED_2Y' : 'COPYRIGHT_OLD'] };
  }
  if (age !== null || facts.copyright_year) return { level: 'QUIET', reasons: ['NO_RECENT_UPDATE'] };
  return { level: 'UNKNOWN', reasons: ['NO_DATES'] };
}

export class WebsiteActivityChecker {
  constructor({ checker = null, now = () => new Date(), ...options } = {}) {
    this.checker = checker || new WebsiteReachabilityChecker({ timeoutMs: 10000, maxResponseBytes: 2_000_000, userAgent: 'SIMLeadResearch/1.0', ...options });
    this.now = now;
  }

  async check(website) {
    let home;
    try { home = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`); }
    catch { throw Object.assign(new Error('The company has no valid website address'), { code: 'SIGNAL_WEBSITE_INVALID', status: 422 }); }
    const now = this.now();
    let requests = 0;
    const get = async (url, types) => { requests += 1; return this.checker.fetchPage(url, { robotsAllowed: true, acceptedTypes: types }); };
    const facts = { url: home.href, reachable: false, http_status: null, last_modified: null, sitemap_url: null, sitemap_latest: null,
      pages_updated_90d: null, product_pages_updated_90d: null, copyright_year: null, hiring: false, hiring_url: null, hiring_text: null };

    const robots = await get(`${home.origin}/robots.txt`, ['text/plain', 'text/html']);
    const robotsText = robots.reachable ? robots.html || '' : '';
    const allowed = url => !robotsText || robotsAllowsPath(robotsText, new URL(url).pathname || '/', this.checker.userAgent);

    if (allowed(home.href)) {
      const page = await get(home.href, ['text/html', 'application/xhtml+xml']);
      facts.reachable = Boolean(page.reachable);
      facts.http_status = page.http_status ?? null;
      facts.last_modified = toDate(page.last_modified);
      if (page.reachable) {
        const finalUrl = page.final_url || home.href;
        facts.copyright_year = copyrightYear(page.html, now);
        for (const link of careersLinks(page.html, finalUrl).slice(0, 2)) {
          if (requests >= MAX_REQUESTS || !allowed(link)) continue;
          const careers = await get(link, ['text/html', 'application/xhtml+xml']);
          const text = careers.reachable ? buyingRoleText(careers.html) : null;
          if (text) { facts.hiring = true; facts.hiring_url = careers.final_url || link; facts.hiring_text = text; break; }
        }
      }
    } else {
      facts.reachable = robots.reachable || robots.http_status === 404;
    }

    const sitemapCandidates = [...sitemapsFromRobots(robotsText), `${home.origin}/sitemap.xml`];
    const entries = [];
    for (const candidate of [...new Set(sitemapCandidates)].slice(0, 2)) {
      if (requests >= MAX_REQUESTS) break;
      let url; try { url = new URL(candidate, home.origin); } catch { continue; }
      if (url.hostname.replace(/^www\./, '') !== home.hostname.replace(/^www\./, '') || !allowed(url.href)) continue;
      const result = await get(url.href, ['application/xml', 'text/xml', 'text/plain', 'application/rss+xml']);
      if (!result.reachable || !result.html) continue;
      facts.sitemap_url = url.href;
      const parsed = parseSitemap(result.html);
      entries.push(...parsed.urls);
      // A sitemap index: read the newest child sitemaps (product sitemaps first) within the request budget.
      const children = parsed.sitemaps.sort((a, b) => (PRODUCT_PATH.test(b.loc) - PRODUCT_PATH.test(a.loc)) || ((b.lastmod || 0) - (a.lastmod || 0)));
      for (const child of children) {
        if (requests >= MAX_REQUESTS) break;
        if (child.lastmod) entries.push({ loc: child.loc, lastmod: child.lastmod, index: true });
        let childUrl; try { childUrl = new URL(child.loc); } catch { continue; }
        if (childUrl.hostname.replace(/^www\./, '') !== home.hostname.replace(/^www\./, '') || !allowed(childUrl.href)) continue;
        const sub = await get(childUrl.href, ['application/xml', 'text/xml', 'text/plain']);
        if (sub.reachable && sub.html) entries.push(...parseSitemap(sub.html).urls);
      }
      if (entries.length) break;
    }
    if (entries.length) {
      const since = now - 90 * DAY;
      const future = now.getTime() + 2 * DAY; // ignore dates in the future (bad sitemaps)
      const dated = entries.filter(item => item.lastmod && item.lastmod.getTime() <= future);
      const pages = dated.filter(item => !item.index);
      // Index dates are often the time the index was generated; use them only when no page carries a date.
      facts.sitemap_latest = latest((pages.length ? pages : dated).map(item => item.lastmod));
      facts.pages_updated_90d = pages.filter(item => item.lastmod >= since).length;
      facts.product_pages_updated_90d = pages.filter(item => item.lastmod >= since && PRODUCT_PATH.test(new URL(item.loc, home.origin).pathname)).length;
    }
    const { level, reasons } = classifyActivity(facts, now);
    return { ...facts, activity_level: level, reasons, requests_made: Math.min(requests, 20), rule_version: WEBSITE_RULE_VERSION };
  }
}
