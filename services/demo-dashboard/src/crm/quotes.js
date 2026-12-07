// 报价单 / Quotation and 形式发票 / Proforma invoice (migration 083). Per owner (SIM = merchant_id NULL,
// or one merchant), for a company the caller can see. A DRAFT can be edited; issuing freezes it (seller
// snapshot, buyer, lines, totals) and the database refuses later content changes. After issuing:
// ACCEPTED / DECLINED (reason) / VOID (reason). A change to an issued quote is a new revision (same number,
// Rev.N); a PI can be made from an issued or accepted quote. Every action is recorded in crm_quote_events.
import {companyVisible,companyScopeSql} from '../merchant/scope.js';
import {INCOTERMS,sellerView} from './sellerProfile.js';
export {INCOTERMS};

const fail=(code,message,status=400,extra={})=>Object.assign(new Error(message),{code,status,...extra});
export const DOC_TYPES=Object.freeze(['QUOTE','PI']);
export const QUOTE_STATUSES=Object.freeze(['DRAFT','ISSUED','ACCEPTED','DECLINED','VOID']);
export const MAX_QUOTE_LINES=200;
export const BUYER_FIELDS=Object.freeze({company_name:200,contact_name:200,email:320,phone:60,address:500,country:100,website:300,tax_id:100});
const HEADER_TEXT=Object.freeze({port:100,payment_terms:500,delivery_time:200,extra_charges_label:100,notes:2000});
const MAX_MONEY=1e12-0.01; // numeric(14,2)
const MAX_QUANTITY=1e9;
const MAX_UNIT_PRICE=1e9;
const DAY=86_400_000;

// ---------- pure helpers ----------
const textValue=(value,field,max,{required=false}={})=>{
  if(value===undefined||value===null||value===''){if(required)throw fail('CRM_VALUE_REQUIRED',`${field} is required`,400,{field});return null;}
  if(typeof value!=='string'&&typeof value!=='number')throw fail('CRM_VALUE_INVALID',`${field} must be text`,400,{field});
  const trimmed=String(value).replace(/\r\n?/g,'\n').trim();
  if(!trimmed){if(required)throw fail('CRM_VALUE_REQUIRED',`${field} is required`,400,{field});return null;}
  if(trimmed.length>max)throw fail('CRM_VALUE_INVALID',`${field} is too long (at most ${max} characters)`,400,{field});
  return trimmed;
};
const numberValue=(value,field,{min=0,max,exclusiveMin=false,decimals,fallback})=>{
  if(value===undefined||value===null||value===''){if(fallback!==undefined)return fallback;throw fail('CRM_VALUE_REQUIRED',`${field} is required`,400,{field});}
  const number=typeof value==='number'?value:Number(String(value).trim());
  if(!Number.isFinite(number)||(exclusiveMin?number<=min:number<min)||number>max)
    throw fail('CRM_VALUE_INVALID',`${field} must be ${exclusiveMin?'greater than':'at least'} ${min}${max?` and at most ${max}`:''}`,400,{field});
  const factor=10**decimals;
  return Math.round(number*factor)/factor;
};
const dateValue=(value,field)=>{
  if(value===undefined||value===null||value==='')return null;
  const textDate=String(value).trim();
  if(!/^\d{4}-\d{2}-\d{2}$/.test(textDate)||Number.isNaN(Date.parse(`${textDate}T00:00:00Z`))||new Date(`${textDate}T00:00:00Z`).toISOString().slice(0,10)!==textDate)
    throw fail('CRM_VALUE_INVALID',`${field} must be a date (YYYY-MM-DD)`,400,{field});
  return textDate;
};

/** Validates one line; returns {product_name, model, description, unit, quantity, unit_price}. */
export function quoteLineInput(line,index){
  if(!line||typeof line!=='object')throw fail('CRM_VALUE_INVALID',`Line ${index+1} is not valid`,400,{field:`lines.${index}`});
  return{product_name:textValue(line.product_name,`lines.${index}.product_name`,200,{required:true}),
    model:textValue(line.model,`lines.${index}.model`,100),
    description:textValue(line.description,`lines.${index}.description`,1000),
    unit:textValue(line.unit,`lines.${index}.unit`,20),
    quantity:numberValue(line.quantity,`lines.${index}.quantity`,{min:0,exclusiveMin:true,max:MAX_QUANTITY,decimals:3}),
    unit_price:numberValue(line.unit_price,`lines.${index}.unit_price`,{min:0,max:MAX_UNIT_PRICE,decimals:4})};
}

