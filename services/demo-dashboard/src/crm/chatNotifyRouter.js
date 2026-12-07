// WhatsApp chat numbers and WeCom group alerts (migration 083), mounted at /api/crm next to the CRM router.
//   GET    /group-notify                 the caller's settings (never the webhook address)
//   PUT    /group-notify                 save (webhook_url optional once connected)
//   DELETE /group-notify                 remove the robot
//   POST   /group-notify/test            send one test message (once per 10 s per owner)
//   GET    /companies/:id/chat-numbers   known numbers for click-to-chat; ?check=<raw> also normalises one
// Same guards as src/crm/router.js: reading needs a workspace user, changes need the SALES or MANAGEMENT role.
import express from 'express';
import {createManagementAuth} from '../phase7/managementAuth.js';
import {requestScope} from '../merchant/scope.js';

const SALES_ROLES=Object.freeze(['SALES','MANAGEMENT']);
const asyncRoute=handler=>(req,res,next)=>Promise.resolve(handler(req,res,next)).catch(next);
const actorOf=req=>req.managementUser?.identity||req.workspaceUser?.email||'workspace';

export function createChatNotifyRouter({chatChannels=null,groupNotify=null,env=process.env,managementAuth=null,testIntervalMs=10_000,now=()=>Date.now()}={}){
  const router=express.Router();
  const auth=managementAuth||createManagementAuth(env);
  const read=[auth.authenticate];
  const salesWrite=[auth.authenticate,auth.requireRoles(...SALES_ROLES)];
  const lastTest=new Map();
  const ownerKey=req=>String(requestScope(req)?.merchantId??'SIM');

  if(groupNotify){
    router.get('/group-notify',...read,asyncRoute(async(req,res)=>res.json(await groupNotify.get(requestScope(req)))));
    router.put('/group-notify',...salesWrite,asyncRoute(async(req,res)=>res.json(await groupNotify.save(req.body||{},actorOf(req),requestScope(req)))));
    router.delete('/group-notify',...salesWrite,asyncRoute(async(req,res)=>res.json(await groupNotify.remove(actorOf(req),requestScope(req)))));
    router.post('/group-notify/test',...salesWrite,asyncRoute(async(req,res)=>{
      const key=ownerKey(req);const at=now();const previous=lastTest.get(key)||0;
      if(at-previous<testIntervalMs){
        const wait=Math.ceil((testIntervalMs-(at-previous))/1000);
        res.set('retry-after',String(wait));
        return res.status(429).json({error:'Wait a few seconds before sending another test message',code:'GROUP_NOTIFY_TEST_TOO_SOON',retry_after:wait});
      }
      lastTest.set(key,at);
      if(lastTest.size>1000)for(const [entry,time] of lastTest)if(at-time>testIntervalMs)lastTest.delete(entry);
      res.json(await groupNotify.test(actorOf(req),requestScope(req)));
    }));
  }
  if(chatChannels){
    router.get('/companies/:id/chat-numbers',...read,asyncRoute(async(req,res)=>{
      const check=typeof req.query.check==='string'?req.query.check.slice(0,60):undefined;
      res.json(await chatChannels.numbers(req.params.id,requestScope(req),{check}));
    }));
  }
  return router;
}
