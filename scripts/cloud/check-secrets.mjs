#!/usr/bin/env node
// Read-only check that MERCHANT_SECRET_KEY decrypts the secrets stored in the database
// (merchant mailbox passwords, provider API keys, two-step sign-in secrets, WeCom webhooks,
// system mailbox password). Used by scripts/cloud/verify.sh after a server move.
//   Docker:  docker compose run --rm --no-deps -T demo-dashboard node project-scripts/cloud/check-secrets.mjs
//   Native:  node scripts/cloud/check-secrets.mjs   (POSTGRES_* and MERCHANT_SECRET_KEY in the environment)
// Prints one JSON line (status PASS, NONE = nothing stored yet, UNKNOWN, FAIL); exit 1 = FAIL, 2 = could not run.
// Nothing is printed from a decrypted value, and the transaction is READ ONLY.
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
// Repository layout (scripts/cloud -> services/demo-dashboard) or image layout (/app/project-scripts/cloud -> /app).
const appDir=[process.env.SIM_APP_DIR,path.resolve(here,'../../services/demo-dashboard'),path.resolve(here,'../..')]
  .filter(Boolean).find(dir=>fs.existsSync(path.join(dir,'src/merchant/secretBox.js')));
if(!appDir){console.log(JSON.stringify({status:'ERROR',detail:'application source not found'}));process.exit(2);}
const {createSecretBox}=await import(pathToFileURL(path.join(appDir,'src/merchant/secretBox.js')).href);
const pg=createRequire(path.join(appDir,'package.json'))('pg');

// Each probe: table, ciphertext column, and the additional authenticated data the application used
// (a wrong context fails exactly like a wrong key). A probe may list several candidate contexts; rows
// that match none of several candidates count as "unknown" rather than as a wrong key.
const probes=[
  {table:'leadgen.merchant_mailboxes',column:'password_ciphertext',select:'merchant_id',aad:r=>[`merchant-mailbox:${r.merchant_id}`]},
  {table:'leadgen.provider_credentials',column:'ciphertext',select:'owner_scope,merchant_id,provider,field',
    aad:r=>[`provider-credential:${r.owner_scope}:${r.merchant_id||'-'}:${r.provider}:${r.field}`],where:'revoked_at is null'},
  {table:'leadgen.workspace_users',column:'totp_secret_ciphertext',select:'id',aad:r=>[`workspace-user-totp:${r.id}`]},
  {table:'leadgen.crm_group_notify_channels',column:'webhook_encrypted',select:'id',aad:()=>['wecom-webhook']},
  {table:'leadgen.system_mail_settings',column:'password_encrypted',select:'id',aad:()=>['system-mail']}   // src/merchant/systemMail.js
];
const LIMIT=Number(process.env.CHECK_SECRETS_LIMIT||50);

const box=createSecretBox(process.env.MERCHANT_SECRET_KEY);
if(!box.configured){console.log(JSON.stringify({status:'FAIL',detail:'MERCHANT_SECRET_KEY missing or not a 32-byte key'}));process.exit(1);}
const client=new pg.Client({host:process.env.POSTGRES_HOST||'postgres',port:Number(process.env.POSTGRES_PORT||5432),
  database:process.env.POSTGRES_DB,user:process.env.POSTGRES_USER,password:process.env.POSTGRES_PASSWORD});
const result={status:'PASS',checked:0,decrypted:0,failed:0,unknown_context:0,tables:{}};
try{
  await client.connect();
  await client.query('BEGIN READ ONLY');
  for(const probe of probes){
    const exists=(await client.query('SELECT to_regclass($1) IS NOT NULL ok',[probe.table])).rows[0].ok;
    if(!exists)continue;
    const column=(await client.query(`SELECT 1 FROM information_schema.columns WHERE table_schema||'.'||table_name=$1 AND column_name=$2`,[probe.table,probe.column])).rowCount;
    if(!column)continue;
    const rows=(await client.query(`SELECT ${probe.select},${probe.column} AS secret FROM ${probe.table}
      WHERE ${probe.column} IS NOT NULL${probe.where?` AND ${probe.where}`:''} LIMIT ${LIMIT}`)).rows;
    const stats={rows:rows.length,decrypted:0,failed:0};
    for(const row of rows){
      result.checked++;
      const contexts=probe.aad(row);
      const ok=contexts.some(aad=>{try{box.decrypt(row.secret,aad);return true;}catch{return false;}});
      if(ok){stats.decrypted++;result.decrypted++;}
      else if(contexts.length>1){stats.unknown=(stats.unknown||0)+1;result.unknown_context++;}
      else{stats.failed++;result.failed++;}
    }
    if(rows.length)result.tables[probe.table]=stats;
  }
  await client.query('ROLLBACK');
}catch(error){
  console.log(JSON.stringify({status:'ERROR',detail:String(error.message||error).slice(0,200)}));process.exit(2);
}finally{await client.end().catch(()=>{});}
// A GCM tag only verifies with the right key, so one decrypted row proves the key; any row with a
// known context that does not decrypt means the key differs (or that row is damaged).
if(result.failed>0)result.status='FAIL';
else if(result.checked===0)result.status='NONE';
else if(result.decrypted===0)result.status='UNKNOWN';   // only rows whose context this check does not know
console.log(JSON.stringify(result));
process.exit(result.status==='FAIL'?1:0);
