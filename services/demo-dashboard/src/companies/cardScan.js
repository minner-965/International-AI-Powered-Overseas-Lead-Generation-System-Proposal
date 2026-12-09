// 名片识别 / Business-card scan. One photo of a card -> OCR text on this server (tesseract.js,
// WebAssembly, no native build) -> fields from cardParser.js. The person checks the fields and
// saves through the normal "add company" form; nothing is written to the database here.
//
// Privacy: the image is processed in memory and never stored, logged or sent anywhere. Language
// data is read from a local folder (OCR_DATA_DIR, default services/demo-dashboard/data/ocr) that
// `npm run ocr:data` fills from pinned files with checked sha256; tesseract.js is configured so it
// never downloads anything (local langPath, cacheMethod 'none'). Audit lines carry only counts and
// timings.
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseBusinessCard} from './cardParser.js';

export const CARD_MAX_BYTES=8*1024*1024;
export const CARD_MAX_SIDE=10000;
export const CARD_MAX_PIXELS=40_000_000;
export const CARD_TYPES=Object.freeze(['image/jpeg','image/png','image/webp']);

// tessdata_fast 4.1.0 (Apache-2.0), github.com/tesseract-ocr/tessdata_fast. Change the tag and
// all three hashes together. OCR_DATA_BASE_URL may point at a mirror serving the same files.
export const OCR_DATA_SOURCE='https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0';
export const OCR_LANG_FILES=Object.freeze({
  eng:Object.freeze({file:'eng.traineddata',bytes:4113088,sha256:'7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2'}),
  chi_sim:Object.freeze({file:'chi_sim.traineddata',bytes:2469156,sha256:'a5fcb6f0db1e1d6d8522f39db4e848f05984669172e584e8d76b6b3141e1f730'}),
  chi_tra:Object.freeze({file:'chi_tra.traineddata',bytes:2366642,sha256:'529c5b5797d64b126065cd55f2bb4c7fd7b15790798091b1ff259941a829330b'})
});
export const DEFAULT_OCR_LANGS=Object.freeze(['eng','chi_sim']);
export const OCR_SETUP_HINT='运行 npm run ocr:data / Run npm run ocr:data';
const APP_ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..');

export const ocrDataDir=(env=process.env)=>path.resolve(env.OCR_DATA_DIR||path.join(APP_ROOT,'data','ocr'));
/** OCR_LANGS: comma / plus separated subset of eng, chi_sim, chi_tra (default eng + chi_sim). */
export function ocrLanguages(env=process.env){
  const list=String(env.OCR_LANGS||'').split(/[,+\s]+/).map(item=>item.trim()).filter(item=>OCR_LANG_FILES[item]);
  return list.length?[...new Set(list)]:[...DEFAULT_OCR_LANGS];
}

const fail=(code,message,status,details)=>Object.assign(new Error(message),{code,status,...(details?{details}:{})});
const sha256File=file=>new Promise((resolve,reject)=>{
  const hash=createHash('sha256');
  createReadStream(file).on('error',reject).on('data',chunk=>hash.update(chunk)).on('end',()=>resolve(hash.digest('hex')));
});
const verified=new Map(); // file -> `${size}:${mtimeMs}` already hashed in this process
/** {ready, missing[], damaged[]} for the language files in dir. Hashes each file once per process. */
export async function ocrDataStatus({dataDir=ocrDataDir(),languages=DEFAULT_OCR_LANGS}={}){
  const missing=[];const damaged=[];
  for(const lang of languages){
    const spec=OCR_LANG_FILES[lang];const file=path.join(dataDir,spec.file);
    let info;try{info=await stat(file);}catch{missing.push(lang);continue;}
    const key=`${info.size}:${info.mtimeMs}`;
    if(verified.get(file)===key)continue;
    if(info.size!==spec.bytes||await sha256File(file)!==spec.sha256){damaged.push(lang);continue;}
    verified.set(file,key);
  }
  return{ready:!missing.length&&!damaged.length,missing,damaged};
}

