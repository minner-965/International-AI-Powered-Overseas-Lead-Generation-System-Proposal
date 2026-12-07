// Printable quotation / proforma invoice (standalone HTML, A4) and the same content as .xlsx.
// The document is written in English for overseas buyers. Every value is HTML-escaped; the page has
// inline CSS only, no external resources, and one small inline script (CSP nonce) for the print button.
import ExcelJS from 'exceljs';
import {docLabel} from './quotes.js';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const multiline=value=>esc(value).replace(/\n/g,'<br>');
const MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
/** 2026-12-07 / Date → "07 Dec 2026". */
export function documentDate(value){
  if(!value)return'';
  const text=value instanceof Date?value.toISOString().slice(0,10):String(value).slice(0,10);
  const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if(!match){const date=new Date(value);return Number.isNaN(date.getTime())?'':documentDate(date.toISOString().slice(0,10));}
  return`${match[3]} ${MONTHS[Number(match[2])-1]} ${match[1]}`;
}
export const money=value=>Number(value||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const price=value=>Number(value||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:4});
const qty=value=>Number(value||0).toLocaleString('en-US',{maximumFractionDigits:3});

export const documentTitle=quote=>quote.doc_type==='PI'?'PROFORMA INVOICE':'QUOTATION';
/** Date printed on the document: issue date, or today's date for a draft. */
const printedDate=(quote,now)=>quote.issued_at||(quote.status==='DRAFT'?now:quote.created_at);
const hasBank=seller=>Boolean(seller&&(seller.bank_beneficiary||seller.bank_name||seller.bank_account||seller.bank_swift||seller.bank_address));
const watermark=quote=>quote.status==='DRAFT'?'DRAFT':quote.status==='VOID'?'VOID':null;

/** Rows of the document, shared by the HTML and the workbook. */
export function documentModel(quote,now=new Date()){
  const seller=quote.seller||{};
  const buyer=quote.buyer||{};
  const terms=[];
  if(quote.incoterm||quote.port)terms.push(['Incoterm',[quote.incoterm,quote.port].filter(Boolean).join(' ')]);
  if(quote.payment_terms)terms.push(['Payment terms',quote.payment_terms]);
  if(quote.delivery_time)terms.push(['Delivery time',quote.delivery_time]);
  const totals=[['Subtotal',quote.subtotal]];
  if(Number(quote.discount_amount))totals.push(['Discount',-Number(quote.discount_amount)]);
  if(Number(quote.extra_charges))totals.push([quote.extra_charges_label||'Extra charges',Number(quote.extra_charges)]);
  totals.push([`Total (${quote.currency})`,quote.total,'grand']);
  const deposit=quote.doc_type==='PI'&&quote.deposit_percent!==null&&quote.deposit_percent!==undefined
    ?[[`Deposit ${Number(quote.deposit_percent)}%`,quote.deposit_amount??0],['Balance',quote.balance??quote.total,'balance']]:[];
  const bank=quote.doc_type==='PI'||hasBank(seller)?[['Beneficiary',seller.bank_beneficiary],['Bank',seller.bank_name],['Account no.',seller.bank_account],
    ['SWIFT / BIC',seller.bank_swift],['Bank address',seller.bank_address]]:[];
  return{title:documentTitle(quote),label:docLabel(quote.doc_no,quote.revision),date:documentDate(printedDate(quote,now)),validUntil:documentDate(quote.valid_until),
    seller,buyer,terms,totals,deposit,bank,watermark:watermark(quote)};
}

