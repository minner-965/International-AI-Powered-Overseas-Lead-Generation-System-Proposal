#!/usr/bin/env node
// Downloads the pinned OCR language files for business-card scanning (名片识别) into the local
// data folder and checks every file's sha256. Run once per installation: `npm run ocr:data`
// (the Docker image runs it at build time). The application itself never downloads these files.
//
//   OCR_DATA_DIR       target folder (default services/demo-dashboard/data/ocr, git-ignored)
//   OCR_LANGS          languages the server uses (default eng,chi_sim); this script fetches these
//                      plus chi_tra unless --only-used is given
//   OCR_DATA_BASE_URL  optional mirror serving the same files (hashes are still checked)
//
//   node scripts/fetch-ocr-data.mjs [--only-used] [--check]
import {createHash} from 'node:crypto';
import {mkdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {OCR_DATA_SOURCE,OCR_LANG_FILES,ocrDataDir,ocrLanguages} from '../src/companies/cardScan.js';

const args=new Set(process.argv.slice(2));
const dir=ocrDataDir(process.env);
const base=String(process.env.OCR_DATA_BASE_URL||OCR_DATA_SOURCE).replace(/\/+$/,'');
const langs=args.has('--only-used')?ocrLanguages(process.env):[...new Set([...ocrLanguages(process.env),...Object.keys(OCR_LANG_FILES)])];
const sha=buffer=>createHash('sha256').update(buffer).digest('hex');

async function current(spec){
  try{return sha(await readFile(path.join(dir,spec.file)))===spec.sha256;}catch{return false;}
}

async function download(spec){
  const url=`${base}/${spec.file}`;
  let lastError;
  for(let attempt=1;attempt<=3;attempt+=1){
    try{
      const response=await fetch(url,{redirect:'follow',signal:AbortSignal.timeout(120_000)});
      if(!response.ok)throw new Error(`HTTP ${response.status}`);
      const buffer=Buffer.from(await response.arrayBuffer());
      const digest=sha(buffer);
      if(digest!==spec.sha256)throw new Error(`sha256 mismatch (got ${digest})`);
      const target=path.join(dir,spec.file);const temp=`${target}.part`;
      await writeFile(temp,buffer);await rename(temp,target);
      return buffer.length;
    }catch(error){lastError=error;await rm(path.join(dir,`${spec.file}.part`),{force:true});}
  }
  throw new Error(`${spec.file}: ${lastError?.message||lastError}`);
}

await mkdir(dir,{recursive:true});
let failed=0;
for(const lang of langs){
  const spec=OCR_LANG_FILES[lang];
  if(await current(spec)){console.log(`ok       ${spec.file}`);continue;}
  if(args.has('--check')){console.log(`missing  ${spec.file}`);failed+=1;continue;}
  try{const bytes=await download(spec);console.log(`fetched  ${spec.file} (${bytes} bytes, sha256 ok)`);}
  catch(error){console.error(`FAILED   ${error.message}`);failed+=1;}
}
console.log(`OCR data folder: ${dir}`);
if(failed){console.error(`${failed} file(s) not ready. Business-card scan answers 503 until \`npm run ocr:data\` succeeds.`);process.exit(1);}
