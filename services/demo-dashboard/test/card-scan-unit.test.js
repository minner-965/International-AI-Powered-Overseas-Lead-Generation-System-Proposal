// 名片识别 service and route: image checks, not-ready 503, rate limit, one queued OCR worker,
// idle stop, timeout, the image is never stored, and no network. A real OCR run on two card images
// made for this test (test/fixtures/card-scan) runs only when the language data is present
// (`npm run ocr:data`), in a child process whose fetch / http / https / net / dns are trapped.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import http from 'node:http';
import https from 'node:https';
import express from 'express';
import {CARD_MAX_BYTES,CardScanService,OCR_LANG_FILES,checkCardImage,detectImage,imageFromBase64,ocrDataDir,ocrLanguages} from '../src/companies/cardScan.js';
import {createManualCompanyRouter} from '../src/companies/router.js';

const here=path.dirname(fileURLToPath(import.meta.url));
const fixtures=path.join(here,'fixtures','card-scan');

function png(width=800,height=450,extra=64){
  const buf=Buffer.alloc(24+extra);
  Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]).copy(buf,0);
  buf.writeUInt32BE(13,8);buf.write('IHDR',12,'ascii');buf.writeUInt32BE(width,16);buf.writeUInt32BE(height,20);
  return buf;
}
function jpeg(width=1200,height=700){
  // SOI, APP0 (length 16), SOF0 with height/width, then padding.
  const app0=Buffer.from([0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00,0x01,0x01,0x00,0x00,0x01,0x00,0x01,0x00,0x00]);
  const sof=Buffer.alloc(19);sof[0]=0xff;sof[1]=0xc0;sof.writeUInt16BE(17,2);sof[4]=8;sof.writeUInt16BE(height,5);sof.writeUInt16BE(width,7);
  return Buffer.concat([Buffer.from([0xff,0xd8]),app0,sof,Buffer.alloc(32)]);
}
function webp(width=640,height=360){
  const buf=Buffer.alloc(40);buf.write('RIFF',0,'ascii');buf.writeUInt32LE(32,4);buf.write('WEBP',8,'ascii');buf.write('VP8X',12,'ascii');
  buf.writeUIntLE(width-1,24,3);buf.writeUIntLE(height-1,27,3);return buf;
}

/** Fake tesseract worker: records calls, optional delay / hang, returns OCR-shaped data. */
function fakeWorkerFactory({delay=0,hang=false,text='Atlas Imports Inc.\nJane Doe\nBuyer\nT: +1 212 555 0100\njane@atlasimports.com'}={}){
  const calls={created:0,options:[],languages:[],recognized:0,terminated:0,active:0,maxActive:0,inputs:[]};
  const create=async(languages,options)=>{
    calls.created+=1;calls.options.push(options);calls.languages.push(languages);
    return{
      async recognize(image,opts,output){
        calls.recognized+=1;calls.active+=1;calls.maxActive=Math.max(calls.maxActive,calls.active);calls.inputs.push({bytes:image.length,output});
        try{
          if(hang)await new Promise(()=>{});
          if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
          return{data:{text,confidence:88,blocks:[{paragraphs:[{lines:text.split('\n').map((line,index)=>({text:`${line}\n`,confidence:90,bbox:{x0:0,y0:index*30,x1:300,y1:index*30+24}}))}]}]}};
        }finally{calls.active-=1;}
      },
      async terminate(){calls.terminated+=1;}
    };
  };
  return{create,calls};
}

let readyDir;
test.before(async()=>{
  // A data folder that passes the readiness check without the real 9 MB of files is not possible
  // (sha256 is checked), so the service tests that need "ready" stub status().
  readyDir=await mkdtemp(path.join(os.tmpdir(),'card-scan-'));
});
test.after(async()=>{await rm(readyDir,{recursive:true,force:true});});
const readyService=options=>{
  const service=new CardScanService({dataDir:readyDir,...options});
  service.status=async()=>({ready:true,missing:[],damaged:[],languages:service.languages,hint:null});
  return service;
};

