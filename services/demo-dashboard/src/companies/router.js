// Routes for manual companies (B1) and first-touch test sends (B2). Mounted after the workspace
// gate, so req.workspaceScope / req.workspaceUser are set; merchants reach only the paths the
// coordinator adds to MERCHANT_ROUTES (see report). Every rule is enforced in the services.
import express from 'express';
import {requestScope} from '../merchant/scope.js';
import {actorOf} from './common.js';
import {CARD_MAX_BYTES,CARD_TYPES,CardScanService,imageFromBase64} from './cardScan.js';

const asyncRoute=handler=>(req,res,next)=>Promise.resolve(handler(req,res,next)).catch(next);

// imports (importWizard.js): spreadsheet import of companies through the same create rules.
// cardScan (cardScan.js): business-card OCR; one service (one OCR worker) per router.
export function createManualCompanyRouter({companies,firstTouch,testSends,imports=null,
  cardScan=new CardScanService({audit:(event,fields)=>console.log(JSON.stringify({event,at:new Date().toISOString(),...fields}))})}){
  const router=express.Router();
  const scope=req=>requestScope(req);
  if(cardScan){
    // Raw image body on this route only (JSON {image_base64, market_code} also works through the
    // global JSON parser). The image stays in memory for the OCR call and is never stored.
    const rawImage=express.raw({type:[...CARD_TYPES,'application/octet-stream'],limit:CARD_MAX_BYTES});
    const readImage=(req,res,next)=>rawImage(req,res,error=>{
      if(!error)return next();
      const tooLarge=error.type==='entity.too.large'||error.status===413;
      res.status(tooLarge?413:400).json({error:tooLarge?'The photo is larger than 8 MB':'The photo could not be read',code:tooLarge?'CARD_IMAGE_TOO_LARGE':'CARD_IMAGE_UNREADABLE'});
    });
    router.post('/api/manual-companies/card-scan',readImage,async(req,res)=>{
      res.set('cache-control','no-store');
      try{
        const image=Buffer.isBuffer(req.body)?req.body:imageFromBase64(req.body?.image_base64);
        const market=String((Buffer.isBuffer(req.body)?req.query.market_code:req.body?.market_code)||'').trim();
        const merchantId=requestScope(req)?.merchantId||null;
        res.json(await cardScan.scan(image,{userKey:req.workspaceUser?.id||actorOf(req),defaultCountry:market||null,merchantId}));
      }catch(error){
        const status=Number(error?.status)>=400&&Number(error?.status)<600?Number(error.status):500;
        if(error?.details?.retry_after_seconds)res.set('retry-after',String(error.details.retry_after_seconds));
        res.status(status).json(status===500?{error:'Card scan failed',code:'CARD_SCAN_FAILED'}:{error:error.message,code:error.code,details:error.details});
      }
    });
  }
  if(imports){
    router.post('/api/manual-companies/import/preview',asyncRoute(async(req,res)=>res.json(await imports.preview(req.body||{},scope(req)))));
    router.post('/api/manual-companies/import/check',asyncRoute(async(req,res)=>res.json(await imports.check(req.body||{},scope(req)))));
    router.post('/api/manual-companies/import/commit',asyncRoute(async(req,res)=>res.json(await imports.commit(req.body||{},actorOf(req),scope(req)))));
    router.get('/api/manual-companies/import/runs',asyncRoute(async(req,res)=>res.json(await imports.runs(scope(req)))));
    // Spreadsheet of the companies this account can see; the same column titles import again (fill-in by 编号 / ID).
    router.get('/api/manual-companies/export',asyncRoute(async(req,res)=>{
      const file=await imports.exportWorkbook(scope(req));
      res.set({'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition':`attachment; filename="${file.file_name}"`,'cache-control':'no-store','x-row-count':String(file.count)});
      res.send(file.buffer);
    }));
  }

  router.get('/api/manual-companies/options',asyncRoute(async(req,res)=>res.json(await companies.options(scope(req)))));
  router.get('/api/manual-companies',asyncRoute(async(req,res)=>res.json(await companies.list(req.query,scope(req)))));
  router.post('/api/manual-companies',asyncRoute(async(req,res)=>res.status(201).json(await companies.create(req.body||{},actorOf(req),scope(req)))));
  router.get('/api/manual-companies/first-touch-drafts',asyncRoute(async(req,res)=>res.json(await firstTouch.listDrafts(req.query,scope(req)))));
  router.post('/api/manual-companies/first-touch-drafts/:id/decision',asyncRoute(async(req,res)=>res.json(await firstTouch.decide(req.params.id,req.body||{},actorOf(req),scope(req)))));
  router.get('/api/manual-companies/:id',asyncRoute(async(req,res)=>res.json(await companies.get(req.params.id,scope(req)))));
  router.post('/api/manual-companies/:id/contacts',asyncRoute(async(req,res)=>res.status(201).json(await companies.addContact(req.params.id,req.body||{},actorOf(req),scope(req)))));
  router.put('/api/manual-companies/:id/test-flag',asyncRoute(async(req,res)=>res.json(await companies.setTestFlag(req.params.id,req.body||{},actorOf(req),scope(req)))));
  router.post('/api/manual-companies/:id/assign',asyncRoute(async(req,res)=>res.json(await companies.assign(req.params.id,req.body||{},actorOf(req),scope(req)))));
  router.post('/api/manual-companies/:id/activities',asyncRoute(async(req,res)=>res.status(201).json(await companies.addActivity(req.params.id,req.body||{},actorOf(req),scope(req)))));
  router.post('/api/manual-companies/:id/stage',asyncRoute(async(req,res)=>res.json(await companies.setStage(req.params.id,req.body||{},actorOf(req),scope(req)))));
  router.post('/api/manual-companies/:id/first-touch-drafts',asyncRoute(async(req,res)=>res.status(201).json(await firstTouch.createDraft(req.params.id,req.body||{},actorOf(req),scope(req)))));

  router.get('/api/first-touch/test-sends',asyncRoute(async(req,res)=>res.json(await testSends.status(scope(req)))));
  router.post('/api/first-touch/test-sends/preview',asyncRoute(async(req,res)=>res.json(await testSends.preview(req.body||{},scope(req)))));
  router.post('/api/first-touch/test-sends',asyncRoute(async(req,res)=>res.status(201).json(await testSends.send(req.body||{},actorOf(req),scope(req)))));

  // Business errors (4xx) as JSON; template validation codes are input problems (422).
  router.use((error,req,res,next)=>{
    if(!req.path.startsWith('/api/manual-companies')&&!req.path.startsWith('/api/first-touch/'))return next(error);
    let status=Number(error?.status);
    if(!(status>=400&&status<500)&&/^FIRST_TOUCH_|^MERCHANT_/.test(String(error?.code||'')))status=error.code.startsWith('MERCHANT_')?409:422;
    if(!(status>=400&&status<500))return next(error);
    res.status(status).json({error:error.message,code:error.code,details:error.details,field:error.field});
  });
  return router;
}