/**
 * Validates a quote body (header, buyer and lines). `requireLines` (default true) asks for 1..200 lines;
 * a draft may be saved with none. Returns normalized values; totals come from quoteTotals.
 */
export function quoteInput(body={},{requireLines=true}={}){
  if(!body||typeof body!=='object'||Array.isArray(body))throw fail('CRM_VALUE_INVALID','Body must be an object');
  const currency=String(body.currency??'').trim().toUpperCase();
  if(!/^[A-Z]{3}$/.test(currency))throw fail('CRM_VALUE_INVALID','Currency must be a 3-letter code such as USD',400,{field:'currency'});
  let incoterm=textValue(body.incoterm,'incoterm',20);
  if(incoterm){incoterm=incoterm.toUpperCase();if(!INCOTERMS.includes(incoterm))throw fail('CRM_VALUE_INVALID',`Incoterm must be one of ${INCOTERMS.join(', ')}`,400,{field:'incoterm'});}
  const out={currency,incoterm};
  for(const [field,max] of Object.entries(HEADER_TEXT))out[field]=textValue(body[field],field,max);
  out.valid_until=dateValue(body.valid_until,'valid_until');
  out.deposit_percent=body.deposit_percent===undefined||body.deposit_percent===null||body.deposit_percent===''?null
    :numberValue(body.deposit_percent,'deposit_percent',{min:0,max:100,decimals:2});
  out.discount_amount=numberValue(body.discount_amount,'discount_amount',{min:0,max:MAX_MONEY,decimals:2,fallback:0});
  out.extra_charges=numberValue(body.extra_charges,'extra_charges',{min:0,max:MAX_MONEY,decimals:2,fallback:0});
  const buyerBody=body.buyer&&typeof body.buyer==='object'&&!Array.isArray(body.buyer)?body.buyer:{};
  out.buyer={};
  for(const [field,max] of Object.entries(BUYER_FIELDS)){const value=textValue(buyerBody[field],`buyer.${field}`,max);if(value)out.buyer[field]=value;}
  const lines=body.lines===undefined||body.lines===null?[]:body.lines;
  if(!Array.isArray(lines))throw fail('CRM_VALUE_INVALID','Lines must be a list',400,{field:'lines'});
  if(lines.length>MAX_QUOTE_LINES)throw fail('CRM_VALUE_INVALID',`At most ${MAX_QUOTE_LINES} lines`,400,{field:'lines'});
  if(requireLines&&!lines.length)throw fail('CRM_QUOTE_LINES_REQUIRED','Add at least one product line',400,{field:'lines'});
  out.lines=lines.map(quoteLineInput);
  const totals=quoteTotals(out.lines,out);
  if(totals.subtotal>MAX_MONEY||totals.total>MAX_MONEY)throw fail('CRM_VALUE_INVALID','The total is too large',400,{field:'lines'});
  return out;
}

const cents=value=>BigInt(Math.round(Number(value||0)*100));
const fromCents=value=>Number(value)/100;
/** Half-up rounding to cents, the same rule used everywhere on quotes. */
export const round2=value=>Math.sign(value)*Math.round((Math.abs(value)+Number.EPSILON)*100)/100;
/** quantity × unit price, rounded half-up to cents without floating-point drift (3 and 4 decimals in, 2 out). */
export function lineAmount(quantity,unitPrice){
  const q=BigInt(Math.round(Number(quantity)*1000));const p=BigInt(Math.round(Number(unitPrice)*10000));
  return fromCents((q*p+50_000n)/100_000n);
}
/**
 * Totals: each line amount = round2(qty × price); subtotal = sum; total = max(0, subtotal − discount + extra
 * charges); deposit = round2(total × deposit% / 100) (0 without a deposit %); balance = total − deposit.
 */
export function quoteTotals(lines=[],{discount_amount=0,extra_charges=0,deposit_percent=null}={}){
  const withAmounts=lines.map(line=>({...line,amount:lineAmount(line.quantity,line.unit_price)}));
  const subtotal=withAmounts.reduce((sum,line)=>sum+cents(line.amount),0n);
  let total=subtotal-cents(discount_amount)+cents(extra_charges);
  if(total<0n)total=0n;
  const pct=deposit_percent===null||deposit_percent===undefined?null:BigInt(Math.round(Number(deposit_percent)*100));
  const deposit=pct===null?0n:(total*pct+5_000n)/10_000n;
  return{lines:withAmounts,subtotal:fromCents(subtotal),discount_amount:round2(Number(discount_amount||0)),extra_charges:round2(Number(extra_charges||0)),
    total:fromCents(total),deposit_percent:pct===null?null:Number(deposit_percent),deposit_amount:pct===null?null:fromCents(deposit),balance:pct===null?null:fromCents(total-deposit)};
}

