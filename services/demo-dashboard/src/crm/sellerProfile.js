// 卖方资料 / Seller details printed on quotes and proforma invoices (migration 083). One block per owner
// (SIM = merchant_id NULL, or one merchant). Every save bumps the version and appends a snapshot to
// crm_seller_profile_events. Issuing a quote copies the current block into the quote (seller snapshot).
const fail=(code,message,status=400,extra={})=>Object.assign(new Error(message),{code,status,...extra});

export const INCOTERMS=Object.freeze(['EXW','FCA','FOB','CFR','CIF','CPT','CIP','DAP','DPU','DDP']);
export const SELLER_DEFAULTS=Object.freeze({default_currency:'USD',default_validity_days:30,default_deposit_percent:30});
// Text fields and their maximum lengths (same limits as the table).
export const SELLER_TEXT_FIELDS=Object.freeze({company_name:200,company_name_local:200,address:500,phone:60,email:320,website:300,tax_id:100,
  bank_beneficiary:200,bank_name:200,bank_account:100,bank_swift:20,bank_address:500,default_incoterm:20,default_port:100,default_payment_terms:500,footer_note:1000});
const EMAIL=/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

const text=(body,field,max)=>{
  const value=body[field];
  if(value===undefined||value===null)return null;
  if(typeof value!=='string'&&typeof value!=='number')throw fail('CRM_VALUE_INVALID',`${field} must be text`,400,{field});
  const trimmed=String(value).replace(/\r\n?/g,'\n').trim();
  if(trimmed.length>max)throw fail('CRM_VALUE_INVALID',`${field} is too long (at most ${max} characters)`,400,{field});
  return trimmed||null;
};
const wholeNumber=(value,field,min,max,fallback)=>{
  if(value===undefined||value===null||value==='')return fallback;
  const number=Number(value);
  if(!Number.isInteger(number)||number<min||number>max)throw fail('CRM_VALUE_INVALID',`${field} must be a whole number from ${min} to ${max}`,400,{field});
  return number;
};
const percent=(value,field,fallback)=>{
  if(value===undefined||value===null||value==='')return fallback;
  const number=Number(value);
  if(!Number.isFinite(number)||number<0||number>100)throw fail('CRM_VALUE_INVALID',`${field} must be from 0 to 100`,400,{field});
  return Math.round(number*100)/100;
};

/** Validates and trims a PUT body; returns the row values. */
export function sellerProfileInput(body={}){
  if(!body||typeof body!=='object'||Array.isArray(body))throw fail('CRM_VALUE_INVALID','Body must be an object');
  const out={};
  for(const [field,max] of Object.entries(SELLER_TEXT_FIELDS))out[field]=text(body,field,max);
  if(!out.company_name)throw fail('CRM_VALUE_REQUIRED','Company name is required',400,{field:'company_name'});
  if(out.email&&!EMAIL.test(out.email))throw fail('CRM_VALUE_INVALID','Email address is not valid',400,{field:'email'});
  if(out.bank_swift){out.bank_swift=out.bank_swift.toUpperCase().replace(/\s+/g,'');
    if(!/^[A-Z0-9]{8}([A-Z0-9]{3})?$/.test(out.bank_swift))throw fail('CRM_VALUE_INVALID','SWIFT / BIC has 8 or 11 letters and digits',400,{field:'bank_swift'});}
  if(out.default_incoterm){out.default_incoterm=out.default_incoterm.toUpperCase();
    if(!INCOTERMS.includes(out.default_incoterm))throw fail('CRM_VALUE_INVALID',`Incoterm must be one of ${INCOTERMS.join(', ')}`,400,{field:'default_incoterm'});}
  const currency=String(body.default_currency??SELLER_DEFAULTS.default_currency).trim().toUpperCase();
  if(!/^[A-Z]{3}$/.test(currency))throw fail('CRM_VALUE_INVALID','Currency must be a 3-letter code such as USD',400,{field:'default_currency'});
  out.default_currency=currency;
  out.default_validity_days=wholeNumber(body.default_validity_days,'default_validity_days',1,365,SELLER_DEFAULTS.default_validity_days);
  out.default_deposit_percent=percent(body.default_deposit_percent,'default_deposit_percent',SELLER_DEFAULTS.default_deposit_percent);
  return out;
}

const COLUMNS=[...Object.keys(SELLER_TEXT_FIELDS),'default_currency','default_validity_days','default_deposit_percent'];
/** Row → API view (and the seller snapshot stored on an issued quote). */
export function sellerView(row){
  if(!row)return null;
  const out={};
  for(const key of COLUMNS)out[key]=row[key]??null;
  out.default_currency=String(row.default_currency||SELLER_DEFAULTS.default_currency).trim();
  out.default_validity_days=Number(row.default_validity_days??SELLER_DEFAULTS.default_validity_days);
  out.default_deposit_percent=Number(row.default_deposit_percent??SELLER_DEFAULTS.default_deposit_percent);
  return out;
}

export class SellerProfileService{
  constructor({pool}){this.pool=pool;}
  owner(scope){return scope?.merchantId??null;}

  /** The owner's row (or null) on any queryable. */
  async row(scope,queryable=this.pool){
    return(await queryable.query(`SELECT * FROM leadgen.crm_seller_profiles WHERE merchant_id IS NOT DISTINCT FROM $1::uuid`,[this.owner(scope)])).rows[0]||null;
  }

  async get(scope=null){
    const row=await this.row(scope);
    if(!row)return{exists:false,version:0,updated_by:null,updated_at:null,...sellerView({...SELLER_DEFAULTS})};
    return{exists:true,version:row.version,updated_by:row.updated_by,updated_at:row.updated_at,...sellerView(row)};
  }

  async save(body,actor,scope=null){
    const input=sellerProfileInput(body||{});
    const owner=this.owner(scope);
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      const current=(await client.query(`SELECT version FROM leadgen.crm_seller_profiles WHERE merchant_id IS NOT DISTINCT FROM $1::uuid FOR UPDATE`,[owner])).rows[0];
      if(body?.expected_version!==undefined&&body?.expected_version!==null&&Number(body.expected_version)!==Number(current?.version||0))
        throw fail('CRM_VERSION_CONFLICT','The seller details were changed by someone else',409);
      const values=COLUMNS.map(key=>input[key]);
      if(current){
        const sets=COLUMNS.map((key,index)=>`${key}=$${index+2}`).join(',');
        await client.query(`UPDATE leadgen.crm_seller_profiles SET ${sets},version=version+1,updated_by=$${COLUMNS.length+2},updated_at=now()
          WHERE merchant_id IS NOT DISTINCT FROM $1::uuid`,[owner,...values,actor]);
      }else{
        await client.query(`INSERT INTO leadgen.crm_seller_profiles(merchant_id,${COLUMNS.join(',')},updated_by)
          VALUES($1,${COLUMNS.map((_,index)=>`$${index+2}`).join(',')},$${COLUMNS.length+2})`,[owner,...values,actor]);
      }
      await client.query(`INSERT INTO leadgen.crm_seller_profile_events(merchant_id,snapshot,changed_by) VALUES($1,$2::jsonb,$3)`,[owner,JSON.stringify(input),actor]);
      await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    return this.get(scope);
  }
}