test('image signatures and declared sizes: JPEG, PNG, WebP; anything else is refused', () => {
  assert.deepEqual(detectImage(png(800,450)),{type:'image/png',width:800,height:450});
  assert.deepEqual(detectImage(jpeg(1200,700)),{type:'image/jpeg',width:1200,height:700});
  assert.deepEqual(detectImage(webp(640,360)),{type:'image/webp',width:640,height:360});
  assert.equal(detectImage(Buffer.from('GIF89a................')),null);
  assert.equal(detectImage(Buffer.from('%PDF-1.7 ..............')),null);
  assert.throws(()=>checkCardImage(Buffer.alloc(0)),{code:'CARD_IMAGE_REQUIRED',status:400});
  assert.throws(()=>checkCardImage(Buffer.from('GIF89a................')),{code:'CARD_IMAGE_TYPE',status:415});
  assert.throws(()=>checkCardImage(Buffer.concat([png(),Buffer.alloc(CARD_MAX_BYTES)])),{code:'CARD_IMAGE_TOO_LARGE',status:413});
  assert.throws(()=>checkCardImage(png(30000,30000)),{code:'CARD_IMAGE_DIMENSIONS',status:422});
  assert.throws(()=>checkCardImage(Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]),Buffer.alloc(40)])),{code:'CARD_IMAGE_UNREADABLE',status:422});
  assert.equal(checkCardImage(webp()).type,'image/webp');
});

test('base64 body: data URL prefix accepted, junk and oversize refused', () => {
  const image=png();
  assert.deepEqual(imageFromBase64(`data:image/png;base64,${image.toString('base64')}`),image);
  assert.throws(()=>imageFromBase64(''),{code:'CARD_IMAGE_REQUIRED'});
  assert.throws(()=>imageFromBase64('not base64 at all!'),{code:'CARD_IMAGE_TYPE'});
  assert.throws(()=>imageFromBase64('A'.repeat(Math.ceil(CARD_MAX_BYTES/3)*4+8)),{code:'CARD_IMAGE_TOO_LARGE',status:413});
});

test('language settings: default folder and eng + chi_sim; OCR_LANGS keeps known languages only', () => {
  assert.match(ocrDataDir({}),/demo-dashboard[\\/]data[\\/]ocr$/);
  assert.equal(ocrDataDir({OCR_DATA_DIR:'/srv/ocr'}),path.resolve('/srv/ocr'));
  assert.deepEqual(ocrLanguages({}),['eng','chi_sim']);
  assert.deepEqual(ocrLanguages({OCR_LANGS:'eng+chi_tra,klingon'}),['eng','chi_tra']);
  for(const spec of Object.values(OCR_LANG_FILES))assert.match(spec.sha256,/^[0-9a-f]{64}$/);
});

test('missing or damaged language files: 503 CARD_SCAN_NOT_READY with the setup hint, no worker started', async () => {
  const empty=await mkdtemp(path.join(os.tmpdir(),'card-scan-empty-'));
  const fake=fakeWorkerFactory();
  const events=[];
  const service=new CardScanService({dataDir:empty,createWorker:fake.create,audit:(event,fields)=>events.push({event,...fields})});
  await assert.rejects(service.scan(png(),{userKey:'u1'}),error=>{
    assert.equal(error.code,'CARD_SCAN_NOT_READY');assert.equal(error.status,503);
    assert.match(error.details.hint,/npm run ocr:data/);assert.deepEqual(error.details.missing,['eng','chi_sim']);return true;
  });
  await writeFile(path.join(empty,'eng.traineddata'),'not the real file');
  await assert.rejects(service.scan(png(),{userKey:'u1'}),error=>{assert.deepEqual(error.details.damaged,['eng']);return true;});
  assert.equal(fake.calls.created,0);
  assert.equal(events.at(-1).outcome,'CARD_SCAN_NOT_READY');
  await rm(empty,{recursive:true,force:true});
});

