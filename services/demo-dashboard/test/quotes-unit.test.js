// Quotes and proforma invoices (migration 083): validation, totals, numbering, print HTML and the page helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {quoteInput,quoteTotals,lineAmount,docNumber,docLabel,docFileName,MAX_QUOTE_LINES} from '../src/crm/quotes.js';
import {sellerProfileInput} from '../src/crm/sellerProfile.js';
import {renderQuoteHtml,buildQuoteWorkbook,documentDate} from '../src/crm/quoteDocuments.js';
import {quoteTotalsPreview,quoteBody,quoteCardMarkup,quoteEditorMarkup,QUOTE_STATUS} from '../public/ui/v4/quotes.js';
import {sellerFormMarkup,sellerBody} from '../public/ui/v4/seller-profile.js';

const line=(extra={})=>({product_name:'Cotton dress',quantity:10,unit_price:12.5,...extra});
const issued=(extra={})=>({id:'11111111-1111-4111-8111-111111111111',company_id:'22222222-2222-4222-8222-222222222222',doc_type:'QUOTE',doc_no:'Q-2026-0001',revision:1,
  status:'ISSUED',currency:'USD',incoterm:'FOB',port:'Ningbo',payment_terms:'30% deposit, balance before shipment',delivery_time:'30 days',valid_until:'2027-01-06',
  deposit_percent:null,discount_amount:0,extra_charges:0,extra_charges_label:null,notes:null,buyer:{company_name:'Buyer LLC',country:'United Arab Emirates'},
  seller:{company_name:'Ningbo Export Co.',address:'1 Harbour Road\nNingbo',bank_name:'Bank of Ningbo',bank_account:'123'},
  subtotal:125,total:125,deposit_amount:null,balance:null,issued_at:'2026-12-07T08:00:00Z',created_at:'2026-12-07T08:00:00Z',
  lines:[{position:1,product_name:'Cotton dress',model:'CD-1',description:null,unit:'pcs',quantity:10,unit_price:12.5,amount:125}],...extra});

test('validation: currency, incoterm, lines and numbers',()=>{
  const ok=quoteInput({currency:'usd',incoterm:'fob',lines:[line({model:' M1 ',unit:'pcs'})]});
  assert.equal(ok.currency,'USD');assert.equal(ok.incoterm,'FOB');assert.equal(ok.lines[0].model,'M1');
  assert.equal(quoteInput({currency:'EUR',incoterm:'',lines:[line()]}).incoterm,null,'empty incoterm is allowed');
  assert.throws(()=>quoteInput({currency:'US',lines:[line()]}),{code:'CRM_VALUE_INVALID',field:'currency'});
  assert.throws(()=>quoteInput({currency:'USD',incoterm:'FAS2',lines:[line()]}),{field:'incoterm'});
  assert.throws(()=>quoteInput({currency:'USD',lines:[]}),{code:'CRM_QUOTE_LINES_REQUIRED'});
  assert.equal(quoteInput({currency:'USD',lines:[]},{requireLines:false}).lines.length,0,'a draft may have no lines');
  assert.throws(()=>quoteInput({currency:'USD',lines:Array.from({length:MAX_QUOTE_LINES+1},()=>line())}),{field:'lines'});
  assert.equal(quoteInput({currency:'USD',lines:Array.from({length:MAX_QUOTE_LINES},()=>line())}).lines.length,200);
  assert.throws(()=>quoteInput({currency:'USD',lines:[line({product_name:'  '})]}),{code:'CRM_VALUE_REQUIRED',field:'lines.0.product_name'});
  assert.throws(()=>quoteInput({currency:'USD',lines:[line({quantity:0})]}),{field:'lines.0.quantity'});
  assert.throws(()=>quoteInput({currency:'USD',lines:[line({quantity:-1})]}),{field:'lines.0.quantity'});
  assert.throws(()=>quoteInput({currency:'USD',lines:[line({unit_price:-0.01})]}),{field:'lines.0.unit_price'});
  assert.equal(quoteInput({currency:'USD',lines:[line({unit_price:0})]}).lines[0].unit_price,0,'a free item is allowed');
  assert.throws(()=>quoteInput({currency:'USD',lines:[line({quantity:'abc'})]}),{field:'lines.0.quantity'});
  assert.throws(()=>quoteInput({currency:'USD',valid_until:'2026-02-30',lines:[line()]}),{field:'valid_until'});
  assert.throws(()=>quoteInput({currency:'USD',deposit_percent:101,lines:[line()]}),{field:'deposit_percent'});
  assert.throws(()=>quoteInput({currency:'USD',discount_amount:-5,lines:[line()]}),{field:'discount_amount'});
  assert.throws(()=>quoteInput({currency:'USD',lines:[line({unit:'x'.repeat(21)})]}),{field:'lines.0.unit'});
  assert.deepEqual(quoteInput({currency:'USD',buyer:{company_name:' A ',email:''},lines:[line()]}).buyer,{company_name:'A'});
});