// ---------- image checks (magic bytes and declared size; nothing is decoded here) ----------
function jpegSize(buf){
  let offset=2;
  while(offset+9<buf.length){
    if(buf[offset]!==0xff){offset+=1;continue;}
    const marker=buf[offset+1];
    if(marker===0xd8||marker===0x01||(marker>=0xd0&&marker<=0xd7)){offset+=2;continue;}
    const length=buf.readUInt16BE(offset+2);
    if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker))return{height:buf.readUInt16BE(offset+5),width:buf.readUInt16BE(offset+7)};
    offset+=2+length;
  }
  return null;
}
function webpSize(buf){
  const chunk=buf.toString('ascii',12,16);
  if(chunk==='VP8X'&&buf.length>=30)return{width:1+buf.readUIntLE(24,3),height:1+buf.readUIntLE(27,3)};
  if(chunk==='VP8 '&&buf.length>=30)return{width:buf.readUInt16LE(26)&0x3fff,height:buf.readUInt16LE(28)&0x3fff};
  if(chunk==='VP8L'&&buf.length>=25){const bits=buf.readUInt32LE(21);return{width:(bits&0x3fff)+1,height:((bits>>14)&0x3fff)+1};}
  return null;
}
/** {type, width, height} from the file signature, or null when it is not JPEG / PNG / WebP. */
export function detectImage(buf){
  if(!Buffer.isBuffer(buf)||buf.length<16)return null;
  if(buf[0]===0xff&&buf[1]===0xd8&&buf[2]===0xff)return{type:'image/jpeg',...(jpegSize(buf)||{width:null,height:null})};
  if(buf.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))&&buf.length>=24)
    return{type:'image/png',width:buf.readUInt32BE(16),height:buf.readUInt32BE(20)};
  if(buf.toString('ascii',0,4)==='RIFF'&&buf.toString('ascii',8,12)==='WEBP')return{type:'image/webp',...(webpSize(buf)||{width:null,height:null})};
  return null;
}
/** Throws a 4xx business error for an empty, oversized, unknown or implausibly large image. */
export function checkCardImage(buf,{maxBytes=CARD_MAX_BYTES}={}){
  if(!Buffer.isBuffer(buf)||!buf.length)throw fail('CARD_IMAGE_REQUIRED','Choose a photo of the business card',400);
  if(buf.length>maxBytes)throw fail('CARD_IMAGE_TOO_LARGE','The photo is larger than 8 MB',413);
  const image=detectImage(buf);
  if(!image)throw fail('CARD_IMAGE_TYPE','Use a JPEG, PNG or WebP photo',415);
  if(!image.width||!image.height)throw fail('CARD_IMAGE_UNREADABLE','The photo could not be read',422);
  if(image.width>CARD_MAX_SIDE||image.height>CARD_MAX_SIDE||image.width*image.height>CARD_MAX_PIXELS)
    throw fail('CARD_IMAGE_DIMENSIONS','The photo is too large; take it again or reduce it',422);
  return image;
}
/** Image bytes from a JSON body {image_base64} (a data: URL prefix is accepted). */
export function imageFromBase64(value,{maxBytes=CARD_MAX_BYTES}={}){
  const text=String(value??'').replace(/^data:[a-z/+.-]+;base64,/i,'').replace(/\s+/g,'');
  if(!text)throw fail('CARD_IMAGE_REQUIRED','Choose a photo of the business card',400);
  if(text.length>Math.ceil(maxBytes/3)*4+4)throw fail('CARD_IMAGE_TOO_LARGE','The photo is larger than 8 MB',413);
  if(!/^[A-Za-z0-9+/_-]+={0,2}$/.test(text))throw fail('CARD_IMAGE_TYPE','Use a JPEG, PNG or WebP photo',415);
  return Buffer.from(text,'base64');
}

/** Flattens tesseract.js blocks into [{text, confidence, height}]. */
export function ocrLines(data){
  const out=[];
  for(const block of data?.blocks||[])for(const paragraph of block.paragraphs||[])for(const line of paragraph.lines||[])
    out.push({text:String(line.text||'').trim(),confidence:Number(line.confidence),height:line.bbox?line.bbox.y1-line.bbox.y0:null});
  return out.length?out:String(data?.text||'').split(/\r?\n/).map(text=>({text}));
}

async function defaultCreateWorker(languages,options){
  const {createWorker,OEM}=await import('tesseract.js');
  return createWorker(languages,OEM.LSTM_ONLY,options);
}

export class CardScanService{
  /**
   * env: OCR_DATA_DIR, OCR_LANGS. createWorker(languages, options) is injectable for tests.
   * rateLimit: per signed-in user, {max, windowMs}. idleMs: the worker is ended after this idle time.
   */
  constructor({env=process.env,dataDir=ocrDataDir(env),languages=ocrLanguages(env),createWorker=defaultCreateWorker,audit=()=>{},
    timeoutMs=30_000,idleMs=5*60_000,maxQueue=4,rateLimit={max:10,windowMs:60_000},now=()=>Date.now()}={}){
    Object.assign(this,{dataDir,languages,createWorkerImpl:createWorker,audit,timeoutMs,idleMs,maxQueue,rateLimit,now});
    this.worker=null;this.workerPromise=null;this.idleTimer=null;this.queue=Promise.resolve();this.pending=0;this.hits=new Map();
  }