/** Standalone print-ready HTML. `nonce` (optional) allows the print-button script under a strict CSP. */
export function renderQuoteHtml(quote,{nonce=null,now=new Date()}={}){
  const m=documentModel(quote,now);
  const s=m.seller,b=m.buyer;
  const line=(label,value)=>value?`<div><span class="k">${esc(label)}</span> ${multiline(value)}</div>`:'';
  const sellerBlock=`<div class="seller"><div class="seller-name">${esc(s.company_name||'')}</div>${s.company_name_local?`<div>${esc(s.company_name_local)}</div>`:''}
    ${s.address?`<div>${multiline(s.address)}</div>`:''}${line('Tel',s.phone)}${line('Email',s.email)}${line('Web',s.website)}${line('Tax ID',s.tax_id)}</div>`;
  const meta=[['No.',m.label],['Date',m.date],['Valid until',m.validUntil],['Currency',quote.currency]].filter(([,value])=>value)
    .map(([label,value])=>`<tr><th>${esc(label)}</th><td>${esc(value)}</td></tr>`).join('');
  const buyerBlock=`<section class="party"><h2>Buyer</h2><div class="strong">${esc(b.company_name||'')}</div>${line('Attn',b.contact_name)}
    ${b.address?`<div>${multiline(b.address)}</div>`:''}${line('Country',b.country)}${line('Email',b.email)}${line('Tel',b.phone)}${line('Web',b.website)}${line('Tax ID',b.tax_id)}</section>`;
  const terms=m.terms.length?`<section class="party"><h2>Terms</h2>${m.terms.map(([label,value])=>line(label,value)).join('')}</section>`:'';
  const rows=(quote.lines||[]).map((row,index)=>`<tr><td class="c">${index+1}</td><td>${esc(row.product_name)}</td><td>${esc(row.model||'')}</td>
    <td class="desc">${multiline(row.description||'')}</td><td class="n">${esc(qty(row.quantity))}</td><td class="c">${esc(row.unit||'')}</td>
    <td class="n">${esc(price(row.unit_price))}</td><td class="n">${esc(money(row.amount))}</td></tr>`).join('')
    ||'<tr><td class="c" colspan="8">No items</td></tr>';
  const totals=[...m.totals,...m.deposit].map(([label,value,kind])=>`<tr${kind?` class="${kind}"`:''}><th>${esc(label)}</th><td>${esc(money(value))}</td></tr>`).join('');
  const bankRows=m.bank.filter(([,value])=>value);
  const bank=m.bank.length?`<section class="box"><h2>Bank details</h2>${bankRows.length?bankRows.map(([label,value])=>`<div><span class="k">${esc(label)}</span> ${multiline(value)}</div>`).join(''):'<div>—</div>'}</section>`:'';
  const notes=quote.notes?`<section class="box"><h2>Notes</h2><div>${multiline(quote.notes)}</div></section>`:'';
  const footer=s.footer_note?`<p class="footer-note">${multiline(s.footer_note)}</p>`:'';
  const status=quote.status==='VOID'&&quote.status_reason?`<p class="status-note">VOID — ${esc(quote.status_reason)}</p>`:'';
  const script=nonce?`<script nonce="${esc(nonce)}">document.getElementById('print-button').addEventListener('click',function(){window.print();});</script>`:'';
  return`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(`${m.title} ${m.label}`)}</title>
<style>
@page{size:A4;margin:14mm 12mm}
*{box-sizing:border-box}
html{background:#e2e8f0}
body{margin:0;padding:0 12px 24px;color:#0f172a;font:12px/1.45 "Segoe UI",Arial,"Helvetica Neue",sans-serif}
.page{position:relative;max-width:210mm;margin:0 auto;padding:14mm 12mm;background:#fff;box-shadow:0 1px 3px rgba(15,23,42,.12)}
.toolbar{display:flex;justify-content:flex-end;max-width:210mm;margin:0 auto;padding:12px 0}
.toolbar button{min-height:44px;padding:0 18px;border:1px solid #2563eb;border-radius:8px;background:#2563eb;color:#fff;font:600 14px/1 "Segoe UI",Arial,sans-serif;cursor:pointer}
.toolbar button:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}
header{display:flex;justify-content:space-between;gap:24px;padding-bottom:12px;border-bottom:2px solid #0f172a}
.seller-name{font-size:17px;font-weight:700}
.k{color:#475569}
h1{margin:0 0 6px;font-size:22px;letter-spacing:.06em;text-align:right}
table.meta{margin-left:auto;border-collapse:collapse}
table.meta th{padding:1px 10px 1px 0;color:#475569;font-weight:400;text-align:right}
table.meta td{padding:1px 0;font-weight:600;text-align:right}
.parties{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:14px 0}
.party h2,.box h2{margin:0 0 4px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#475569}
.strong{font-weight:700}
table.lines{width:100%;border-collapse:collapse;margin-top:6px}
table.lines th{padding:6px 5px;border-bottom:1.5px solid #0f172a;background:#f1f5f9;font-size:11px;text-align:left}
table.lines td{padding:6px 5px;border-bottom:1px solid #cbd5e1;vertical-align:top;overflow-wrap:break-word}
.lines-wrap{max-width:100%}
table.lines .n{text-align:right;white-space:nowrap}
table.lines .c{text-align:center}
table.lines .desc{color:#334155}
table.lines thead{display:table-header-group}
table.lines tr{page-break-inside:avoid}
.after{display:grid;grid-template-columns:1fr 260px;gap:20px;margin-top:12px;page-break-inside:avoid}
table.totals{width:100%;border-collapse:collapse}
table.totals th{padding:3px 8px;font-weight:400;text-align:left;color:#334155}
table.totals td{padding:3px 8px;text-align:right;white-space:nowrap}
table.totals tr.grand th,table.totals tr.grand td{border-top:1.5px solid #0f172a;font-weight:700;font-size:13px;color:#0f172a}
table.totals tr.balance th,table.totals tr.balance td{font-weight:700}
.box{margin-top:12px;page-break-inside:avoid}
.footer-note{margin-top:16px;color:#475569;font-size:11px}
.status-note{margin:10px 0 0;color:#b91c1c;font-weight:700}
.sign{display:grid;grid-template-columns:1fr 1fr;gap:40px;margin-top:36px;page-break-inside:avoid}
.sign div{padding-top:6px;border-top:1px solid #0f172a;color:#475569;font-size:11px}
.watermark{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;overflow:hidden}
.watermark span{transform:rotate(-30deg);color:rgba(220,38,38,.13);font-size:120px;font-weight:800;letter-spacing:.1em}
@media (max-width:640px){body{padding:0 0 16px}.toolbar{padding:12px}.page{padding:16px;box-shadow:none}header,.parties,.after,.sign{display:block}h1,table.meta{text-align:left;margin-left:0}.after>div+div,.party+.party,.sign>div+div{margin-top:12px}.lines-wrap{overflow-x:auto}table.lines{min-width:600px}}
@media print{html{background:#fff}body{padding:0}.page{max-width:none;margin:0;padding:0;box-shadow:none}.toolbar{display:none}.lines-wrap{overflow:visible}table.lines{min-width:0}.watermark{position:fixed}}
</style></head>
<body>
<div class="toolbar"><button type="button" id="print-button">Print / Save as PDF</button></div>
<main class="page">
${m.watermark?`<div class="watermark" aria-hidden="true"><span>${esc(m.watermark)}</span></div>`:''}
<header>${sellerBlock}<div><h1>${esc(m.title)}</h1><table class="meta">${meta}</table></div></header>
${status}
<div class="parties">${buyerBlock}${terms}</div>
<div class="lines-wrap"><table class="lines"><colgroup><col style="width:5%"><col style="width:22%"><col style="width:13%"><col><col style="width:8%"><col style="width:6%"><col style="width:10%"><col style="width:12%"></colgroup><thead><tr><th class="c">No.</th><th>Product</th><th>Model</th><th>Description</th><th class="n">Qty</th><th class="c">Unit</th><th class="n">Unit price</th><th class="n">Amount</th></tr></thead>
<tbody>${rows}</tbody></table></div>
<div class="after"><div>${bank}${notes}</div><div><table class="totals">${totals}</table></div></div>
${footer}
<div class="sign"><div>For and on behalf of ${esc(s.company_name||'the seller')}<br>Authorized signature</div><div>Accepted by the buyer<br>Signature, name and date</div></div>
</main>
${script}
</body></html>`;
}