test('rate limit: 10 scans a minute per user, then 429 with retry time; other users unaffected', async () => {
  let now=1_000_000;
  const fake=fakeWorkerFactory();
  const service=readyService({createWorker:fake.create,now:()=>now});
  for(let index=0;index<10;index+=1)await service.scan(png(),{userKey:'merchant-a'});
  await assert.rejects(service.scan(png(),{userKey:'merchant-a'}),error=>{
    assert.equal(error.code,'CARD_SCAN_RATE_LIMITED');assert.equal(error.status,429);assert.ok(error.details.retry_after_seconds>=1);return true;
  });
  await service.scan(png(),{userKey:'merchant-b'});
  now+=61_000;
  await service.scan(png(),{userKey:'merchant-a'});
  await service.stopWorker();
});

test('one lazily created worker, local language path, nothing cached or downloaded; jobs run one at a time', async () => {
  const fake=fakeWorkerFactory({delay:30});
  const service=readyService({createWorker:fake.create});
  assert.equal(fake.calls.created,0,'no worker before the first scan');
  const results=await Promise.all([1,2,3].map(()=>service.scan(png(),{userKey:'u',defaultCountry:'us'})));
  assert.equal(fake.calls.created,1);
  assert.equal(fake.calls.maxActive,1,'concurrency 1');
  assert.deepEqual(fake.calls.options[0],{langPath:readyDir,cachePath:readyDir,cacheMethod:'none',gzip:false});
  assert.deepEqual(fake.calls.languages[0],['eng','chi_sim']);
  assert.deepEqual(fake.calls.inputs[0].output,{text:true,blocks:true});
  const first=results[0];
  assert.equal(first.fields.company_name.value,'Atlas Imports Inc.');
  assert.equal(first.fields.person_name.value,'Jane Doe');
  assert.deepEqual(first.fields.phones.map(phone=>phone.value),['+12125550100']);
  assert.equal(first.fields.website.value,'atlasimports.com');
  assert.equal(first.ocr_confidence,88);
  assert.equal(first.text.split('\n').length,5);
  await service.stopWorker();
  assert.equal(fake.calls.terminated,1);
});

test('worker stops after the idle time and starts again on the next scan', async () => {
  const fake=fakeWorkerFactory();
  const service=readyService({createWorker:fake.create,idleMs:40});
  await service.scan(png(),{userKey:'u'});
  assert.equal(fake.calls.terminated,0);
  await new Promise(resolve=>setTimeout(resolve,120));
  assert.equal(fake.calls.terminated,1);
  assert.equal(service.worker,null);
  await service.scan(png(),{userKey:'u'});
  assert.equal(fake.calls.created,2);
  await service.stopWorker();
});

test('timeout: 504, the stuck worker is ended, the next scan uses a new one; busy queue answers 503', async () => {
  const hanging=fakeWorkerFactory({hang:true});
  const service=readyService({createWorker:hanging.create,timeoutMs:50,maxQueue:1});
  const first=service.scan(png(),{userKey:'u'});
  await assert.rejects(service.scan(png(),{userKey:'u'}),{code:'CARD_SCAN_BUSY',status:503});
  await assert.rejects(first,{code:'CARD_SCAN_TIMEOUT',status:504});
  assert.equal(hanging.calls.terminated,1);
  assert.equal(service.worker,null);
});