test('totals: half-up cents, discount, extra charges, never below zero, deposit and balance',()=>{
  assert.equal(lineAmount(3,1.005),3.02,'no floating-point drift');
  assert.equal(lineAmount(0.333,3),1,'0.999 rounds to 1.00');
  assert.equal(lineAmount(1.5,0.0333),0.05);
  assert.equal(lineAmount(2,0.125),0.25);
  const t=quoteTotals([{quantity:3,unit_price:1.005},{quantity:10,unit_price:19.99}],{discount_amount:10,extra_charges:25.5,deposit_percent:30});
  assert.deepEqual(t.lines.map(row=>row.amount),[3.02,199.9]);
  assert.equal(t.subtotal,202.92);assert.equal(t.total,218.42);
  assert.equal(t.deposit_amount,65.53,'218.42 × 30% = 65.526 → 65.53');assert.equal(t.balance,152.89);
  assert.equal(quoteTotals([{quantity:1,unit_price:5}],{discount_amount:50}).total,0,'a discount larger than the subtotal gives 0');
  const noDeposit=quoteTotals([{quantity:1,unit_price:5}]);
  assert.equal(noDeposit.deposit_amount,null);assert.equal(noDeposit.balance,null);
  assert.equal(quoteTotals([{quantity:1,unit_price:100}],{deposit_percent:33.33}).deposit_amount,33.33);
  assert.equal(quoteTotals([{quantity:0.1,unit_price:0.2},{quantity:0.1,unit_price:0.1}]).subtotal,0.03);
});

test('document numbers and labels',()=>{
  assert.equal(docNumber('QUOTE',2026,1),'Q-2026-0001');
  assert.equal(docNumber('PI',2026,12),'PI-2026-0012');
  assert.equal(docNumber('QUOTE',2026,12345),'Q-2026-12345');
  assert.throws(()=>docNumber('INVOICE',2026,1),{code:'CRM_VALUE_INVALID'});
  assert.equal(docLabel('Q-2026-0001',1),'Q-2026-0001');
  assert.equal(docLabel('Q-2026-0001',2),'Q-2026-0001 Rev.2');
  assert.equal(docFileName('Q-2026-0001 Rev.2','xlsx'),'Q-2026-0001_Rev.2.xlsx');
  assert.equal(docFileName('../"evil"\r\n','html'),'evil.html');
});

