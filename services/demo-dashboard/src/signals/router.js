// Trade and website signals (migration 085).
//   GET  /api/signals/categories                 categories with their HS codes, the owner's categories and markets
//   GET  /api/signals/companies/:id              latest website and import-record signals, the bonus, what can run
//   POST /api/signals/companies/:id/website      check the website now ({force} to ignore a check from the last 7 days)
//   POST /api/signals/companies/:id/imports      look up US import records (ImportYeti; 1 credit when a match is found)
//   POST /api/signals/websites                   check up to 20 companies' websites
//   POST /api/signals/market-ranking             rank markets by imports of a category from China (UN Comtrade)
import express from 'express';
import { createManagementAuth } from '../phase7/managementAuth.js';
import { requestScope } from '../merchant/scope.js';
import { hsCodesFor, knownCategories } from './hsCategories.js';
import { categoryNames } from '../merchant/referenceNames.js';

const WRITE_ROLES = Object.freeze(['SALES', 'MANAGEMENT']);
const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

export function createSignalsRouter({ service, env = process.env, managementAuth = null }) {
  const router = express.Router();
  const auth = managementAuth || createManagementAuth(env);
  const read = [auth.authenticate];
  const write = [auth.authenticate, auth.requireRoles(...WRITE_ROLES)];
  const actor = req => req.managementUser?.identity || 'workspace';
  const force = req => req.body?.force === true;

  router.get('/categories', ...read, asyncRoute(async (req, res) => {
    const scope = requestScope(req);
    const ownHs = new Set(await service.ownerCategoryHs(scope));
    const categories = knownCategories().map(code => ({ code, ...categoryNames(code), hs_codes: hsCodesFor(code), mine: hsCodesFor(code).some(hs => ownHs.has(hs)) }));
    res.json({ categories, markets: await service.ownerMarkets(scope) });
  }));
  router.get('/companies/:id', ...read, asyncRoute(async (req, res) => res.json(await service.companySignals(requestScope(req), req.params.id))));
  router.post('/companies/:id/website', ...write, asyncRoute(async (req, res) => {
    await service.checkWebsite(requestScope(req), req.params.id, actor(req), { force: force(req) });
    res.json(await service.companySignals(requestScope(req), req.params.id));
  }));
  router.post('/companies/:id/imports', ...write, asyncRoute(async (req, res) => {
    await service.checkImports(requestScope(req), req.params.id, actor(req), { force: force(req) });
    res.json(await service.companySignals(requestScope(req), req.params.id));
  }));
  router.post('/websites', ...write, asyncRoute(async (req, res) => res.json(await service.checkWebsites(requestScope(req), req.body?.company_ids, actor(req), { force: force(req) }))));
  router.post('/market-ranking', ...write, asyncRoute(async (req, res) => {
    res.set('cache-control', 'no-store');
    res.json(await service.marketRanking(requestScope(req), req.body || {}, actor(req)));
  }));
  return router;
}