test('the image is not kept: no copy on the service, nothing written, audit has counts and timings only', async () => {
  const fake=fakeWorkerFactory();
  const events=[];
  const service=readyService({createWorker:fake.create,audit:(event,fields)=>events.push({event,...fields})});
  const marker=Buffer.from('SECRET-CARD-PIXELS');
  const image=Buffer.concat([png(),marker]);
  const before=await readdir(readyDir);
  const cwdBefore=await readdir(process.cwd());
  await service.scan(image,{userKey:'merchant-x@example.com',merchantId:'00000000-0000-4000-8000-000000000001'});
  assert.deepEqual(await readdir(readyDir),before);
  assert.deepEqual(await readdir(process.cwd()),cwdBefore);
  const serialized=JSON.stringify(Object.entries(service).filter(([key])=>!['worker','idleTimer'].includes(key)),(key,value)=>value instanceof Map?[...value.keys()]:value);
  assert.ok(!serialized.includes('SECRET-CARD-PIXELS')&&!serialized.includes(marker.toString('base64')));
  assert.equal(events.length,1);
  assert.deepEqual(Object.keys(events[0]).sort(),['company','duration_ms','emails','event','image_bytes','image_type','lines','merchant_id','outcome','person','phones'].sort());
  const logged=JSON.stringify(events);
  for(const secret of ['SECRET','jane@atlasimports.com','Jane Doe','+12125550100','merchant-x@example.com'])assert.ok(!logged.includes(secret),secret);
  await service.stopWorker();
});

test('network trap: a scan makes no fetch / http / https request', async (t) => {
  const attempts=[];
  const trap=name=>()=>{attempts.push(name);throw new Error(`network blocked: ${name}`);};
  t.mock.method(globalThis,'fetch',trap('fetch'));
  t.mock.method(http,'request',trap('http.request'));t.mock.method(https,'request',trap('https.request'));
  t.mock.method(http,'get',trap('http.get'));t.mock.method(https,'get',trap('https.get'));
  const fake=fakeWorkerFactory();
  const service=readyService({createWorker:fake.create});
  await service.scan(jpeg(),{userKey:'u'});
  await service.stopWorker();
  assert.deepEqual(attempts,[]);
});

async function withServer(cardScan,run,{user={id:'user-1',email:'m@example.com'}}={}){
  const app=express();
  app.use(express.json({limit:'16mb'}));
  app.use((req,_res,next)=>{req.workspaceUser=user;req.workspaceScope={admin:false,merchantId:'00000000-0000-4000-8000-000000000002',restrict:true};next();});
  app.use(createManualCompanyRouter({companies:{},firstTouch:{},testSends:{},cardScan}));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  try{return await run(`http://127.0.0.1:${server.address().port}/api/manual-companies/card-scan`);}
  finally{await new Promise(resolve=>server.close(resolve));}
}

test('route: raw image body, JSON base64 body, wrong type, too large, not ready', async () => {
  const fake=fakeWorkerFactory();
  const service=readyService({createWorker:fake.create});
  await withServer(service,async url=>{
    let response=await fetch(`${url}?market_code=US`,{method:'POST',headers:{'content-type':'image/png'},body:png()});
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    let body=await response.json();
    assert.equal(body.fields.company_name.value,'Atlas Imports Inc.');
    response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({image_base64:jpeg().toString('base64'),market_code:'US'})});
    assert.equal(response.status,200);
    response=await fetch(url,{method:'POST',headers:{'content-type':'image/png'},body:Buffer.from('GIF89a................')});
    assert.equal(response.status,415);assert.equal((await response.json()).code,'CARD_IMAGE_TYPE');
    response=await fetch(url,{method:'POST',headers:{'content-type':'image/jpeg'},body:Buffer.concat([jpeg(),Buffer.alloc(CARD_MAX_BYTES)])});
    assert.equal(response.status,413);assert.equal((await response.json()).code,'CARD_IMAGE_TOO_LARGE');
    response=await fetch(url,{method:'POST',headers:{'content-type':'text/plain'},body:'hello'});
    assert.equal(response.status,400);assert.equal((await response.json()).code,'CARD_IMAGE_REQUIRED');
  });
  await service.stopWorker();
  const empty=await mkdtemp(path.join(os.tmpdir(),'card-scan-route-'));
  await withServer(new CardScanService({dataDir:empty,createWorker:fakeWorkerFactory().create}),async url=>{
    const response=await fetch(url,{method:'POST',headers:{'content-type':'image/png'},body:png()});
    assert.equal(response.status,503);
    const body=await response.json();
    assert.equal(body.code,'CARD_SCAN_NOT_READY');assert.match(body.details.hint,/npm run ocr:data/);
  });
  await rm(empty,{recursive:true,force:true});
  const limited=readyService({createWorker:fakeWorkerFactory().create,rateLimit:{max:1,windowMs:60_000}});
  await withServer(limited,async url=>{
    assert.equal((await fetch(url,{method:'POST',headers:{'content-type':'image/png'},body:png()})).status,200);
    const response=await fetch(url,{method:'POST',headers:{'content-type':'image/png'},body:png()});
    assert.equal(response.status,429);assert.ok(Number(response.headers.get('retry-after'))>=1);
  });
  await limited.stopWorker();
});

