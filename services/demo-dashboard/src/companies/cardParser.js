// 名片识别 / Business-card text -> contact fields. Pure functions, no I/O: the OCR text of one card
// (Chinese and/or English; Latin-script cards from the Gulf, Mexico, Brazil, ...) becomes
// {company_name, person_name, title, emails[], phones[], website, address, country_code}, each value
// with a confidence between 0 and 1. The person still checks every field before saving.
// Phone numbers: libphonenumber-js (E.164). Registrable domains: tldts. Free mailboxes: the list in
// src/verification/contactVerificationPolicy.js plus a few Chinese providers. Country names: Node's
// built-in Intl.DisplayNames (en / es / pt / zh) plus common short forms and trade cities.
import {findPhoneNumbersInText,parsePhoneNumberFromString} from 'libphonenumber-js/max';
import {parse as parseHost} from 'tldts';
import validator from 'validator';
import {FREE_WEBMAIL_DOMAINS} from '../verification/contactVerificationPolicy.js';

const CJK='\\u3400-\\u9fff\\uf900-\\ufaff';
const HAS_CJK=new RegExp(`[${CJK}]`);
const CJK_ONLY=new RegExp(`^[${CJK}·]+$`);
const CJK_SPACES=new RegExp(`(?<=[${CJK}（）()])\\s+(?=[${CJK}（）()])`,'g');
const CJK_DIGIT_SPACES=new RegExp(`(?<=[${CJK}])\\s+(?=\\d)|(?<=\\d)\\s+(?=[${CJK}])`,'g');

export const EXTRA_FREE_MAIL=Object.freeze(['foxmail.com','yeah.net','sina.cn','sohu.com','aliyun.com','139.com','189.cn','21cn.com','tom.com',
  'outlook.sa','outlook.com.br','hotmail.com.br','hotmail.com.mx','live.com.br','yahoo.com.cn','yahoo.co.in','rediffmail.com','web.de','gmx.de','naver.com']);
const FREE_MAIL=new Set([...FREE_WEBMAIL_DOMAINS,...EXTRA_FREE_MAIL]);
/** True for gmail, outlook, qq, 163, yahoo.* ... (any yahoo / hotmail / outlook / live country domain too). */
export function isFreeMailDomain(domain){
  const host=String(domain||'').toLowerCase().replace(/^www\./,'');
  if(FREE_MAIL.has(host))return true;
  const root=parseHost(host).domain||host;
  return FREE_MAIL.has(root)||/^(yahoo|hotmail|outlook|live|gmx|yandex)\.[a-z.]+$/.test(root);
}