/** The same document as an .xlsx buffer (one sheet, numbers stored as numbers). */
export async function buildQuoteWorkbook(quote,{now=new Date()}={}){
  const m=documentModel(quote,now);
  const workbook=new ExcelJS.Workbook();
  workbook.creator=m.seller.company_name||'Seller';
  workbook.created=now;
  const sheet=workbook.addWorksheet(quote.doc_type==='PI'?'Proforma invoice':'Quotation',{pageSetup:{paperSize:9,orientation:'portrait',fitToPage:true,fitToWidth:1,fitToHeight:0}});
  sheet.columns=[{width:6},{width:28},{width:16},{width:36},{width:10},{width:8},{width:14},{width:16}];
  const numberFormat='#,##0.00';
  const add=(values,style={})=>{const row=sheet.addRow(values);Object.assign(row,style);return row;};
  const title=add([m.title]);title.font={bold:true,size:16};
  if(m.watermark)add([`${m.watermark}${quote.status==='VOID'&&quote.status_reason?` — ${quote.status_reason}`:''}`]).font={bold:true,color:{argb:'FFDC2626'}};
  for(const [label,value] of [['No.',m.label],['Date',m.date],['Valid until',m.validUntil],['Currency',quote.currency]])if(value)add([label,value]).getCell(1).font={bold:true};
  add([]);
  add(['Seller']).font={bold:true};
  for(const value of [m.seller.company_name,m.seller.company_name_local,m.seller.address,m.seller.phone&&`Tel ${m.seller.phone}`,m.seller.email&&`Email ${m.seller.email}`,
    m.seller.website,m.seller.tax_id&&`Tax ID ${m.seller.tax_id}`].filter(Boolean))add(['',value]);
  add(['Buyer']).font={bold:true};
  const b=m.buyer;
  for(const value of [b.company_name,b.contact_name&&`Attn ${b.contact_name}`,b.address,b.country,b.email&&`Email ${b.email}`,b.phone&&`Tel ${b.phone}`,b.website,
    b.tax_id&&`Tax ID ${b.tax_id}`].filter(Boolean))add(['',value]);
  for(const [label,value] of m.terms)add([label,value]).getCell(1).font={bold:true};
  add([]);
  const head=add(['No.','Product','Model','Description','Qty','Unit','Unit price','Amount']);
  head.font={bold:true};
  head.eachCell(cell=>{cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF1F5F9'}};cell.border={bottom:{style:'thin'}};});
  for(const [index,line] of (quote.lines||[]).entries()){
    const row=add([index+1,line.product_name,line.model||'',line.description||'',Number(line.quantity),line.unit||'',Number(line.unit_price),Number(line.amount)]);
    row.getCell(4).alignment={wrapText:true,vertical:'top'};
    row.getCell(5).numFmt='#,##0.###';row.getCell(7).numFmt='#,##0.00##';row.getCell(8).numFmt=numberFormat;
  }
  add([]);
  for(const [label,value,kind] of [...m.totals,...m.deposit]){
    const row=add(['','','','','','',label,Number(value)]);
    row.getCell(8).numFmt=numberFormat;
    if(kind)row.font={bold:true};
  }
  if(m.bank.length){add([]);add(['Bank details']).font={bold:true};const rows=m.bank.filter(([,value])=>value);for(const [label,value] of rows)add([label,value]);if(!rows.length)add(['—']);}
  if(quote.notes){add([]);add(['Notes']).font={bold:true};add(['',quote.notes]).getCell(2).alignment={wrapText:true};}
  if(m.seller.footer_note){add([]);add(['',m.seller.footer_note]).getCell(2).alignment={wrapText:true};}
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