const dataReady=Object.keys(OCR_LANG_FILES).filter(lang=>['eng','chi_sim'].includes(lang)).every(lang=>existsSync(path.join(ocrDataDir(),OCR_LANG_FILES[lang].file)));
test('real OCR on two generated cards, with the network trapped in every thread', {skip:dataReady?false:'OCR language data not present (npm run ocr:data)',timeout:120_000}, async () => {
  const work=await mkdtemp(path.join(os.tmpdir(),'card-scan-real-'));
  const trapFile=path.join(work,'trap.cjs');
  await writeFile(trapFile,`const {isMainThread}=require('node:worker_threads');
const block=name=>function(){process.stderr.write('NETWORK_ATTEMPT '+name+'\\n');throw new Error('network blocked: '+name);};
globalThis.fetch=block('fetch');
for(const m of ['node:http','node:https']){const mod=require(m);mod.request=block(m+'.request');mod.get=block(m+'.get');}
const net=require('node:net');net.connect=block('net.connect');net.createConnection=block('net.createConnection');net.Socket.prototype.connect=block('socket.connect');
require('node:dns').lookup=block('dns.lookup');
process.stderr.write('TRAP_INSTALLED '+(isMainThread?'main':'worker')+'\\n');`);
  const script=`import {CardScanService} from ${JSON.stringify(pathToFileURL(path.join(here,'..','src','companies','cardScan.js')).href)};
import {readFile} from 'node:fs/promises';
const service=new CardScanService({dataDir:${JSON.stringify(ocrDataDir())}});
const out=[];
for(const file of ['card-en.jpg','card-zh.png'])out.push((await service.scan(await readFile(${JSON.stringify(fixtures)}+'/'+file),{userKey:'t'})).fields);
await service.stopWorker();
console.log(JSON.stringify(out));`;
  const child=spawnSync(process.execPath,['--require',trapFile,'--input-type=module','-e',script],{cwd:work,encoding:'utf8',timeout:110_000});
  assert.equal(child.status,0,child.stderr);
  assert.ok(!child.stderr.includes('NETWORK_ATTEMPT'),child.stderr);
  assert.match(child.stderr,/TRAP_INSTALLED worker/,'the trap also ran inside the OCR worker thread');
  const [en,zh]=JSON.parse(child.stdout.trim().split('\n').pop());
  assert.equal(en.company_name.value,'Lumen Home Textiles Trading LLC');
  assert.equal(en.person_name.value,'Sara Al Mansouri');
  assert.deepEqual(en.emails.map(email=>email.value),['sara.mansouri@lumenhome.ae']);
  assert.deepEqual(en.phones.map(phone=>phone.value),['+971501234567','+97143217788']);
  assert.equal(en.website.value,'www.lumenhome.ae');
  assert.equal(en.country_code.value,'AE');
  assert.equal(zh.company_name.value,'广州华美服饰有限公司');
  assert.equal(zh.person_name.value,'张伟');
  assert.equal(zh.title.value,'采购经理');
  assert.deepEqual(zh.emails.map(email=>email.value),['zhangwei@huamei-fashion.cn']);
  assert.deepEqual(zh.phones.map(phone=>phone.value),['+8613800138000','+862087654321']);
  // Nothing was cached next to the process (tesseract's default would write *.traineddata to cwd).
  assert.deepEqual((await readdir(work)).sort(),['trap.cjs']);
  await rm(work,{recursive:true,force:true});
});