/** Q-2026-0001 / PI-2026-0001. */
export function docNumber(type,year,n){
  if(!DOC_TYPES.includes(type))throw fail('CRM_VALUE_INVALID','Document type must be QUOTE or PI',400,{field:'doc_type'});
  return`${type==='PI'?'PI':'Q'}-${year}-${String(n).padStart(4,'0')}`;
}
/** Number with the revision, e.g. "Q-2026-0001 Rev.2" (revision 1 shows the number alone). */
export const docLabel=(docNo,revision=1)=>Number(revision)>1?`${docNo} Rev.${Number(revision)}`:docNo;
/** File name from the document label: letters, digits, dot, dash and underscore only. */
export const docFileName=(label,extension)=>`${String(label||'document').replace(/\s+/g,'_').replace(/[^A-Za-z0-9._-]/g,'').replace(/^[._-]+|[._-]+$/g,'')||'document'}.${extension}`;

const dateOnly=value=>value?new Date(value).toISOString().slice(0,10):null;
const addDays=(date,days)=>new Date(date.getTime()+days*DAY).toISOString().slice(0,10);

// ---------- service ----------
const QUOTE_SELECT=`SELECT q.*,to_char(q.valid_until,'YYYY-MM-DD') valid_until_text FROM leadgen.crm_quotes q`;
const frozenError=error=>/CRM_QUOTE_FROZEN/.test(String(error?.message||''))?fail('CRM_QUOTE_FROZEN','This document is issued and cannot be changed; make a new revision',409):error;

export class QuoteService{
  constructor({pool,now=()=>new Date(),sellerProfiles=null}){this.pool=pool;this.now=now;this.sellerProfiles=sellerProfiles;}
  owner(scope){return scope?.merchantId??null;}

  async sellerRow(scope,queryable=this.pool){
    return(await queryable.query(`SELECT * FROM leadgen.crm_seller_profiles WHERE merchant_id IS NOT DISTINCT FROM $1::uuid`,[this.owner(scope)])).rows[0]||null;
  }

