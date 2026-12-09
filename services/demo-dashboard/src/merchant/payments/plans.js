// Payment plans (migration 084): the prices a merchant can pay online, set by the SIM administrator.
// Every save appends the full plan to payment_plan_events. A plan a checkout used is never deleted;
// switching it off (enabled=false) retires it.
import {fail} from '../MerchantService.js';
import {cents,wholeUnitsOnly} from './money.js';
import {ONLINE_PROVIDERS} from './index.js';

const CODE=/^[A-Z0-9_]{2,40}$/;
const text=(value,field,max)=>{const t=String(value??'').trim();if(!t||t.length>max)throw fail('PAYMENT_PLAN_INVALID',`${field} is required (at most ${max} characters)`,422,{field});return t;};

/** Validated plan fields (exported for tests). */
export function planInput(body={}){
  const code=String(body.code??'').trim().toUpperCase();
  if(!CODE.test(code))throw fail('PAYMENT_PLAN_INVALID','Plan code: 2–40 capital letters, digits or _',422,{field:'code'});
  const months=Number(body.months);
  if(!Number.isInteger(months)||months<1||months>36)throw fail('PAYMENT_PLAN_INVALID','Months must be a whole number from 1 to 36',422,{field:'months'});
  const currency=String(body.currency??'').trim().toUpperCase();
  if(!/^[A-Z]{3}$/.test(currency))throw fail('PAYMENT_PLAN_INVALID','Currency must be a 3-letter code such as CNY',422,{field:'currency'});
  const amountCents=cents(body.amount);
  if(amountCents===null||amountCents<=0||amountCents>=100_000_000)throw fail('PAYMENT_PLAN_INVALID','Price must be a positive amount below 1,000,000 with at most two decimals',422,{field:'amount'});
  if(wholeUnitsOnly(currency)&&amountCents%100)throw fail('PAYMENT_PLAN_INVALID',`${currency} prices have no decimals`,422,{field:'amount'});
  const providers=[...new Set((Array.isArray(body.providers)?body.providers:String(body.providers??'').split(',')).map(item=>String(item).trim().toUpperCase()).filter(Boolean))];
  if(!providers.length||providers.some(item=>!ONLINE_PROVIDERS.includes(item)))throw fail('PAYMENT_PLAN_INVALID','Choose Stripe and/or Alipay',422,{field:'providers'});
  if(providers.includes('ALIPAY')&&currency!=='CNY')throw fail('PAYMENT_PLAN_ALIPAY_CNY_ONLY','Alipay takes CNY prices only',422,{field:'providers'});
  const sort=body.sort_order===undefined||body.sort_order===''?0:Number(body.sort_order);
  if(!Number.isInteger(sort)||sort<-1000||sort>1000)throw fail('PAYMENT_PLAN_INVALID','Sort order must be a whole number',422,{field:'sort_order'});
  return{code,name_zh:text(body.name_zh,'name_zh',100),name_en:text(body.name_en,'name_en',100),months,amount:amountCents/100,currency,providers,
    enabled:body.enabled===undefined?true:body.enabled===true||body.enabled==='true',sort_order:sort};
}
export const planView=row=>row&&({code:row.code,name_zh:row.name_zh,name_en:row.name_en,months:Number(row.months),amount:Number(row.amount),currency:String(row.currency).trim(),
  providers:[...(row.providers||[])],enabled:row.enabled===true,sort_order:Number(row.sort_order),updated_by:row.updated_by,updated_at:row.updated_at});

export class PaymentPlanService{
  constructor({pool}){this.pool=pool;}

  async list({enabledOnly=false}={}){
    const rows=(await this.pool.query(`SELECT * FROM leadgen.payment_plans ${enabledOnly?'WHERE enabled':''} ORDER BY sort_order,months,code`)).rows;
    return rows.map(planView);
  }
  async get(code,client=this.pool){
    const row=(await client.query('SELECT * FROM leadgen.payment_plans WHERE code=$1',[String(code||'').trim().toUpperCase()])).rows[0];
    return planView(row)||null;
  }
  /** Creates or replaces one plan; the change is appended to payment_plan_events. */
  async save(body,actor){
    const input=planInput(body);
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      const row=(await client.query(`INSERT INTO leadgen.payment_plans(code,name_zh,name_en,months,amount,currency,providers,enabled,sort_order,updated_by,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())
        ON CONFLICT(code) DO UPDATE SET name_zh=EXCLUDED.name_zh,name_en=EXCLUDED.name_en,months=EXCLUDED.months,amount=EXCLUDED.amount,currency=EXCLUDED.currency,
          providers=EXCLUDED.providers,enabled=EXCLUDED.enabled,sort_order=EXCLUDED.sort_order,updated_by=EXCLUDED.updated_by,updated_at=now()
        RETURNING *`,[input.code,input.name_zh,input.name_en,input.months,input.amount,input.currency,input.providers,input.enabled,input.sort_order,actor])).rows[0];
      const plan=planView(row);
      await client.query('INSERT INTO leadgen.payment_plan_events(plan_code,snapshot,changed_by) VALUES($1,$2,$3)',[plan.code,JSON.stringify({...plan,updated_at:undefined}),actor]);
      await client.query('COMMIT');
      return plan;
    }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
  }
  async events(code,limit=20){
    return (await this.pool.query('SELECT plan_code,snapshot,changed_by,changed_at FROM leadgen.payment_plan_events WHERE plan_code=$1 ORDER BY changed_at DESC LIMIT $2',[code,limit])).rows;
  }
}