// ---------- labels ----------
const LABEL_KIND=[
  ['fax',/^(?:fax|f|传真|fx)$/i],
  ['mobile',/^(?:mob|mobile|m|cell|cel|celular|movil|móvil|whatsapp|whats ?app|wa|手机|移动电话|手機|hp)$/i],
  ['phone',/^(?:tel|t|phone|ph|telephone|teléfono|telefono|telefone|fone|office|o|direct|d|电话|座机|電話|热线)$/i],
  ['email',/^(?:e-?mail|email|mail|e|correo|邮箱|电邮|电子邮件|郵箱|電郵)$/i],
  ['web',/^(?:web|website|w|url|site|sitio|网址|网站|網址|主页)$/i],
  ['address',/^(?:add|addr|address|adr|dirección|direccion|dir|endereço|endereco|end|地址|地點|公司地址)$/i],
  ['name',/^(?:name|contact|attn|姓名|联系人)$/i],
  ['title',/^(?:title|position|cargo|职位|职务)$/i],
  ['tax',/^(?:cnpj|cpf|rfc|vat|trn|tax ?id|cr|c\.r|nit|税号)$/i]
];
const LABEL_WORDS='fax|f|传真|fx|mob|mobile|m|cell|cel|celular|movil|móvil|whats ?app|wa|手机|移动电话|手機|hp|tel|t|phone|ph|telephone|teléfono|telefono|telefone|fone|office|o|direct|d|电话|座机|電話|热线|e-?mail|email|mail|e|correo|邮箱|电邮|电子邮件|郵箱|電郵|web|website|w|url|site|sitio|网址|网站|網址|主页|add|addr|address|adr|dirección|direccion|dir|endereço|endereco|end|地址|地點|公司地址|name|contact|attn|姓名|联系人|title|position|cargo|职位|职务|cnpj|cpf|rfc|vat|trn|tax ?id|nit|税号';
// A label is a known word followed by ':' / '.' / '：' (single letters need one), or a long label
// followed by a space and a digit / '+' (e.g. "Tel +971 ...").
const LABEL_AT=new RegExp(`(^|[\\s|/,;])(${LABEL_WORDS})(?:(?:\\s*[:：.]){1,2}\\s*|\\s+(?=[+\\d(]))`,'giu');
function labelKind(word){
  const clean=String(word||'').trim().replace(/[.:：]$/,'');
  return LABEL_KIND.find(([,re])=>re.test(clean))?.[0]||null;
}
/** Labels found in a line with their position: [{kind, index, end}]. Single letters need ':' or '.'. */
function labelsIn(line){
  const out=[];LABEL_AT.lastIndex=0;let match;
  while((match=LABEL_AT.exec(line))){
    const word=match[2];const sep=match[0].slice(match[1].length+word.length);
    if(word.length===1&&!/[:：.]/.test(sep))continue;
    // "Office 1204" is an address, not an office phone, unless a long phone number follows.
    if(/^(office|o|d|direct|end|dir)$/i.test(word)&&!/[:：]/.test(sep)&&!/^\s*\+?[\d\s()-]{8,}/.test(line.slice(match.index+match[0].length)))continue;
    const kind=labelKind(word);
    if(kind)out.push({kind,index:match.index+match[1].length,end:match.index+match[0].length});
  }
  return out;
}
const leadingLabel=line=>{const first=labelsIn(line)[0];return first&&first.index===0?first:null;};
const stripLeadingLabel=line=>{const label=leadingLabel(line);return label?line.slice(label.end).trim():line;};

// ---------- normalisation ----------
/** NFKC (full-width forms), joins Tesseract's spaced Chinese characters, collapses spaces. */
export function normalizeLine(text){
  return String(text??'').normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g,'').replace(/\s+/g,' ').replace(CJK_SPACES,'').replace(CJK_DIGIT_SPACES,'').trim();
}
function inputLines(input){
  const raw=Array.isArray(input)?input:String(input??'').split(/\r?\n/).map(text=>({text}));
  const out=[];
  for(const item of raw){
    const entry=typeof item==='string'?{text:item}:item||{};
    // "Name | Title" or "A  ·  B" on one printed line are separate facts.
    for(const part of String(entry.text??'').split(/\s[|｜•]\s|\s·\s/)){
      const text=normalizeLine(part);
      if(text&&/[\p{L}\p{N}]/u.test(text))out.push({text,ocr:Number.isFinite(entry.confidence)?entry.confidence:null,height:Number(entry.height)||null});
    }
  }
  return out;
}
const round=value=>Math.round(Math.max(0,Math.min(1,value))*100)/100;
const scaled=(base,line)=>round(line?.ocr==null?base:base*Math.max(0.4,Math.min(1,line.ocr/100+0.1)));

