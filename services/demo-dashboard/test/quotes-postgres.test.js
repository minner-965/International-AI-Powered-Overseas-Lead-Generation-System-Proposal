// Quotes, proforma invoices and seller details (migration 083) against a throwaway PostgreSQL database
// built from every migration. No outside calls.
//   CRM_PIPELINE_TEST_ADMIN_URL=postgresql://postgres@127.0.0.1:55432/postgres
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {readdir,readFile} from 'node:fs/promises';
import express from 'express';
import ExcelJS from 'exceljs';
import pg from 'pg';
import {QuoteService} from '../src/crm/quotes.js';
import {SellerProfileService} from '../src/crm/sellerProfile.js';
import {createCrmRouter} from '../src/crm/router.js';

const adminUrl=process.env.CRM_PIPELINE_TEST_ADMIN_URL||process.env.MERCHANT_TEST_ADMIN_URL||process.env.GLOBAL_MARKETS_TEST_ADMIN_URL||'';
const migrations=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../database/migrations');
const SIM=Object.freeze({admin:true,merchantId:null,restrict:false});
const merchantScope=id=>Object.freeze({admin:false,merchantId:id,restrict:true});
const LINES=[{product_name:'Cotton dress',model:'CD-1',unit:'pcs',quantity:100,unit_price:12.5},{product_name:'Silk scarf',quantity:3,unit_price:1.005}];

async function withDatabase(run){
  const name=`quotes_it_${crypto.randomBytes(4).toString('hex')}`;
  const admin=new pg.Client({connectionString:adminUrl});await admin.connect();
  try{await admin.query(`CREATE DATABASE ${name}`);}finally{await admin.end();}
  const url=new URL(adminUrl);url.pathname=`/${name}`;
  const pool=new pg.Pool({connectionString:url.toString(),max:10});
  // The forced DROP at cleanup can reach a client that is still closing; that notice is not a test failure.
  pool.on('error',()=>{});
  try{
    for(const file of (await readdir(migrations)).filter(file=>/^\d{3}_.*\.sql$/.test(file)).sort())
      await pool.query(await readFile(path.join(migrations,file),'utf8'));
    return await run(pool);
  }finally{
    await pool.end();
    const cleanup=new pg.Client({connectionString:adminUrl});await cleanup.connect();
    try{await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);}finally{await cleanup.end();}
  }
}

async function seed(pool){
  const merchant=async code=>(await pool.query(`INSERT INTO leadgen.merchants(company_name,referral_code,created_by) VALUES($1,$2,'t') RETURNING id`,[`Merchant ${code}`,`QT${code}${crypto.randomBytes(3).toString('hex').toUpperCase()}`])).rows[0].id;
  const alpha=await merchant('A');const beta=await merchant('B');
  const company=async(name,domain)=>(await pool.query(`INSERT INTO leadgen.companies(company_name,normalized_domain,country_code,country_name,website_url) VALUES($1,$2,'AE','United Arab Emirates',$3) RETURNING id`,
    [name,domain,`https://${domain}`])).rows[0].id;
  const shared=await company('Shared Buyer LLC','shared.example');const alphaOnly=await company('Alpha Buyer','alpha-buyer.example');const nobody=await company('Unassigned','nobody.example');
  for(const [m,c] of [[alpha,shared],[alpha,alphaOnly],[beta,shared]])
    await pool.query(`INSERT INTO leadgen.merchant_companies(merchant_id,company_id,source,assigned_by) VALUES($1,$2,'ADMIN','t')`,[m,c]);
  return{alpha,beta,shared,alphaOnly,nobody};
}
const events=async(pool,id)=>(await pool.query('SELECT event FROM leadgen.crm_quote_events WHERE quote_id=$1 ORDER BY created_at,event',[id])).rows.map(row=>row.event);