  /** Counts this request against the user's per-minute limit; throws 429 when over it. */
  consume(userKey){
    const key=String(userKey||'anonymous');const at=this.now();
    const recent=(this.hits.get(key)||[]).filter(time=>at-time<this.rateLimit.windowMs);
    if(recent.length>=this.rateLimit.max){
      this.hits.set(key,recent);
      const retry=Math.max(1,Math.ceil((this.rateLimit.windowMs-(at-recent[0]))/1000));
      throw fail('CARD_SCAN_RATE_LIMITED','Too many scans; wait a moment',429,{retry_after_seconds:retry});
    }
    recent.push(at);this.hits.set(key,recent);
    if(this.hits.size>5000)for(const[other,times]of this.hits)if(!times.some(time=>at-time<this.rateLimit.windowMs))this.hits.delete(other);
  }

  async status(){
    const data=await ocrDataStatus({dataDir:this.dataDir,languages:this.languages});
    return{...data,languages:this.languages,hint:data.ready?null:OCR_SETUP_HINT};
  }

  async getWorker(){
    if(this.worker)return this.worker;
    if(!this.workerPromise){
      this.workerPromise=Promise.resolve(this.createWorkerImpl(this.languages,{langPath:this.dataDir,cachePath:this.dataDir,cacheMethod:'none',gzip:false}))
        .then(worker=>{this.worker=worker;return worker;})
        .finally(()=>{this.workerPromise=null;});
    }
    return this.workerPromise;
  }

  async stopWorker(){
    clearTimeout(this.idleTimer);this.idleTimer=null;
    const worker=this.worker||(this.workerPromise?await this.workerPromise.catch(()=>null):null);
    this.worker=null;
    if(worker)await Promise.resolve(worker.terminate()).catch(()=>{});
  }
  scheduleIdleStop(){
    clearTimeout(this.idleTimer);
    this.idleTimer=setTimeout(()=>{if(!this.pending)void this.stopWorker();},this.idleMs);
    this.idleTimer.unref?.();
  }

  async recognizeOnce(image){
    clearTimeout(this.idleTimer);
    let timer;
    const work=(async()=>{
      const worker=await this.getWorker();
      return worker.recognize(image,{},{text:true,blocks:true});
    })();
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(fail('CARD_SCAN_TIMEOUT','Reading the card took too long; try a clearer photo',504)),this.timeoutMs);});
    try{return await Promise.race([work,timeout]);}
    catch(error){
      // A stuck or failed worker is ended; the next scan starts a fresh one.
      work.catch(()=>{});
      await this.stopWorker();
      if(error?.code)throw error;
      throw fail('CARD_SCAN_FAILED','The card could not be read; try again',502);
    }
    finally{clearTimeout(timer);}
  }

  /**
   * image: Buffer (JPEG / PNG / WebP, <= 8 MB). userKey: the signed-in user (rate limit).
   * defaultCountry: market code chosen on the page, for numbers without a country code.
   * Returns {fields, text, lines, ocr_confidence, duration_ms, languages}. Never stores the image.
   */
  async scan(image,{userKey,defaultCountry=null,merchantId=null}={}){
    const started=this.now();
    const done=(outcome,extra={})=>this.audit('card_scan',{outcome,merchant_id:merchantId,duration_ms:this.now()-started,...extra});
    try{
      this.consume(userKey);
      const info=checkCardImage(image);
      const ready=await this.status();
      if(!ready.ready)throw fail('CARD_SCAN_NOT_READY','Card scanning is not set up on this server',503,{hint:OCR_SETUP_HINT,missing:ready.missing,damaged:ready.damaged});
      if(this.pending>=this.maxQueue)throw fail('CARD_SCAN_BUSY','Card scanning is busy; try again in a moment',503);
      this.pending+=1;
      const job=this.queue.then(()=>this.recognizeOnce(image));
      this.queue=job.catch(()=>{});
      let result;
      try{result=await job;}
      finally{this.pending-=1;if(!this.pending&&this.worker)this.scheduleIdleStop();}
      const lines=ocrLines(result?.data);
      const country=/^[A-Z]{2}$/i.test(String(defaultCountry||''))?String(defaultCountry).toUpperCase():null;
      const fields=parseBusinessCard(lines,{defaultCountry:country});
      const counts={lines:fields.lines.length,emails:fields.emails.length,phones:fields.phones.length,
        company:Boolean(fields.company_name),person:Boolean(fields.person_name),image_type:info.type,image_bytes:image.length};
      done('OK',counts);
      return{fields,text:fields.lines.join('\n'),ocr_confidence:Number.isFinite(result?.data?.confidence)?Math.round(result.data.confidence):null,
        duration_ms:this.now()-started,languages:this.languages};
    }catch(error){
      done(error?.code||'CARD_SCAN_FAILED');
      throw error;
    }
  }
}