// ---------- countries ----------
let countryNames=null;
function countryIndex(){
  if(countryNames)return countryNames;
  countryNames=new Map();
  const letters='ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  for(const locale of ['en','es','pt','zh']){
    let names;try{names=new Intl.DisplayNames([locale],{type:'region'});}catch{continue;}
    for(const a of letters)for(const b of letters){
      const code=a+b;let name;try{name=names.of(code);}catch{continue;}
      if(name&&name!==code&&name.length>=4&&!/unknown|desconocid|desconhecid|未知/i.test(name))countryNames.set(name.toLowerCase(),code);
    }
  }
  const alias={'uae':'AE','u.a.e':'AE','u.a.e.':'AE','emirates':'AE','dubai':'AE','abu dhabi':'AE','sharjah':'AE','ajman':'AE','迪拜':'AE','阿联酋':'AE',
    'ksa':'SA','k.s.a':'SA','saudi':'SA','riyadh':'SA','jeddah':'SA','dammam':'SA','沙特':'SA',
    'méxico':'MX','mexico':'MX','cdmx':'MX','ciudad de méxico':'MX','guadalajara':'MX','monterrey':'MX','墨西哥':'MX',
    'brasil':'BR','são paulo':'BR','sao paulo':'BR','rio de janeiro':'BR','巴西':'BR',
    'usa':'US','u.s.a':'US','u.s.a.':'US','uk':'GB','england':'GB','hong kong':'HK','香港':'HK','台湾':'TW','台灣':'TW','中国':'CN','p.r.china':'CN','p.r. china':'CN','pr china':'CN',
    'doha':'QA','kuwait city':'KW','muscat':'OM','manama':'BH','istanbul':'TR','bogotá':'CO','lima':'PE','santiago':'CL','buenos aires':'AR'};
  for(const[name,code]of Object.entries(alias))countryNames.set(name,code);
  return countryNames;
}
const CN_CITIES=/(北京|上海|广州|深圳|杭州|义乌|宁波|苏州|东莞|佛山|厦门|青岛|天津|温州|泉州|绍兴|南京|成都|武汉|重庆|汕头|中山|无锡|常州|郑州|长沙|福州|合肥|济南|西安|[省市区县镇]\S*[路街道号])/;
/** Country named in an address-like text: {code, matched} or null. Longer names win. */
export function countryInText(text){
  const lower=` ${String(text||'').toLowerCase()} `;
  let best=null;
  for(const[name,code]of countryIndex()){
    const latin=/^[a-z .'-]+$/.test(name);
    const found=latin?new RegExp(`(^|[^a-z])${name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}([^a-z]|$)`).test(lower):lower.includes(name);
    if(found&&(!best||name.length>best.matched.length))best={code,matched:name};
  }
  if(!best&&CN_CITIES.test(text))return{code:'CN',matched:'city'};
  return best;
}
/** Country from a country-code top-level domain (.ae, .com.mx, .co.uk); generic TLDs -> null. */
export function countryFromDomain(domain){
  const suffix=parseHost(String(domain||'')).publicSuffix||'';
  const tld=suffix.split('.').pop();
  if(!tld||tld.length!==2)return null;
  const code=tld==='uk'?'GB':tld.toUpperCase();
  return /^[A-Z]{2}$/.test(code)&&!['EU','TV','IO','CO','ME','AI','CC','WS','FM','AM','TO','LA'].includes(code)?code:null;
}

// ---------- vocabularies ----------
const COMPANY_WORDS=/(?<![a-z])(co\.?,? ?ltd\.?|company|limited|ltd\.?|llc|l\.l\.c\.?|inc\.?|corp\.?|corporation|gmbh|s\.?a\.? de c\.?v\.?|s\.? ?de ?r\.?l\.?|s\.a\.?|s\/a|ltda\.?|me|eireli|s\.r\.l\.?|srl|s\.l\.?|b\.v\.?|plc|pty|fze|fzco|fz-?llc|est\.?|establishment|trading|traders|group|holding|industries|industrial co|enterprises?|international|imports?|exports?|importadora|distribuidora|comercial|comercio|comércio|textiles?|garments?|fashion|apparel|store|stores|mall|wholesale|retail|&\s?co\.?$)(?![a-z])/i;
const STRONG_COMPANY=/(?<![a-z])(co\.?,? ?ltd|limited|ltd|llc|l\.l\.c|inc|corp|corporation|gmbh|s\.?a\.? de c\.?v|ltda|s\.r\.l|b\.v|plc|pty|fze|fzco|fz-?llc|est|establishment|eireli)(?![a-z])\.?/i;
const CN_COMPANY=/(股份有限公司|有限责任公司|有限公司|集团|公司|商行|贸易行|工厂|制衣厂|实业|商贸|进出口|贸易|服饰|服装|百货)/;
const TITLE_WORDS=/(?<![a-z])(manager|director|ceo|cfo|coo|cto|owner|founder|co-founder|president|vice president|vp|buyer|purchasing|procurement|sales|marketing|head of|partner|chairman|general manager|gm|executive|officer|representative|coordinator|supervisor|assistant|consultant|specialist|merchandiser|sourcing|import manager|export manager|gerente|directora?|diretora?|compradora?|compras|ventas|vendas|proprietári[oa]|dueñ[oa]|jefe|jefa|encargad[oa]|socio|sócio|administrador[a]?|representante|comercial manager)(?![a-z])/i;
const CN_TITLE=/(董事长|总经理|副总经理|总裁|总监|经理|主管|主任|部长|采购|销售|业务员|业务|外贸|专员|助理|老板|厂长|店长|负责人|代表|合伙人|董事|创始人|买手)/;
const CN_TITLE_TAIL=/(董事长|副总经理|总经理|总裁|采购总监|销售总监|总监|采购经理|销售经理|业务经理|外贸经理|经理|采购主管|主管|主任|部长|采购员|业务员|外贸专员|专员|助理|老板|厂长|店长|负责人|代表|合伙人|董事|创始人|买手)$/;
const CN_TITLE_HEAD=new RegExp(`^${CN_TITLE_TAIL.source.slice(0,-1)}`);
const ADDRESS_WORDS=/(?<![a-z])(street|st\.|road|rd\.?|avenue|ave\.?|av\.|avenida|boulevard|blvd|building|bldg|tower|floor|fl\.|office|suite|ste\.|unit|p\.?\s?o\.?\s?box|po box|industrial|area|zone|district|block|plot|warehouse|calle|col\.|colonia|c\.p\.|cp|rua|cep|bairro|sala|andar|conj\.|piso|no\.|nº|n°|km|al quoz|jebel ali|deira|city|state)(?![a-z])/i;
const CN_ADDRESS=/(省|市|区|县|镇|路|街|道|号|大厦|大楼|广场|楼|室|园区|工业区|村)/;
const CN_SURNAMES='王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤欧阳司马上官诸葛';
const NAME_PREFIX=/^(mr|mrs|ms|miss|dr|eng|sr|sra|srta|lic|ing|arq|sheikh|sh)\.?\s+/i;
const NAME_PARTICLES=/^(al|el|bin|bint|bin|abu|de|da|do|dos|das|del|la|van|von|der|di|y|e)$/i;

// ---------- emails ----------
function emailsIn(line){
  if(!/[@©®]|\(at\)|\[at\]/i.test(line))return[];
  let text=stripLeadingLabel(line).replace(/[©®]|\s*\((?:at)\)\s*|\s*\[at\]\s*/gi,'@');
  text=text.replace(/\s*@\s*/g,'@').replace(/\s*\.\s*(?=[a-z0-9])/gi,'.');
  // "name@company ae": the dot before the country / generic ending was lost.
  text=text.replace(/(@[a-z0-9-]+(?:\.[a-z0-9-]+)*)\s+(com|net|org|biz|info|[a-z]{2})(?![a-z0-9.@])/gi,'$1.$2');
  const out=[];
  for(const match of text.matchAll(/[a-z0-9][a-z0-9._%+-]*@[a-z0-9][a-z0-9.,-]*[a-z]{2,}/gi)){
    let value=match[0].toLowerCase();const repaired=value!==match[0].toLowerCase()||/[,]/.test(value)||text!==stripLeadingLabel(line);
    value=value.replace(/(@[^@]*?),/g,'$1.').replace(/\.{2,}/g,'.').replace(/[.-]+$/,'');
    if(validator.isEmail(value)&&parseHost(value.split('@')[1]).domain)out.push({value,confidence:repaired?0.8:0.95});
  }
  return out;
}

// ---------- websites ----------
function websiteIn(line,{labelled=false}={}){
  let text=line.replace(/[a-z0-9._%+-]+\s*@\s*[a-z0-9.-]+/gi,' ');
  if(labelled||/^\s*(www|https?:)/i.test(text))text=stripLeadingLabel(text).replace(/\s*\.\s*/g,'.').replace(/,(?=[a-z]{2,}\b)/gi,'.');
  text=text.replace(/\bwww\s*[.,]?\s+(?=[a-z0-9])/gi,'www.').replace(/\bwww,/gi,'www.');
  const re=labelled?/\b((?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,})(\/[^\s]*)?/i:/\b((?:https?:\/\/)?www\.(?:[a-z0-9-]+\.)+[a-z]{2,}|https?:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,})(\/[^\s]*)?/i;
  const match=re.exec(text)||(!labelled&&/^((?:[a-z0-9-]+\.)+[a-z]{2,})$/i.exec(text.trim()));
  if(!match)return null;
  const host=match[1].replace(/^https?:\/\//i,'').toLowerCase();
  const info=parseHost(host);
  if(!info.domain||!info.isIcann||info.isIp)return null;
  const value=host+(match[2]&&match[2]!=='/'?match[2].replace(/[.,;]+$/,''):'');
  return{value,domain:info.domain,confidence:/^(https?:\/\/|www\.)/i.test(match[1])||labelled?0.9:0.7};
}

// ---------- phones ----------
const PHONE_CANDIDATE=/(?<![\p{L}\d])(?:\+|00)?[\s(]*[\dOoIl|][\dOoIl|\s().-]{5,}[\dOoIl|](?![\p{L}\d])/gu;
function fixDigits(text){
  return text.replace(/[Oo](?=[\d\sOo().-]|$)|(?<=[\d\s(.-])[Oo]/g,'0').replace(/[Il|](?=[\d\sIl|().-]|$)|(?<=[\d\s(.-])[Il|]/g,'1');
}
function phonesIn(line,{defaultCountry,lineMeta}){
  const labels=labelsIn(line);
  if(labels.some(label=>label.kind==='tax'||label.kind==='email'||label.kind==='web'))return[];
  const out=[];
  for(const match of line.matchAll(PHONE_CANDIDATE)){
    const raw=match[0].trim();
    const realDigits=(raw.match(/\d/g)||[]).length;
    if(realDigits<5)continue;
    const fixed=fixDigits(raw);
    const digits=fixed.replace(/\D/g,'');
    if(digits.length<7||digits.length>15)continue;
    const before=labels.filter(label=>label.end<=match.index+1).pop();
    if(before&&before.kind==='address')continue;
    if(!before&&ADDRESS_WORDS.test(line)&&!/^\s*\+/.test(raw))continue;
    let explicit=/^\+|^00/.test(fixed.trim());
    const candidates=[explicit?fixed.trim().replace(/^00/,'+'):fixed];
    if(!explicit&&digits.length>=10)candidates.push(`+${digits}`);
    let parsed=null;let usedDefault=false;
    for(const candidate of candidates){
      const value=parsePhoneNumberFromString(candidate,explicit||candidate.startsWith('+')?undefined:defaultCountry);
      if(value?.isValid()){parsed=value;usedDefault=!candidate.startsWith('+');explicit=explicit||candidate.startsWith('+')&&candidate!==candidates[0];break;}
      if(!parsed&&value?.isPossible())parsed=value;
    }
    if(!parsed){
      const found=findPhoneNumbersInText(fixed,{defaultCountry})[0];
      if(found?.number)parsed=found.number;
    }
    if(!parsed)continue;
    const valid=parsed.isValid();
    let kind=before?.kind==='mobile'||before?.kind==='fax'?before.kind:null;
    const type=valid?parsed.getType():undefined;
    if(!kind)kind=type==='MOBILE'?'mobile':type==='FIXED_LINE'?'phone':before?.kind==='phone'?'phone':type==='FIXED_LINE_OR_MOBILE'?'phone':'phone';
    const base=valid?(/^\+|^00/.test(raw.trim())||!usedDefault?0.95:0.8):0.45;
    out.push({value:parsed.number,raw,kind,country_code:parsed.country||null,
      confidence:scaled(raw===fixed?base:base-0.1,lineMeta),explicit_country:/^\+|^00/.test(raw.trim())});
  }
  return out;
}

// ---------- names, titles, companies ----------
function companyScore(text){
  if(HAS_CJK.test(text)){
    if(/(股份有限公司|有限责任公司|有限公司)$/.test(text))return 0.9;
    if(CN_COMPANY.test(text)&&text.length>=4&&!CN_ADDRESS.test(text.replace(CN_COMPANY,'')))return 0.75;
    return 0;
  }
  if(/\d{3,}/.test(text)||text.length<3)return 0;
  if(STRONG_COMPANY.test(text))return 0.9;
  if(COMPANY_WORDS.test(text))return 0.65;
  return 0;
}
function titleScore(text){
  if(HAS_CJK.test(text))return CN_TITLE.test(text)&&text.length<=14?0.8:0;
  if(/\d/.test(text)||text.split(/\s+/).length>7)return 0;
  return TITLE_WORDS.test(text)?0.8:0;
}
function splitCamel(text){
  return text.split(' ').map(word=>/^(Mc|Mac|De|Di|Da|La|Le|Van|Von|O')[A-Z]/.test(word)?word:word.replace(/([a-z]{2,})([A-Z][a-z]+)/g,'$1 $2')).join(' ');
}
function nameScore(text){
  const clean=text.replace(NAME_PREFIX,'');
  if(HAS_CJK.test(clean)){
    if(!CJK_ONLY.test(clean)||clean.length<2||clean.length>4||CN_COMPANY.test(clean)||CN_TITLE.test(clean)||CN_ADDRESS.test(clean.slice(1)))return 0;
    return CN_SURNAMES.includes(clean[0])||CN_SURNAMES.includes(clean.slice(0,2))?0.85:0.5;
  }
  if(/[\d@/:]/.test(clean))return 0;
  const words=clean.split(/\s+/);
  if(words.length<2||words.length>5)return 0;
  if(!words.every(word=>/^[\p{Lu}][\p{L}'.-]*$/u.test(word)||NAME_PARTICLES.test(word)))return 0;
  if(COMPANY_WORDS.test(clean)||TITLE_WORDS.test(clean)||ADDRESS_WORDS.test(clean)||countryInText(clean))return 0;
  return NAME_PREFIX.test(text)?0.85:0.65;
}

/**
 * Parse the OCR text of one business card.
 * input: the text (string) or OCR lines [{text, confidence (0-100)?, height?}].
 * options.defaultCountry: ISO-3166 alpha-2 of the market the user picked (used for numbers written
 * without a country code). Returns plain JSON.
 */
export function parseBusinessCard(input,{defaultCountry=null}={}){
  const lines=inputLines(input);
  const used=new Set();
  const take=index=>used.add(index);
  const result={company_name:null,person_name:null,title:null,emails:[],phones:[],website:null,address:null,country_code:null,
    other_company_names:[],lines:lines.map(line=>line.text)};

  // 1. Emails
  lines.forEach((line,index)=>{
    const found=emailsIn(line.text);
    if(found.length){take(index);for(const email of found)if(!result.emails.some(item=>item.value===email.value))result.emails.push({...email,confidence:scaled(email.confidence,line)});}
  });
  // 2. Website (first one found)
  lines.forEach((line,index)=>{
    const label=leadingLabel(line.text);
    const site=websiteIn(line.text,{labelled:label?.kind==='web'});
    if(site&&!result.website){
      // A bare domain that is just an e-mail's domain repeated is still the website.
      result.website={value:site.value,domain:site.domain,confidence:scaled(site.confidence,line),source:'card'};
      if(label?.kind==='web'||/^\S+$/.test(line.text)||/^(www\.|https?:)/i.test(line.text))take(index);
    }
  });
  // 3. Address (labelled first, then address-looking lines), plus a continuation line.
  let addressIndex=lines.findIndex((line,index)=>!used.has(index)&&leadingLabel(line.text)?.kind==='address');
  let addressBase=0.9;
  if(addressIndex<0){
    addressIndex=lines.findIndex((line,index)=>!used.has(index)&&!emailsIn(line.text).length&&
      ((ADDRESS_WORDS.test(line.text)&&/\d/.test(line.text)&&!/^\s*(tel|mob|fax|t|m|f)\b/i.test(line.text))||(HAS_CJK.test(line.text)&&CN_ADDRESS.test(line.text)&&/\d|号|楼|室/.test(line.text)&&line.text.length>=8&&!CN_COMPANY.test(line.text.slice(-4)))));
    addressBase=0.6;
  }
  if(addressIndex>=0){
    const first=lines[addressIndex];
    let value=stripLeadingLabel(first.text);take(addressIndex);
    const next=lines[addressIndex+1];
    if(next&&!used.has(addressIndex+1)&&!labelsIn(next.text).length&&!emailsIn(next.text).length&&!companyScore(next.text)&&!titleScore(next.text)
      &&(countryInText(next.text)||ADDRESS_WORDS.test(next.text)||/\b\d{4,6}\b/.test(next.text)||/,/.test(next.text))&&!phonesIn(next.text,{defaultCountry,lineMeta:next}).length){
      value=`${value}, ${next.text}`;take(addressIndex+1);
    }
    result.address={value:value.replace(/\s*,\s*,/g,',').slice(0,500),confidence:scaled(addressBase,first)};
  }
  // 4. Country hints before phones: address, then e-mail / website country domain.
  const addressCountry=result.address?countryInText(result.address.value):null;
  const domainCountry=countryFromDomain(result.website?.domain)||result.emails.map(email=>countryFromDomain(email.value.split('@')[1])).find(Boolean)||null;
  const anyCjk=lines.some(line=>HAS_CJK.test(line.text));
  const phoneDefault=(defaultCountry&&/^[A-Z]{2}$/i.test(defaultCountry)?defaultCountry.toUpperCase():null)||addressCountry?.code||domainCountry||(anyCjk?'CN':undefined);
  // 5. Phones
  lines.forEach((line,index)=>{
    if(used.has(index)&&!(addressIndex===index&&labelsIn(line.text).some(label=>['phone','mobile','fax'].includes(label.kind))))return;
    const found=phonesIn(line.text,{defaultCountry:phoneDefault,lineMeta:line});
    if(found.length){take(index);for(const phone of found)if(!result.phones.some(item=>item.value===phone.value))result.phones.push(phone);}
  });
  // 6. Company, title, person from the remaining lines.
  const rest=lines.map((line,index)=>({...line,index})).filter(line=>!used.has(line.index)&&!labelsIn(line.text).some(label=>label.index===0&&!['name','title'].includes(label.kind)));
  const companies=rest.map(line=>({line,score:companyScore(line.text)})).filter(item=>item.score>0).sort((a,b)=>b.score-a.score||a.line.index-b.line.index);
  if(companies.length){
    const best=companies[0];
    result.company_name={value:best.line.text.slice(0,200),confidence:scaled(best.score,best.line)};take(best.line.index);
    result.other_company_names=companies.slice(1).filter(item=>item.score>=0.75).map(item=>item.line.text.slice(0,200));
    for(const item of companies.slice(1))if(item.score>=0.75)take(item.line.index);
  }
  const free=rest.filter(line=>!used.has(line.index));
  // Labelled name / title first.
  for(const line of free){
    const label=leadingLabel(line.text);
    if(label?.kind==='name'&&!result.person_name){result.person_name={value:stripLeadingLabel(line.text),confidence:scaled(0.9,line)};take(line.index);}
    if(label?.kind==='title'&&!result.title){result.title={value:stripLeadingLabel(line.text),confidence:scaled(0.9,line)};take(line.index);}
  }
  // Chinese "张伟 采购经理" / "采购经理 张伟" on one line.
  for(const line of free){
    if(used.has(line.index)||!CJK_ONLY.test(line.text))continue;
    const tail=CN_TITLE_TAIL.exec(line.text);const head=CN_TITLE_HEAD.exec(line.text);
    const pair=tail&&tail.index>=2&&tail.index<=4?[line.text.slice(0,tail.index),tail[0]]:head&&line.text.length-head[0].length>=2&&line.text.length-head[0].length<=4?[line.text.slice(head[0].length),head[0]]:null;
    if(pair&&nameScore(pair[0])>=0.85&&!result.person_name){
      result.person_name={value:pair[0],confidence:scaled(0.8,line)};
      if(!result.title)result.title={value:pair[1],confidence:scaled(0.8,line)};
      take(line.index);
    }
  }
  const titles=free.filter(line=>!used.has(line.index)).map(line=>({line,score:titleScore(line.text)})).filter(item=>item.score>0);
  if(!result.title&&titles.length){result.title={value:titles[0].line.text.slice(0,160),confidence:scaled(titles[0].score,titles[0].line)};take(titles[0].line.index);}
  if(!result.person_name){
    const titleIndex=titles[0]?.line.index;
    const names=free.filter(line=>!used.has(line.index)).map(line=>{
      let score=nameScore(splitCamel(line.text));
      if(score&&titleIndex!=null&&Math.abs(line.index-titleIndex)===1)score=Math.min(0.9,score+0.15);
      return{line,score};
    }).filter(item=>item.score>0).sort((a,b)=>b.score-a.score||a.line.index-b.line.index);
    if(names.length){
      const best=names[0];
      result.person_name={value:splitCamel(best.line.text).replace(NAME_PREFIX,'').slice(0,160),confidence:scaled(best.score,best.line)};take(best.line.index);
    }
  }
  // Company fallback: a remaining line that spells the website / e-mail domain ("Lumen Home" ~ lumenhome.ae).
  const companyDomain=result.website?.domain||result.emails.map(email=>parseHost(email.value.split('@')[1]).domain).find(domain=>domain&&!isFreeMailDomain(domain));
  if(!result.company_name&&companyDomain){
    const stem=companyDomain.split('.')[0].replace(/[^a-z0-9]/g,'');
    const match=lines.find((line,index)=>!used.has(index)&&stem.length>=3&&line.text.toLowerCase().replace(/[^a-z0-9]/g,'').includes(stem));
    if(match){result.company_name={value:match.text.slice(0,200),confidence:scaled(0.55,match)};take(lines.indexOf(match));}
  }
  // 7. Website falls back to the e-mail domain unless it is a free mailbox.
  if(!result.website){
    const business=result.emails.find(email=>!isFreeMailDomain(email.value.split('@')[1]));
    if(business){
      const domain=parseHost(business.value.split('@')[1]).domain;
      if(domain)result.website={value:domain,domain,confidence:round(Math.min(0.7,business.confidence-0.2)),source:'email'};
    }
  }
  // 8. Country: phone with an explicit country code > address > country domain > number parsed with a default.
  const explicitPhone=result.phones.find(phone=>phone.explicit_country&&phone.country_code&&phone.kind!=='fax');
  if(explicitPhone)result.country_code={value:explicitPhone.country_code,confidence:0.85,source:'phone'};
  else if(addressCountry)result.country_code={value:addressCountry.code,confidence:0.8,source:'address'};
  else if(domainCountry)result.country_code={value:domainCountry,confidence:0.6,source:'domain'};
  else if(anyCjk&&!defaultCountry&&result.phones.some(phone=>phone.country_code==='CN'))result.country_code={value:'CN',confidence:0.5,source:'phone'};
  for(const phone of result.phones)delete phone.explicit_country;
  result.unused_lines=lines.filter((line,index)=>!used.has(index)).map(line=>line.text);
  return result;
}
