import express from 'express';
import {createManagementAuth} from '../phase7/managementAuth.js';
import {requestScope} from '../merchant/scope.js';
import {crmUuid} from './repository.js';
import crypto from 'node:crypto';
import {docFileName} from './quotes.js';
import {renderQuoteHtml,buildQuoteWorkbook} from './quoteDocuments.js';

const SALES_ROLES=Object.freeze(['SALES','MANAGEMENT']);
const FOLLOWUP_APPROVER_ROLES=Object.freeze(['MANAGEMENT','OUTREACH_APPROVER']);
const asyncRoute=handler=>(req,res,next)=>Promise.resolve(handler(req,res,next)).catch(next);

// deals (deals.js, migration 079): deal values, grade, key customers, reminder rules and reports.
// quotes / sellerProfile (quotes.js, sellerProfile.js, migration 083): quotations, proforma invoices and seller details.
export function createCrmRouter({service,env=process.env,managementAuth=null,deals=null,quotes=null,sellerProfile=null}){
  const router=express.Router();
  const auth=managementAuth||createManagementAuth(env);
  const read=[auth.authenticate];
  const salesWrite=[auth.authenticate,auth.requireRoles(...SALES_ROLES)];
  const approve=[auth.authenticate,auth.requireRoles(...FOLLOWUP_APPROVER_ROLES)];

  router.get('/pipeline',...read,asyncRoute(async(req,res)=>res.json(await service.listPipeline(req.query,requestScope(req)))));
  router.post('/opportunities/:id/stage',...salesWrite,asyncRoute(async(req,res)=>res.json(await service.setStage(req.params.id,req.body,req.managementUser,requestScope(req)))));
  router.post('/opportunities/:id/activities',...salesWrite,asyncRoute(async(req,res)=>res.status(201).json(await service.addActivity(req.params.id,req.body,req.managementUser,requestScope(req)))));
  if(deals){
    const actor=req=>req.managementUser?.identity||'workspace';
    router.get('/companies/:id/deal',...read,asyncRoute(async(req,res)=>res.json(await deals.dealView(crmUuid(req.params.id,'company_id'),requestScope(req)))));
    router.put('/companies/:id/deal',...salesWrite,asyncRoute(async(req,res)=>res.json(await deals.saveDeal(crmUuid(req.params.id,'company_id'),req.body||{},actor(req),requestScope(req)))));
    router.get('/key-customers',...read,asyncRoute(async(req,res)=>res.json(await deals.keyCustomers(requestScope(req)))));
    router.get('/reports',...read,asyncRoute(async(req,res)=>res.json(await deals.reports(requestScope(req)))));
    router.get('/reminder-rules',...read,asyncRoute(async(req,res)=>res.json(await deals.rules(requestScope(req)))));
    router.get('/reminder-rules/preview',...read,asyncRoute(async(req,res)=>res.json(await deals.previewReminders(requestScope(req)))));
    router.put('/reminder-rules',...salesWrite,asyncRoute(async(req,res)=>res.json(await deals.saveRules(req.body||{},actor(req),requestScope(req)))));
  }
  if(sellerProfile){
    const actor=req=>req.managementUser?.identity||'workspace';
    router.get('/seller-profile',...read,asyncRoute(async(req,res)=>res.json(await sellerProfile.get(requestScope(req)))));
    router.put('/seller-profile',...salesWrite,asyncRoute(async(req,res)=>res.json(await sellerProfile.save(req.body||{},actor(req),requestScope(req)))));
  }
  if(quotes){
    const actor=req=>req.managementUser?.identity||'workspace';
    const id=req=>crmUuid(req.params.id,'quote_id');
    router.get('/quotes',...read,asyncRoute(async(req,res)=>res.json(await quotes.listAll(requestScope(req),{status:req.query.status||null,doc_type:req.query.doc_type||null,limit:req.query.limit}))));
    router.get('/companies/:id/quotes',...read,asyncRoute(async(req,res)=>res.json(await quotes.list(crmUuid(req.params.id,'company_id'),requestScope(req)))));
    router.post('/companies/:id/quotes',...salesWrite,asyncRoute(async(req,res)=>res.status(201).json(await quotes.createDraft(crmUuid(req.params.id,'company_id'),req.body||{},actor(req),requestScope(req)))));
    router.get('/quotes/:id',...read,asyncRoute(async(req,res)=>res.json(await quotes.get(id(req),requestScope(req)))));
    router.put('/quotes/:id',...salesWrite,asyncRoute(async(req,res)=>res.json(await quotes.updateDraft(id(req),req.body||{},actor(req),requestScope(req)))));
    router.post('/quotes/:id/issue',...salesWrite,asyncRoute(async(req,res)=>res.json(await quotes.issue(id(req),actor(req),requestScope(req)))));
    router.post('/quotes/:id/status',...salesWrite,asyncRoute(async(req,res)=>res.json(await quotes.setStatus(id(req),req.body||{},actor(req),requestScope(req)))));
    router.post('/quotes/:id/revise',...salesWrite,asyncRoute(async(req,res)=>res.status(201).json(await quotes.revise(id(req),actor(req),requestScope(req)))));
    router.post('/quotes/:id/pi',...salesWrite,asyncRoute(async(req,res)=>res.status(201).json(await quotes.toPi(id(req),actor(req),requestScope(req)))));
    // Printable document: standalone HTML with its own strict policy (inline CSS, one nonce script, nothing external).
    router.get('/quotes/:id/print',...read,asyncRoute(async(req,res)=>{
      const quote=await quotes.exportDocument(id(req),'PRINT',actor(req),requestScope(req));
      const nonce=crypto.randomBytes(16).toString('base64');
      res.set({'content-type':'text/html; charset=utf-8','cache-control':'no-store',
        'content-disposition':`inline; filename="${docFileName(quote.label,'html')}"`,
        'content-security-policy':`default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`});
      res.send(renderQuoteHtml(quote,{nonce}));
    }));
    router.get('/quotes/:id/xlsx',...read,asyncRoute(async(req,res)=>{
      const quote=await quotes.exportDocument(id(req),'XLSX',actor(req),requestScope(req));
      res.set({'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','cache-control':'no-store',
        'content-disposition':`attachment; filename="${docFileName(quote.label,'xlsx')}"`});
      res.send(await buildQuoteWorkbook(quote));
    }));
  }
  router.get('/companies/:id/timeline',...read,asyncRoute(async(req,res)=>res.json({items:await service.timeline(req.params.id,req.query,requestScope(req))})));

  router.get('/tasks',...read,asyncRoute(async(req,res)=>res.json(await service.listTasks(req.query,req.managementUser,requestScope(req)))));
  router.post('/tasks',...salesWrite,asyncRoute(async(req,res)=>res.status(201).json(await service.createTask(req.body,req.managementUser,requestScope(req)))));
  router.patch('/tasks/:id',...salesWrite,asyncRoute(async(req,res)=>res.json(await service.updateTask(req.params.id,req.body,req.managementUser,requestScope(req)))));

  router.post('/replies/:classificationId/review',...salesWrite,asyncRoute(async(req,res)=>res.json(await service.reviewReply(req.params.classificationId,req.body,req.managementUser,requestScope(req)))));

  router.get('/followup-drafts',...read,asyncRoute(async(req,res)=>{
    const [items,quota]=await Promise.all([service.listFollowupDrafts(req.query,requestScope(req)),service.followupQuota?service.followupQuota(requestScope(req)).catch(()=>null):null]);
    res.json({items,quota});
  }));
  router.post('/followup-drafts/:id/decision',...approve,asyncRoute(async(req,res)=>res.json(await service.decideFollowupDraft(req.params.id,req.body,req.managementUser,requestScope(req)))));
  return router;
}