  /** Quote row visible to the caller (owner match and company visible), optionally locked; else 404. */
  async visibleRow(id,scope,queryable=this.pool,{lock=false}={}){
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id||'')))throw fail('CRM_QUOTE_NOT_FOUND','Quote not found',404);
    const row=(await queryable.query(`${QUOTE_SELECT} WHERE q.id=$1 AND q.merchant_id IS NOT DISTINCT FROM $2::uuid${lock?' FOR UPDATE':''}`,[id,this.owner(scope)])).rows[0];
    if(!row||!await companyVisible(queryable,scope,row.company_id))throw fail('CRM_QUOTE_NOT_FOUND','Quote not found',404);
    return row;
  }

  async lines(queryable,quoteId){
    return(await queryable.query(`SELECT position,product_name,model,description,unit,quantity,unit_price,amount FROM leadgen.crm_quote_lines WHERE quote_id=$1 ORDER BY position`,[quoteId])).rows
      .map(row=>({position:row.position,product_name:row.product_name,model:row.model,description:row.description,unit:row.unit,
        quantity:Number(row.quantity),unit_price:Number(row.unit_price),amount:Number(row.amount)}));
  }

  view(row,lines=null,extra={}){
    const totals=quoteTotals(lines||[],{discount_amount:Number(row.discount_amount),extra_charges:Number(row.extra_charges),deposit_percent:row.deposit_percent===null?null:Number(row.deposit_percent)});
    return{id:row.id,company_id:row.company_id,doc_type:row.doc_type,doc_no:row.doc_no,revision:row.revision,label:docLabel(row.doc_no,row.revision),
      status:row.status,editable:row.status==='DRAFT',currency:String(row.currency).trim(),incoterm:row.incoterm,port:row.port,payment_terms:row.payment_terms,
      delivery_time:row.delivery_time,valid_until:row.valid_until_text??dateOnly(row.valid_until),
      deposit_percent:row.deposit_percent===null?null:Number(row.deposit_percent),discount_amount:Number(row.discount_amount),extra_charges:Number(row.extra_charges),
      extra_charges_label:row.extra_charges_label,notes:row.notes,buyer:row.buyer||{},seller:row.seller||null,
      subtotal:Number(row.subtotal),total:Number(row.total),deposit_amount:lines?totals.deposit_amount:null,balance:lines?totals.balance:null,
      previous_id:row.previous_id,source_quote_id:row.source_quote_id,
      created_by:row.created_by,created_at:row.created_at,updated_by:row.updated_by,updated_at:row.updated_at,issued_by:row.issued_by,issued_at:row.issued_at,
      status_reason:row.status_reason,status_changed_by:row.status_changed_by,status_changed_at:row.status_changed_at,
      ...(lines?{lines}:{}),...extra};
  }

  async event(queryable,row,event,actor,detail={}){
    await queryable.query(`INSERT INTO leadgen.crm_quote_events(quote_id,company_id,merchant_id,event,detail,actor) VALUES($1,$2,$3,$4,$5::jsonb,$6)`,
      [row.id,row.company_id,row.merchant_id,event,JSON.stringify(detail),actor]);
  }

  async transaction(run){
    const client=await this.pool.connect();
    try{await client.query('BEGIN');const result=await run(client);await client.query('COMMIT');return result;}
    catch(error){await client.query('ROLLBACK').catch(()=>{});throw frozenError(error);}
    finally{client.release();}
  }

  async allocateNumber(client,scope,docType){
    const year=this.now().getUTCFullYear();
    const n=(await client.query(`INSERT INTO leadgen.crm_quote_counters(owner_key,doc_type,year,last_no)
      VALUES(coalesce($1::uuid,'00000000-0000-0000-0000-000000000000'::uuid),$2,$3,1)
      ON CONFLICT(owner_key,doc_type,year) DO UPDATE SET last_no=leadgen.crm_quote_counters.last_no+1 RETURNING last_no`,[this.owner(scope),docType,year])).rows[0].last_no;
    return docNumber(docType,year,n);
  }

  async insertQuote(client,{companyId,scope,docType,docNo,revision=1,previousId=null,sourceQuoteId=null,input,actor}){
    const totals=quoteTotals(input.lines,input);
    const row=(await client.query(`INSERT INTO leadgen.crm_quotes(company_id,merchant_id,doc_type,doc_no,revision,previous_id,source_quote_id,currency,incoterm,port,
        payment_terms,delivery_time,valid_until,deposit_percent,discount_amount,extra_charges,extra_charges_label,notes,buyer,subtotal,total,created_by,updated_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20,$21,$22,$22) RETURNING *,to_char(valid_until,'YYYY-MM-DD') valid_until_text`,
      [companyId,this.owner(scope),docType,docNo,revision,previousId,sourceQuoteId,input.currency,input.incoterm,input.port,input.payment_terms,input.delivery_time,
        input.valid_until,input.deposit_percent,input.discount_amount,input.extra_charges,input.extra_charges_label,input.notes,JSON.stringify(input.buyer||{}),
        totals.subtotal,totals.total,actor])).rows[0];
    await this.insertLines(client,row.id,totals.lines);
    return row;
  }

  async insertLines(client,quoteId,lines){
    for(const [index,line] of lines.entries())
      await client.query(`INSERT INTO leadgen.crm_quote_lines(quote_id,position,product_name,model,description,unit,quantity,unit_price,amount) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [quoteId,index+1,line.product_name,line.model,line.description,line.unit,line.quantity,line.unit_price,line.amount??lineAmount(line.quantity,line.unit_price)]);
  }

  /** Buyer block from the company (name, country, website) and its first manually entered contact. */
  async buyerDefaults(queryable,companyId){
    const company=(await queryable.query(`SELECT c.company_name,c.country_code,c.country_name,c.website_url,c.normalized_domain,
        (SELECT jsonb_build_object('email',dc.contact_value_normalized,'name',coalesce(dm.person_name,dm.department_name))
          FROM leadgen.decision_maker_contacts dc JOIN leadgen.decision_makers dm ON dm.id=dc.decision_maker_id
          WHERE dc.company_id=c.id AND dc.evidence_origin='MANUAL_ENTRY' ORDER BY dc.created_at LIMIT 1) contact
      FROM leadgen.companies c WHERE c.id=$1`,[companyId])).rows[0];
    if(!company)return{};
    const buyer={company_name:company.company_name,country:company.country_name||company.country_code||null,
      website:company.website_url||(company.normalized_domain?`https://${company.normalized_domain}`:null),
      contact_name:company.contact?.name||null,email:company.contact?.email||null};
    return Object.fromEntries(Object.entries(buyer).filter(([key,value])=>value&&BUYER_FIELDS[key]&&String(value).length<=BUYER_FIELDS[key]));
  }

  /** Terms a new document starts with: the seller's defaults. */
  termDefaults(seller,docType){
    const today=new Date(Date.UTC(this.now().getUTCFullYear(),this.now().getUTCMonth(),this.now().getUTCDate()));
    return{currency:seller?.default_currency?String(seller.default_currency).trim():'USD',incoterm:seller?.default_incoterm||null,port:seller?.default_port||null,
      payment_terms:seller?.default_payment_terms||null,valid_until:addDays(today,Number(seller?.default_validity_days||30)),
      deposit_percent:docType==='PI'?Number(seller?.default_deposit_percent??30):null};
  }

  // ---- reads ----
  async list(companyId,scope=null){
    if(!await companyVisible(this.pool,scope,companyId))throw fail('CRM_COMPANY_NOT_FOUND','Company not found',404);
    const rows=(await this.pool.query(`${QUOTE_SELECT} WHERE q.company_id=$1 AND q.merchant_id IS NOT DISTINCT FROM $2::uuid ORDER BY q.created_at DESC,q.revision DESC LIMIT 200`,
      [companyId,this.owner(scope)])).rows;
    return{items:rows.map(row=>this.view(row)),seller_profile_ready:Boolean(await this.sellerRow(scope))};
  }

  async listAll(scope=null,{status=null,doc_type=null,limit=100}={}){
    const params=[this.owner(scope)];const where=['q.merchant_id IS NOT DISTINCT FROM $1::uuid',companyScopeSql(scope,'q',params,'company_id')];
    if(status){if(!QUOTE_STATUSES.includes(String(status)))throw fail('CRM_VALUE_INVALID','Unknown status',400,{field:'status'});params.push(String(status));where.push(`q.status=$${params.length}`);}
    if(doc_type){if(!DOC_TYPES.includes(String(doc_type)))throw fail('CRM_VALUE_INVALID','Unknown document type',400,{field:'doc_type'});params.push(String(doc_type));where.push(`q.doc_type=$${params.length}`);}
    const max=Math.min(500,Math.max(1,Number.parseInt(limit,10)||100));
    params.push(max);
    const rows=(await this.pool.query(`SELECT q.*,to_char(q.valid_until,'YYYY-MM-DD') valid_until_text,c.company_name FROM leadgen.crm_quotes q JOIN leadgen.companies c ON c.id=q.company_id
      WHERE ${where.join(' AND ')} ORDER BY q.created_at DESC LIMIT $${params.length}`,params)).rows;
    return{items:rows.map(row=>this.view(row,null,{company_name:row.company_name}))};
  }

  async get(id,scope=null){
    const row=await this.visibleRow(id,scope);
    const [lines,seller,events]=await Promise.all([this.lines(this.pool,row.id),this.sellerRow(scope),
      this.pool.query(`SELECT event,detail,actor,created_at FROM leadgen.crm_quote_events WHERE quote_id=$1 ORDER BY created_at DESC LIMIT 50`,[row.id])]);
    const view=this.view(row,lines,{seller_profile_ready:Boolean(seller),events:events.rows});
    // A draft is printed with the current seller details; an issued document keeps its own copy.
    if(!view.seller&&row.status==='DRAFT'&&seller)view.seller=sellerView(seller);
    return view;
  }

  // ---- writes ----
  async createDraft(companyId,body={},actor,scope=null){
    if(!await companyVisible(this.pool,scope,companyId))throw fail('CRM_COMPANY_NOT_FOUND','Company not found',404);
    const docType=String(body?.doc_type||'QUOTE').toUpperCase();
    if(!DOC_TYPES.includes(docType))throw fail('CRM_VALUE_INVALID','Document type must be QUOTE or PI',400,{field:'doc_type'});
    const [seller,buyer]=await Promise.all([this.sellerRow(scope),this.buyerDefaults(this.pool,companyId)]);
    const defaults=this.termDefaults(seller,docType);
    const merged={...defaults,...Object.fromEntries(Object.entries(body||{}).filter(([,value])=>value!==undefined))};
    const typedBuyer=body?.buyer&&typeof body.buyer==='object'?Object.fromEntries(Object.entries(body.buyer).filter(([,value])=>value!==undefined&&value!==null&&String(value).trim()!=='')):{};
    merged.buyer={...buyer,...typedBuyer};
    const input=quoteInput(merged,{requireLines:false});
    const id=await this.transaction(async client=>{
      const docNo=await this.allocateNumber(client,scope,docType);
      const row=await this.insertQuote(client,{companyId,scope,docType,docNo,input,actor});
      await this.event(client,row,'CREATED',actor,{doc_no:docNo,lines:input.lines.length});
      return row.id;
    });
    return this.get(id,scope);
  }

  async updateDraft(id,body={},actor,scope=null){
    await this.transaction(async client=>{
      const row=await this.visibleRow(id,scope,client,{lock:true});
      if(row.status!=='DRAFT')throw fail('CRM_QUOTE_NOT_DRAFT','Only a draft can be edited; make a new revision',409);
      const current=this.view(row,await this.lines(client,row.id));
      const merged={...current,...Object.fromEntries(Object.entries(body||{}).filter(([,value])=>value!==undefined))};
      if(body?.buyer===undefined)merged.buyer=current.buyer;
      const input=quoteInput(merged,{requireLines:false});
      const totals=quoteTotals(input.lines,input);
      await client.query(`UPDATE leadgen.crm_quotes SET currency=$2,incoterm=$3,port=$4,payment_terms=$5,delivery_time=$6,valid_until=$7,deposit_percent=$8,
          discount_amount=$9,extra_charges=$10,extra_charges_label=$11,notes=$12,buyer=$13::jsonb,subtotal=$14,total=$15,updated_by=$16,updated_at=now() WHERE id=$1`,
        [row.id,input.currency,input.incoterm,input.port,input.payment_terms,input.delivery_time,input.valid_until,input.deposit_percent,input.discount_amount,
          input.extra_charges,input.extra_charges_label,input.notes,JSON.stringify(input.buyer),totals.subtotal,totals.total,actor]);
      await client.query('DELETE FROM leadgen.crm_quote_lines WHERE quote_id=$1',[row.id]);
      await this.insertLines(client,row.id,totals.lines);
      await this.event(client,row,'UPDATED',actor,{lines:input.lines.length,total:totals.total});
    });
    return this.get(id,scope);
  }

  async issue(id,actor,scope=null){
    await this.transaction(async client=>{
      const row=await this.visibleRow(id,scope,client,{lock:true});
      if(row.status!=='DRAFT')throw fail('CRM_QUOTE_NOT_DRAFT','Only a draft can be issued',409);
      const seller=await this.sellerRow(scope,client);
      if(!seller)throw fail('CRM_SELLER_PROFILE_REQUIRED','Fill in your seller details (company name, address and bank) before issuing',409);
      const lines=await this.lines(client,row.id);
      if(!lines.length)throw fail('CRM_QUOTE_LINES_REQUIRED','Add at least one product line before issuing',409,{field:'lines'});
      const snapshot={...sellerView(seller),profile_version:seller.version};
      await client.query(`UPDATE leadgen.crm_quotes SET status='ISSUED',seller=$2::jsonb,issued_by=$3,issued_at=$4,updated_by=$3,updated_at=$4 WHERE id=$1`,
        [row.id,JSON.stringify(snapshot),actor,this.now()]);
      await this.event(client,row,'ISSUED',actor,{total:Number(row.total),currency:String(row.currency).trim()});
    });
    return this.get(id,scope);
  }

  async setStatus(id,body={},actor,scope=null){
    const status=String(body?.status||'').toUpperCase();
    if(!['ACCEPTED','DECLINED','VOID'].includes(status))throw fail('CRM_VALUE_INVALID','Status must be ACCEPTED, DECLINED or VOID',400,{field:'status'});
    const reason=textValue(body?.reason,'reason',500);
    if(status!=='ACCEPTED'&&!reason)throw fail('CRM_REASON_REQUIRED','Give a reason',400,{field:'reason'});
    await this.transaction(async client=>{
      const row=await this.visibleRow(id,scope,client,{lock:true});
      const allowed=status==='VOID'?['DRAFT','ISSUED']:['ISSUED'];
      if(!allowed.includes(row.status))throw fail('CRM_QUOTE_STATUS_INVALID',`A ${row.status.toLowerCase()} document cannot become ${status.toLowerCase()}`,409);
      await this.applyStatus(client,row,status,reason,actor);
    });
    return this.get(id,scope);
  }

  async applyStatus(client,row,status,reason,actor,detail={}){
    await client.query(`UPDATE leadgen.crm_quotes SET status=$2,status_reason=$3,status_changed_by=$4,status_changed_at=$5,updated_by=$4,updated_at=$5 WHERE id=$1`,
      [row.id,status,reason,actor,this.now()]);
    await this.event(client,row,status==='VOID'?'VOIDED':status,actor,{from:row.status,...(reason?{reason}:{}),...detail});
  }

  /** New DRAFT revision (same number, revision + 1) of an issued or declined document; an issued one is voided. */
  async revise(id,actor,scope=null){
    const newId=await this.transaction(async client=>{
      const row=await this.visibleRow(id,scope,client,{lock:true});
      if(!['ISSUED','DECLINED'].includes(row.status))throw fail('CRM_QUOTE_STATUS_INVALID','Only an issued or declined document can be revised',409);
      const open=(await client.query(`SELECT 1 FROM leadgen.crm_quotes WHERE previous_id=$1 AND status<>'VOID'`,[row.id])).rowCount;
      if(open)throw fail('CRM_QUOTE_ALREADY_REVISED','A newer revision already exists',409);
      const revision=(await client.query(`SELECT max(revision)::int r FROM leadgen.crm_quotes WHERE owner_key=$1 AND doc_type=$2 AND doc_no=$3`,
        [row.owner_key,row.doc_type,row.doc_no])).rows[0].r+1;
      if(revision>99)throw fail('CRM_QUOTE_REVISION_LIMIT','Too many revisions; start a new quote',409);
      const lines=await this.lines(client,row.id);
      const input=quoteInput({...this.view(row,lines),lines},{requireLines:false});
      const next=await this.insertQuote(client,{companyId:row.company_id,scope,docType:row.doc_type,docNo:row.doc_no,revision,previousId:row.id,
        sourceQuoteId:row.source_quote_id,input,actor});
      await this.event(client,next,'CREATED',actor,{doc_no:row.doc_no,revision,previous_id:row.id});
      await this.event(client,row,'REVISED',actor,{new_quote_id:next.id,revision});
      if(row.status==='ISSUED')await this.applyStatus(client,row,'VOID',`Replaced by Rev.${revision}`,actor,{new_quote_id:next.id});
      return next.id;
    });
    return this.get(newId,scope);
  }

  /** New PI DRAFT (own PI number) from an issued or accepted quotation, with its lines and terms. */
  async toPi(id,actor,scope=null){
    const newId=await this.transaction(async client=>{
      const row=await this.visibleRow(id,scope,client,{lock:true});
      if(row.doc_type!=='QUOTE')throw fail('CRM_QUOTE_STATUS_INVALID','Only a quotation can be turned into a proforma invoice',409);
      if(!['ISSUED','ACCEPTED'].includes(row.status))throw fail('CRM_QUOTE_STATUS_INVALID','Only an issued or accepted quotation can be turned into a proforma invoice',409);
      const seller=await this.sellerRow(scope,client);
      const lines=await this.lines(client,row.id);
      const defaults=this.termDefaults(seller,'PI');
      const input=quoteInput({...this.view(row,lines),lines,valid_until:defaults.valid_until,deposit_percent:defaults.deposit_percent},{requireLines:false});
      const docNo=await this.allocateNumber(client,scope,'PI');
      const pi=await this.insertQuote(client,{companyId:row.company_id,scope,docType:'PI',docNo,sourceQuoteId:row.id,input,actor});
      await this.event(client,pi,'CREATED',actor,{doc_no:docNo,source_quote_id:row.id});
      await this.event(client,row,'CONVERTED_TO_PI',actor,{pi_id:pi.id,pi_doc_no:docNo});
      return pi.id;
    });
    return this.get(newId,scope);
  }

  /** Document for print / Excel; logs EXPORTED for anything past draft. */
  async exportDocument(id,format,actor,scope=null){
    const quote=await this.get(id,scope);
    if(quote.status!=='DRAFT')await this.event(this.pool,{id:quote.id,company_id:quote.company_id,merchant_id:this.owner(scope)},'EXPORTED',actor,{format});
    return quote;
  }
}