test('seller details: required name, trimmed, checked limits',()=>{
  const ok=sellerProfileInput({company_name:'  Ningbo Export Co. ',bank_swift:'bkch cn bj',default_incoterm:'fob',default_currency:'eur',email:'sales@example.com'});
  assert.equal(ok.company_name,'Ningbo Export Co.');assert.equal(ok.bank_swift,'BKCHCNBJ');assert.equal(ok.default_incoterm,'FOB');
  assert.equal(ok.default_currency,'EUR');assert.equal(ok.default_validity_days,30);assert.equal(ok.default_deposit_percent,30);
  assert.throws(()=>sellerProfileInput({company_name:' '}),{code:'CRM_VALUE_REQUIRED',field:'company_name'});
  assert.throws(()=>sellerProfileInput({company_name:'A',email:'not-an-email'}),{field:'email'});
  assert.throws(()=>sellerProfileInput({company_name:'A',bank_swift:'ABC'}),{field:'bank_swift'});
  assert.throws(()=>sellerProfileInput({company_name:'A',default_validity_days:0}),{field:'default_validity_days'});
  assert.throws(()=>sellerProfileInput({company_name:'A',default_validity_days:366}),{field:'default_validity_days'});
  assert.throws(()=>sellerProfileInput({company_name:'A',default_deposit_percent:120}),{field:'default_deposit_percent'});
  assert.throws(()=>sellerProfileInput({company_name:'A',address:'x'.repeat(501)}),{field:'address'});
});

