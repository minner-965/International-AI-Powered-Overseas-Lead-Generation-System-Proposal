// HS codes (Harmonized System 2022, WCO) used for trade signals per SIM category code.
// SIM's first mapping, to be reviewed: apparel follows HS chapters 61 (knitted) and 62 (woven);
// the general-merchandise codes cover common household goods only. A user may always enter
// their own HS codes instead (4 or 6 digits).
const HS=Object.freeze({
  DRESSES:['610441','610442','610443','610444','610449','620441','620442','620443','620444','620449'],
  TOPS:['6106','6206'],
  SKIRTS:['610451','610452','610453','610459','620451','620452','620453','620459'],
  TROUSERS:['610461','610462','610463','610469','620461','620462','620463','620469'],
  PANTS:['610461','610462','610463','610469','620461','620462','620463','620469'],
  SHORTS:['610461','610462','610463','610469','620461','620462','620463','620469'],
  OUTERWEAR:['6102','6202'],
  KNITWEAR:['6110'],
  WOMENSWEAR:['6104','6106','6204','6206'],
  ACTIVEWEAR:['6112','6211'],
  SWIMWEAR:['611241','611249','621112'],
  UNDERWEAR:['6108','6212'],
  SLEEPWEAR:['610831','610832','610839','620821','620822','620829'],
  LOUNGEWEAR:['6108','6208'],
  HOMEWARE:['3924','6912','7323','6302'],
  HOME_AND_LIVING:['3924','6912','7323','6302','9405'],
  HOUSEHOLD_GOODS:['3924','6912','7323','6302'],
  DAILY_USE_GOODS:['3924','3926','7323','9603'],
  GENERAL_MERCHANDISE:['3924','6912','7323','6302','9503'],
  NON_FOOD:['3924','6912','7323','6302','9503']
});

export const HS_CODE=/^\d{4}(?:\d{2})?$/;
export function hsCodesFor(category){return [...(HS[String(category||'').toUpperCase()]||[])];}
export function knownCategories(){return Object.keys(HS);}

/** Clean user input: 4 or 6 digit codes, dots/spaces removed, at most 12, no duplicates. */
export function normalizeHsCodes(value){
  const list=Array.isArray(value)?value:String(value||'').split(/[\s,，;；]+/);
  const out=[];
  for(const item of list){
    const code=String(item||'').replace(/[.\s]/g,'');
    if(!code)continue;
    if(!HS_CODE.test(code))throw Object.assign(new Error(`HS code ${code} must have 4 or 6 digits`),{code:'SIGNAL_HS_INVALID',status:400});
    if(!out.includes(code))out.push(code);
  }
  if(out.length>12)throw Object.assign(new Error('Use at most 12 HS codes'),{code:'SIGNAL_HS_TOO_MANY',status:400});
  return out;
}

/** True when an HS code reported for a company falls under one of the category codes (prefix match either way). */
export function hsMatches(reported,categoryCodes){
  const code=String(reported||'').replace(/\D/g,'');
  if(code.length<4)return false;
  return categoryCodes.some(item=>code.startsWith(item)||item.startsWith(code.slice(0,Math.max(4,Math.min(code.length,6)))));
}
