// 企业微信群机器人 / WeCom group robot (migration 083). A group owner adds a robot to a WeCom group and copies
// its webhook address; messages are posted to that address as markdown. Documented limits: 20 messages
// per minute per robot, markdown content up to 4096 bytes (UTF-8).
//
// SSRF guard: only https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=<key> is accepted (no other host,
// port, path, user info, fragment or extra parameters), and redirects are never followed.
export const WECOM_HOST='qyapi.weixin.qq.com';
export const WECOM_CONTENT_MAX_BYTES=4000;
const WEBHOOK=/^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=([A-Za-z0-9-]{8,64})$/;
const fail=(code,message,status=422,extra={})=>Object.assign(new Error(message),{code,status,...extra});

/** Validates a pasted webhook address -> {url, key, hint}. Throws WECOM_WEBHOOK_INVALID (422). */
export function validateWebhookUrl(value){
  const raw=String(value??'').trim();
  const invalid=()=>fail('WECOM_WEBHOOK_INVALID','Paste the webhook address of a WeCom group bot (https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…)',422,{field:'webhook_url'});
  const match=raw.length<=200?WEBHOOK.exec(raw):null;
  if(!match)throw invalid();
  // Second check with the URL parser: the strict pattern above already excludes encoded or unusual forms.
  let parsed;
  try{parsed=new URL(raw);}catch{throw invalid();}
  if(parsed.protocol!=='https:'||parsed.hostname!==WECOM_HOST||parsed.port!==''||parsed.username!==''||parsed.password!==''
    ||parsed.pathname!=='/cgi-bin/webhook/send'||parsed.hash!==''||[...parsed.searchParams.keys()].join(',')!=='key'
    ||parsed.searchParams.get('key')!==match[1])throw invalid();
  const key=match[1];
  return{url:`https://${WECOM_HOST}/cgi-bin/webhook/send?key=${key}`,key,hint:`…${key.slice(-4)}`};
}

/**
 * User-supplied text (company names, subjects) made safe for one markdown line: control characters and
 * line breaks become spaces, markdown/HTML markers are removed, length is capped.
 */
const LINE_SEPARATORS=new RegExp(`[${String.fromCharCode(0x2028,0x2029)}]`,'g');
export function plainText(value,max=120){
  const cleaned=String(value??'').replace(LINE_SEPARATORS,' ').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/[<>`*_#[\]~|\\]/g,' ')
    .replace(/\s+/g,' ').trim();
  const chars=Array.from(cleaned);
  return chars.length>max?`${chars.slice(0,max-1).join('').trimEnd()}…`:cleaned;
}

/** Cuts a string to at most maxBytes of UTF-8 without splitting a character; adds … when cut. */
export function truncateUtf8(value,maxBytes=WECOM_CONTENT_MAX_BYTES){
  const text=String(value??'');
  if(Buffer.byteLength(text,'utf8')<=maxBytes)return text;
  const budget=maxBytes-Buffer.byteLength('…','utf8');
  let used=0;let out='';
  for(const char of text){
    const size=Buffer.byteLength(char,'utf8');
    if(used+size>budget)break;
    used+=size;out+=char;
  }
  return `${out}…`;
}

/** Request body for a markdown message (exported for tests). */
export function markdownPayload(content){
  return{msgtype:'markdown',markdown:{content:truncateUtf8(content)}};
}

/**
 * Posts one markdown message. Never throws: returns {ok:true} or {ok:false, code} where code is
 * WECOM_HTTP_<status>, WECOM_ERRCODE_<n>, WECOM_BAD_RESPONSE, WECOM_TIMEOUT or WECOM_NETWORK.
 * fetchImpl is required (the server passes the platform fetch; tests pass a double).
 */
export async function sendMarkdown({url,content,fetchImpl,timeoutMs=8000}){
  let target;
  try{target=validateWebhookUrl(url).url;}catch{return{ok:false,code:'WECOM_WEBHOOK_INVALID'};}
  if(typeof fetchImpl!=='function')return{ok:false,code:'WECOM_NETWORK'};
  const controller=new AbortController();
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;controller.abort();},Math.max(1,Number(timeoutMs)||8000));
  try{
    const response=await fetchImpl(target,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify(markdownPayload(content)),redirect:'manual',signal:controller.signal});
    const status=Number(response?.status)||0;
    if(status<200||status>=300)return{ok:false,code:`WECOM_HTTP_${status}`};
    let body;
    try{body=await response.json();}catch{return{ok:false,code:timedOut?'WECOM_TIMEOUT':'WECOM_BAD_RESPONSE'};}
    const errcode=Number(body?.errcode);
    if(!Number.isInteger(errcode))return{ok:false,code:'WECOM_BAD_RESPONSE'};
    if(errcode===0)return{ok:true};
    return{ok:false,code:`WECOM_ERRCODE_${errcode}`,message:String(body?.errmsg||'').slice(0,200)};
  }catch(error){
    return{ok:false,code:timedOut||error?.name==='AbortError'||error?.name==='TimeoutError'?'WECOM_TIMEOUT':'WECOM_NETWORK'};
  }finally{clearTimeout(timer);}
}