test('print HTML: escapes every value, English titles, bank details, draft watermark',()=>{
  const evil='<script>alert(1)</script><img src=x onerror=alert(2)>';
  const html=renderQuoteHtml(issued({lines:[{position:1,product_name:evil,model:'"><b>',description:'a & b\nline 2',unit:'pcs',quantity:2,unit_price:1.5,amount:3}],
    buyer:{company_name:'Buyer </title><script>x()</script>'},notes:'<i>note</i>'}),{nonce:'abc123'});
  assert.ok(!html.includes(evil));assert.ok(!html.includes('<img'));assert.ok(!html.includes('<b>'));assert.ok(!html.includes('<i>note'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.equal((html.match(/<script/g)||[]).length,1,'only the print-button script');
  assert.match(html,/<script nonce="abc123">/);
  assert.ok(!/https?:\/\//.test(html),'no external resources');
  assert.match(html,/QUOTATION/);assert.match(html,/Q-2026-0001/);assert.match(html,/07 Dec 2026/);assert.match(html,/06 Jan 2027/);
  assert.match(html,/a &amp; b<br>line 2/);
  assert.match(html,/Bank details/,'a quote shows bank details when present');
  assert.ok(!html.includes('class="watermark"'));
  assert.match(html,/@page\{size:A4/);assert.match(html,/@media print\{[^}]*\}[^@]*\.toolbar\{display:none\}/s);
  const draft=renderQuoteHtml(issued({status:'DRAFT',issued_at:null,seller:null}),{now:new Date('2026-12-08T00:00:00Z')});
  assert.match(draft,/class="watermark"[^>]*><span>DRAFT<\/span>/);
  assert.match(draft,/08 Dec 2026/,'a draft carries today’s date');
  assert.ok(!draft.includes('<script'),'no script without a nonce');
  const noBank=renderQuoteHtml(issued({seller:{company_name:'S'}}));
  assert.ok(!noBank.includes('Bank details'),'a quote without bank details leaves the section out');
  const pi=renderQuoteHtml(issued({doc_type:'PI',doc_no:'PI-2026-0003',revision:2,deposit_percent:30,deposit_amount:37.5,balance:87.5,seller:{company_name:'S'}}));
  assert.match(pi,/PROFORMA INVOICE/);assert.match(pi,/PI-2026-0003 Rev\.2/);assert.match(pi,/Deposit 30%/);assert.match(pi,/37\.50/);assert.match(pi,/87\.50/);
  assert.match(pi,/Bank details/,'a PI always shows the bank section');
  const voided=renderQuoteHtml(issued({status:'VOID',status_reason:'Replaced by Rev.2'}));
  assert.match(voided,/<span>VOID<\/span>/);assert.match(voided,/Replaced by Rev\.2/);
  assert.equal(documentDate('2026-03-05'),'05 Mar 2026');
});

test('workbook: one sheet, numbers as numbers, total present',async()=>{
  const buffer=await buildQuoteWorkbook(issued({discount_amount:5,total:120,subtotal:125}));
  const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(buffer);
  assert.equal(workbook.worksheets.length,1);
  const sheet=workbook.worksheets[0];
  const values=[];sheet.eachRow(row=>values.push(row.values.slice(1)));
  const lineRow=values.find(row=>row[1]==='Cotton dress');
  assert.equal(lineRow[4],10);assert.equal(lineRow[6],12.5);assert.equal(lineRow[7],125);
  const total=values.find(row=>String(row[6]||'').startsWith('Total'));
  assert.equal(total[7],120);
  assert.ok(values.some(row=>row[6]==='Discount'&&row[7]===-5));
});

test('page helpers: live totals, request body, status names, markup escapes',()=>{
  assert.deepEqual(Object.fromEntries(Object.entries(QUOTE_STATUS).map(([key,[zh,en]])=>[key,`${zh} ${en}`])),
    {DRAFT:'草稿 Draft',ISSUED:'已出具 Issued',ACCEPTED:'已接受 Accepted',DECLINED:'已拒绝 Declined',VOID:'已作废 Void'});
  const preview=quoteTotalsPreview([{quantity:'3',unit_price:'1.005'},{quantity:'',unit_price:'5'}],{discount_amount:'1',extra_charges:'',deposit_percent:'50'});
  assert.equal(preview.lines[0],3.02);assert.equal(preview.lines[1],null);assert.equal(preview.total,2.02);assert.equal(preview.deposit_amount,1.01);
  const card=quoteCardMarkup({items:[issued({buyer:{company_name:'<b>x</b>'},doc_no:'Q-2026-<i>'})],seller_profile_ready:false});
  assert.ok(!card.includes('<i>'));assert.match(card,/已出具/);assert.match(card,/data-seller-open/);
  assert.match(quoteCardMarkup({items:[],seller_profile_ready:true}),/还没有报价单/);
  const editor=quoteEditorMarkup({...issued({status:'DRAFT',editable:true}),lines:[{product_name:'"><script>',quantity:1,unit_price:2,amount:2}]});
  assert.ok(!editor.includes('"><script>'));
  for(const action of ['save','issue','print','void'])assert.match(editor,new RegExp(`data-quote-action="${action}"`));
  const issuedEditor=quoteEditorMarkup(issued({editable:false}));
  for(const action of ['print','xlsx','accept','decline','void','revise','pi'])assert.match(issuedEditor,new RegExp(`data-quote-action="${action}"`));
  assert.ok(!/data-quote-action="save"/.test(issuedEditor));
  const piEditor=quoteEditorMarkup(issued({doc_type:'PI',status:'ACCEPTED',editable:false}));
  assert.ok(!/data-quote-action="pi"/.test(piEditor),'a PI cannot become a PI');
  assert.ok(/data-tip=/.test(issuedEditor));
  // Request body from a form-like object
  const body=quoteBody({currency:'usd',incoterm:'FOB',port:' Ningbo ',deposit_percent:'',discount_amount:'',extra_charges:'5',buyer:{company_name:' B '},
    lines:[{product_name:' Dress ',model:'',quantity:'2',unit_price:'3.5',unit:'',description:''},{product_name:'',model:'',quantity:'',unit_price:'',unit:'',description:''}]});
  assert.equal(body.body.currency,'USD');assert.equal(body.body.port,'Ningbo');assert.equal(body.body.deposit_percent,null);assert.equal(body.body.extra_charges,5);
  assert.equal(body.body.lines.length,1,'an empty row is dropped');assert.equal(body.body.lines[0].quantity,2);
  assert.ok(quoteBody({currency:'USD',lines:[{product_name:'',quantity:'1',unit_price:'1'}]}).problem,'a row with numbers but no product name');
  assert.ok(quoteBody({currency:'USD',lines:[{product_name:'A',quantity:'0',unit_price:'1'}]}).problem);
  // Seller form
  assert.match(sellerFormMarkup({exists:false,company_name:'<x>'}),/&lt;x&gt;/);
  assert.deepEqual(sellerBody({company_name:' A ',default_validity_days:'45',default_deposit_percent:'',email:''}).body,
    {company_name:'A',default_validity_days:45,default_deposit_percent:null,email:null});
  assert.ok(sellerBody({company_name:' '}).problem);
});