test('seller details, numbering, issue freezes, status rules, revisions, PI, visibility and events',{skip:!adminUrl},async()=>{
  await withDatabase(async pool=>{
    const ids=await seed(pool);
    const A=merchantScope(ids.alpha),B=merchantScope(ids.beta);
    const now=()=>new Date('2026-12-07T09:00:00Z');
    const quotes=new QuoteService({pool,now});
    const sellers=new SellerProfileService({pool});

    // Seller details: defaults until saved, version and history on every save.
    assert.equal((await sellers.get(SIM)).exists,false);
    await assert.rejects(sellers.save({company_name:' '},'simon',SIM),{code:'CRM_VALUE_REQUIRED'});
    let profile=await sellers.save({company_name:'SIM International',address:'1 Harbour Road',bank_name:'Bank of Ningbo',bank_account:'622',bank_swift:'bkchcnbj',
      default_incoterm:'FOB',default_port:'Ningbo',default_payment_terms:'30% T/T deposit',default_validity_days:15,default_deposit_percent:40},'simon',SIM);
    assert.equal(profile.exists,true);assert.equal(profile.version,1);assert.equal(profile.bank_swift,'BKCHCNBJ');
    profile=await sellers.save({...profile,footer_note:'Prices exclude VAT',expected_version:1},'simon',SIM);
    assert.equal(profile.version,2);
    await assert.rejects(sellers.save({...profile,expected_version:1},'simon',SIM),{code:'CRM_VERSION_CONFLICT',status:409});
    assert.equal((await pool.query('SELECT count(*)::int n FROM leadgen.crm_seller_profile_events WHERE merchant_id IS NULL')).rows[0].n,2);
    assert.equal((await sellers.get(A)).exists,false,'each owner has its own seller details');

    // Numbering per owner and type; defaults from the seller and the company.
    const q1=await quotes.createDraft(ids.shared,{lines:LINES},'simon',SIM);
    assert.equal(q1.doc_no,'Q-2026-0001');assert.equal(q1.label,'Q-2026-0001');assert.equal(q1.status,'DRAFT');
    assert.equal(q1.currency,'USD');assert.equal(q1.incoterm,'FOB');assert.equal(q1.port,'Ningbo');assert.equal(q1.valid_until,'2026-12-22');
    assert.equal(q1.deposit_percent,null,'a quotation has no deposit by default');
    assert.deepEqual([q1.buyer.company_name,q1.buyer.country,q1.buyer.website],['Shared Buyer LLC','United Arab Emirates','https://shared.example']);
    assert.deepEqual(q1.lines.map(line=>line.amount),[1250,3.02]);assert.equal(q1.total,1253.02);
    assert.equal(q1.seller.company_name,'SIM International','a draft shows the current seller details');
    const q2=await quotes.createDraft(ids.shared,{buyer:{company_name:'Typed Name'},currency:'eur'},'simon',SIM);
    assert.equal(q2.doc_no,'Q-2026-0002');assert.equal(q2.buyer.company_name,'Typed Name');assert.equal(q2.buyer.country,'United Arab Emirates');assert.equal(q2.currency,'EUR');
    const p1=await quotes.createDraft(ids.shared,{doc_type:'PI',lines:LINES},'simon',SIM);
    assert.equal(p1.doc_no,'PI-2026-0001');assert.equal(p1.deposit_percent,40);assert.equal(p1.deposit_amount,501.21);assert.equal(p1.balance,751.81);
    const a1=await quotes.createDraft(ids.shared,{lines:LINES},'anna',A);
    assert.equal(a1.doc_no,'Q-2026-0001','a merchant has its own counter');
    await assert.rejects(quotes.createDraft(ids.shared,{doc_type:'INVOICE'},'simon',SIM),{code:'CRM_VALUE_INVALID'});

    // Concurrent drafts get distinct numbers.
    const many=await Promise.all(Array.from({length:8},()=>quotes.createDraft(ids.alphaOnly,{lines:LINES.slice(0,1)},'anna',A)));
    const numbers=many.map(quote=>quote.doc_no);
    assert.equal(new Set(numbers).size,8);
    assert.deepEqual([...numbers].sort(),Array.from({length:8},(_,index)=>`Q-2026-${String(index+2).padStart(4,'0')}`));

    // Editing a draft replaces header and lines.
    const edited=await quotes.updateDraft(q1.id,{lines:[{product_name:'Linen shirt',quantity:2,unit_price:10}],discount_amount:5,extra_charges:20,extra_charges_label:'Freight'},'simon',SIM);
    assert.equal(edited.lines.length,1);assert.equal(edited.subtotal,20);assert.equal(edited.total,35);assert.equal(edited.buyer.company_name,'Shared Buyer LLC','buyer kept when not sent');
    await assert.rejects(quotes.updateDraft(q1.id,{lines:[{product_name:'X',quantity:0,unit_price:1}]},'simon',SIM),{field:'lines.0.quantity'});

    // Issue: needs seller details and a line; then frozen.
    await assert.rejects(quotes.issue(a1.id,'anna',A),{code:'CRM_SELLER_PROFILE_REQUIRED',status:409});
    await assert.rejects(quotes.issue(q2.id,'simon',SIM),{code:'CRM_QUOTE_LINES_REQUIRED',status:409});
    const issued=await quotes.issue(q1.id,'simon',SIM);
    assert.equal(issued.status,'ISSUED');assert.equal(issued.issued_by,'simon');assert.ok(issued.issued_at);
    assert.equal(issued.seller.company_name,'SIM International');assert.equal(issued.seller.footer_note,'Prices exclude VAT');assert.equal(issued.seller.profile_version,2);
    await assert.rejects(quotes.issue(q1.id,'simon',SIM),{code:'CRM_QUOTE_NOT_DRAFT'});
    await assert.rejects(quotes.updateDraft(q1.id,{notes:'late change'},'simon',SIM),{code:'CRM_QUOTE_NOT_DRAFT',status:409});
    await assert.rejects(pool.query(`UPDATE leadgen.crm_quote_lines SET unit_price=1 WHERE quote_id=$1`,[q1.id]),/CRM_QUOTE_FROZEN/);
    await assert.rejects(pool.query(`INSERT INTO leadgen.crm_quote_lines(quote_id,position,product_name,quantity,unit_price,amount) VALUES($1,9,'X',1,1,1)`,[q1.id]),/CRM_QUOTE_FROZEN/);
    await assert.rejects(pool.query(`DELETE FROM leadgen.crm_quote_lines WHERE quote_id=$1`,[q1.id]),/CRM_QUOTE_FROZEN/);
    await assert.rejects(pool.query(`UPDATE leadgen.crm_quotes SET total=1 WHERE id=$1`,[q1.id]),/CRM_QUOTE_FROZEN/);
    await assert.rejects(pool.query(`DELETE FROM leadgen.crm_quotes WHERE id=$1`,[q1.id]),/CRM_QUOTE_APPEND_ONLY/);
    await sellers.save({...profile,company_name:'SIM International Ltd'},'simon',SIM);
    assert.equal((await quotes.get(q1.id,SIM)).seller.company_name,'SIM International','an issued document keeps its seller copy');

    // Status rules and reasons.
    await assert.rejects(quotes.setStatus(q2.id,{status:'ACCEPTED'},'simon',SIM),{code:'CRM_QUOTE_STATUS_INVALID'});
    await assert.rejects(quotes.setStatus(q2.id,{status:'VOID'},'simon',SIM),{code:'CRM_REASON_REQUIRED'});
    await assert.rejects(quotes.setStatus(q2.id,{status:'ISSUED'},'simon',SIM),{code:'CRM_VALUE_INVALID'});
    const voidDraft=await quotes.setStatus(q2.id,{status:'VOID',reason:'Not needed'},'simon',SIM);
    assert.equal(voidDraft.status,'VOID');assert.equal(voidDraft.status_reason,'Not needed');
    await assert.rejects(quotes.setStatus(q2.id,{status:'VOID',reason:'again'},'simon',SIM),{code:'CRM_QUOTE_STATUS_INVALID'});
    await assert.rejects(quotes.setStatus(q1.id,{status:'DECLINED'},'simon',SIM),{code:'CRM_REASON_REQUIRED',status:400});

    // PI from an issued quotation: own number, source, copied lines, seller deposit.
    await assert.rejects(quotes.toPi(p1.id,'simon',SIM),{code:'CRM_QUOTE_STATUS_INVALID'},'a PI cannot become a PI');
    await assert.rejects(quotes.toPi(many[0].id,'anna',A),{code:'CRM_QUOTE_STATUS_INVALID'},'a draft cannot become a PI');
    const pi=await quotes.toPi(q1.id,'simon',SIM);
    assert.equal(pi.doc_type,'PI');assert.equal(pi.doc_no,'PI-2026-0002');assert.equal(pi.status,'DRAFT');assert.equal(pi.source_quote_id,q1.id);
    assert.deepEqual(pi.lines.map(line=>[line.product_name,line.amount]),[['Linen shirt',20]]);
    assert.equal(pi.deposit_percent,40);assert.equal(pi.total,35);assert.equal(pi.deposit_amount,14);assert.equal(pi.extra_charges_label,'Freight');

    // Revise an issued quotation: Rev.2 draft, the old one is voided with a reason.
    const rev=await quotes.revise(q1.id,'simon',SIM);
    assert.equal(rev.doc_no,'Q-2026-0001');assert.equal(rev.revision,2);assert.equal(rev.label,'Q-2026-0001 Rev.2');assert.equal(rev.previous_id,q1.id);assert.equal(rev.status,'DRAFT');
    assert.deepEqual(rev.lines.map(line=>line.product_name),['Linen shirt']);
    const old=await quotes.get(q1.id,SIM);
    assert.equal(old.status,'VOID');assert.equal(old.status_reason,'Replaced by Rev.2');
    await assert.rejects(quotes.revise(q1.id,'simon',SIM),{code:'CRM_QUOTE_STATUS_INVALID'});
    await quotes.issue(rev.id,'simon',SIM);
    const declined=await quotes.setStatus(rev.id,{status:'DECLINED',reason:'Price too high'},'simon',SIM);
    assert.equal(declined.status,'DECLINED');assert.equal(declined.status_changed_by,'simon');
    const rev3=await quotes.revise(rev.id,'simon',SIM);
    assert.equal(rev3.revision,3);
    assert.equal((await quotes.get(rev.id,SIM)).status,'DECLINED','a declined revision stays declined');
    await assert.rejects(quotes.revise(rev.id,'simon',SIM),{code:'CRM_QUOTE_ALREADY_REVISED'});
    await quotes.issue(rev3.id,'simon',SIM);
    const accepted=await quotes.setStatus(rev3.id,{status:'ACCEPTED'},'simon',SIM);
    assert.equal(accepted.status,'ACCEPTED');
    await assert.rejects(quotes.setStatus(rev3.id,{status:'VOID',reason:'x'},'simon',SIM),{code:'CRM_QUOTE_STATUS_INVALID'},'an accepted document stays accepted');
    assert.equal((await quotes.toPi(rev3.id,'simon',SIM)).doc_no,'PI-2026-0003','an accepted quotation can become a PI');

    // Visibility: owner and company scope; 404 everywhere else.
    for(const action of [()=>quotes.get(a1.id,B),()=>quotes.updateDraft(a1.id,{notes:'x'},'bob',B),()=>quotes.issue(a1.id,'bob',B),
      ()=>quotes.setStatus(a1.id,{status:'VOID',reason:'x'},'bob',B),()=>quotes.revise(a1.id,'bob',B),()=>quotes.toPi(a1.id,'bob',B),()=>quotes.get(a1.id,SIM),()=>quotes.get(q1.id,A)])
      await assert.rejects(action(),{code:'CRM_QUOTE_NOT_FOUND',status:404});
    await assert.rejects(quotes.createDraft(ids.nobody,{},'anna',A),{code:'CRM_COMPANY_NOT_FOUND',status:404});
    await assert.rejects(quotes.list(ids.alphaOnly,B),{code:'CRM_COMPANY_NOT_FOUND',status:404});
    assert.deepEqual((await quotes.list(ids.shared,B)).items,[],'B sees the shared company but none of A’s quotes');
    assert.equal((await quotes.list(ids.shared,A)).items.length,1);
    assert.equal((await quotes.list(ids.shared,A)).seller_profile_ready,false);
    // A quote whose company is later unassigned is hidden from the merchant.
    await pool.query('SET session_replication_role=replica');
    try{await pool.query('DELETE FROM leadgen.merchant_companies WHERE merchant_id=$1 AND company_id=$2',[ids.alpha,ids.alphaOnly]);}
    finally{await pool.query('RESET session_replication_role');}
    await assert.rejects(quotes.get(many[0].id,A),{code:'CRM_QUOTE_NOT_FOUND'});
    const all=await quotes.listAll(A);
    assert.deepEqual(all.items.map(item=>item.id),[a1.id]);assert.equal(all.items[0].company_name,'Shared Buyer LLC');
    const simAll=await quotes.listAll(SIM,{doc_type:'PI'});
    assert.deepEqual(simAll.items.map(item=>item.doc_no).sort(),['PI-2026-0001','PI-2026-0002','PI-2026-0003']);
    assert.equal((await quotes.listAll(SIM,{status:'ACCEPTED'})).items.length,1);
    await assert.rejects(quotes.listAll(SIM,{status:'NOPE'}),{code:'CRM_VALUE_INVALID'});

    // Events: every action, append-only.
    assert.deepEqual((await events(pool,q1.id)).sort(),['CONVERTED_TO_PI','CREATED','ISSUED','REVISED','UPDATED','VOIDED']);
    assert.deepEqual((await events(pool,q2.id)).sort(),['CREATED','VOIDED']);
    assert.deepEqual((await events(pool,rev.id)).sort(),['CREATED','DECLINED','ISSUED','REVISED']);
    assert.deepEqual((await events(pool,rev3.id)).sort(),['ACCEPTED','CONVERTED_TO_PI','CREATED','ISSUED']);
    await assert.rejects(pool.query('DELETE FROM leadgen.crm_quote_events'),/CRM_HISTORY_APPEND_ONLY/);
    await assert.rejects(pool.query(`UPDATE leadgen.crm_seller_profile_events SET changed_by='x'`),/CRM_HISTORY_APPEND_ONLY/);

    // Routes: print and Excel per caller scope; EXPORTED only past draft.
    let scope=SIM;
    const app=express();app.use(express.json());
    app.use((req,res,next)=>{req.workspaceScope=scope;req.managementUser={identity:scope.restrict?'bob':'simon'};next();});
    const passAuth={authenticate:(req,res,next)=>next(),requireRoles:()=>(req,res,next)=>next()};
    app.use('/api/crm',createCrmRouter({service:{},managementAuth:passAuth,quotes,sellerProfile:sellers}));
    app.use((error,req,res,next)=>res.status(error.status||500).json({code:error.code,error:error.message}));
    const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base=`http://127.0.0.1:${server.address().port}/api/crm`;
    try{
      const print=await fetch(`${base}/quotes/${rev3.id}/print`);
      assert.equal(print.status,200);
      assert.match(print.headers.get('content-security-policy'),/default-src 'none'/);
      assert.match(print.headers.get('content-disposition'),/Q-2026-0001_Rev\.3\.html/);
      const html=await print.text();
      assert.match(html,/QUOTATION/);assert.match(html,/Q-2026-0001 Rev\.3/);assert.ok(!html.includes('class="watermark"'));
      const nonce=/script-src 'nonce-([^']+)'/.exec(print.headers.get('content-security-policy'))[1];
      assert.ok(html.includes(`<script nonce="${nonce}">`));
      const xlsx=await fetch(`${base}/quotes/${rev3.id}/xlsx`);
      assert.equal(xlsx.status,200);assert.match(xlsx.headers.get('content-disposition'),/Q-2026-0001_Rev\.3\.xlsx/);
      const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(Buffer.from(await xlsx.arrayBuffer()));
      const rows=[];workbook.worksheets[0].eachRow(row=>rows.push(row.values.slice(1)));
      assert.equal(rows.find(row=>String(row[6]||'').startsWith('Total'))[7],35);
      assert.equal((await pool.query(`SELECT count(*)::int n FROM leadgen.crm_quote_events WHERE quote_id=$1 AND event='EXPORTED'`,[rev3.id])).rows[0].n,2);
      const draftPrint=await(await fetch(`${base}/quotes/${pi.id}/print`)).text();
      assert.match(draftPrint,/<span>DRAFT<\/span>/);assert.match(draftPrint,/PROFORMA INVOICE/);assert.match(draftPrint,/Bank details/);
      assert.equal((await pool.query(`SELECT count(*)::int n FROM leadgen.crm_quote_events WHERE quote_id=$1 AND event='EXPORTED'`,[pi.id])).rows[0].n,0,'a draft print is not an export');
      const created=await fetch(`${base}/companies/${ids.shared}/quotes`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({doc_type:'QUOTE',lines:LINES})});
      assert.equal(created.status,201);
      assert.equal((await(await fetch(`${base}/seller-profile`)).json()).company_name,'SIM International Ltd');
      assert.equal((await fetch(`${base}/quotes/not-a-uuid`)).status,400);
      scope=B;
      assert.equal((await fetch(`${base}/quotes/${rev3.id}/print`)).status,404);
      assert.equal((await fetch(`${base}/quotes/${a1.id}/xlsx`)).status,404);
      assert.equal((await fetch(`${base}/companies/${ids.alphaOnly}/quotes`)).status,404);
      assert.equal((await fetch(`${base}/quotes/${a1.id}/issue`,{method:'POST'})).status,404);
    }finally{await new Promise(resolve=>server.close(resolve));}
  });
});
