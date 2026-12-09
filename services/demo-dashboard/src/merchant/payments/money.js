// Money helpers shared by the payment providers and plan checks (migration 084).
// Amounts are kept as numeric(14,2) in the database; providers want them in their own form.

// Stripe charges these in whole units (docs.stripe.com/currencies, "Zero-decimal currencies").
export const ZERO_DECIMAL=Object.freeze(['BIF','CLP','DJF','GNF','JPY','KMF','KRW','MGA','PYG','RWF','VND','VUV','XAF','XOF','XPF']);
// Whole units only, but Stripe still expects them written with two decimals ("500" = 5 ISK).
export const WHOLE_TWO_DECIMAL=Object.freeze(['ISK','UGX']);
// Three-decimal currencies: Stripe wants thousandths, and the last digit must be 0.
export const THREE_DECIMAL=Object.freeze(['BHD','JOD','KWD','OMR','TND']);

/** Whole units only for this currency (a plan price must then have no fraction). */
export const wholeUnitsOnly=currency=>ZERO_DECIMAL.includes(currency)||WHOLE_TWO_DECIMAL.includes(currency);

/** Amount in cents (integer) from a number or a numeric string with at most two decimals; null when invalid. */
export function cents(value){
  const text=typeof value==='number'?value.toFixed(2):String(value??'').trim();
  const match=/^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(text);
  if(!match)return null;
  return Number(match[1])*100+Number((match[2]||'').padEnd(2,'0'));
}
/** '1999.00' style text from cents. */
export const decimalText=value=>{const c=Math.round(Number(value));return `${Math.floor(c/100)}.${String(c%100).padStart(2,'0')}`;};
/** The same amount? Compares in cents, never as floats. */
export const sameAmount=(a,b)=>{const x=cents(a),y=cents(b);return x!==null&&x===y;};

/** Stripe unit_amount (smallest unit) for an amount; throws for fractions a currency cannot carry. */
export function stripeMinorUnits(amount,currency){
  const code=String(currency||'').toUpperCase();
  const c=cents(amount);
  if(c===null||c<=0)throw Object.assign(new Error('Amount must be positive'),{code:'PAYMENT_AMOUNT_INVALID'});
  if(ZERO_DECIMAL.includes(code)){
    if(c%100)throw Object.assign(new Error(`${code} has no fractional units`),{code:'PAYMENT_AMOUNT_FRACTION'});
    return c/100;
  }
  if(WHOLE_TWO_DECIMAL.includes(code)){
    if(c%100)throw Object.assign(new Error(`${code} has no fractional units`),{code:'PAYMENT_AMOUNT_FRACTION'});
    return c;
  }
  if(THREE_DECIMAL.includes(code))return c*10;
  return c;
}
/** Back from Stripe's smallest unit to cents. */
export function centsFromStripe(minor,currency){
  const code=String(currency||'').toUpperCase();const n=Number(minor);
  if(!Number.isInteger(n))return null;
  if(ZERO_DECIMAL.includes(code))return n*100;
  if(THREE_DECIMAL.includes(code))return n%10?null:n/10;
  return n;
}

/** Calendar months after a date (UTC); the 31st becomes the last day of a shorter month. */
export function addMonths(date,months){
  const d=new Date(date);const day=d.getUTCDate();
  const target=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+months,1,d.getUTCHours(),d.getUTCMinutes(),d.getUTCSeconds()));
  const last=new Date(Date.UTC(target.getUTCFullYear(),target.getUTCMonth()+1,0)).getUTCDate();
  target.setUTCDate(Math.min(day,last));
  return target;
}
