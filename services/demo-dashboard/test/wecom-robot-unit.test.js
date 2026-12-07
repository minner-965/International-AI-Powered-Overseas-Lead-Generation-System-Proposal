// WeCom group robot client: webhook address guard, payload, truncation, error mapping and timeout.
// Every request goes to an injected fetch double; the global fetch must never be used.
import test from 'node:test';
import assert from 'node:assert/strict';
import {markdownPayload,plainText,sendMarkdown,truncateUtf8,validateWebhookUrl,WECOM_CONTENT_MAX_BYTES} from '../src/notify/wecomRobot.js';
import {groupNotifyBody,groupNotifyErrorText,groupNotifyMarkup} from '../public/ui/v4/group-notify.js';

const KEY='693a91f6-7xxx-4bc4-97a0-0ec2sifa5aaa';
const URL_OK=`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}`;
const realFetch=globalThis.fetch;
test.beforeEach(()=>{globalThis.fetch=()=>{throw new Error('global fetch must not be used');};});
test.afterEach(()=>{globalThis.fetch=realFetch;});
const reply=(status,body,{json=true}={})=>({status,ok:status>=200&&status<300,json:async()=>{if(!json)throw new SyntaxError('not json');return body;}});

test('webhook address: only the WeCom robot endpoint over https',()=>{
  const ok=validateWebhookUrl(`  ${URL_OK}  `);
  assert.deepEqual(ok,{url:URL_OK,key:KEY,hint:'…5aaa'});
  const bad=[
    '',URL_OK.replace('https:','http:'),
    `https://qyapi.weixin.qq.com.evil.example/cgi-bin/webhook/send?key=${KEY}`,
    `https://evil.example/cgi-bin/webhook/send?key=${KEY}`,
    `https://user:pass@qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}`,
    `https://qyapi.weixin.qq.com@evil.example/cgi-bin/webhook/send?key=${KEY}`,
    `https://qyapi.weixin.qq.com:8443/cgi-bin/webhook/send?key=${KEY}`,
    `https://qyapi.weixin.qq.com:443/cgi-bin/webhook/send?key=${KEY}`,
    `https://qyapi.weixin.qq.com/cgi-bin/webhook/upload_media?key=${KEY}`,
    `https://qyapi.weixin.qq.com/cgi-bin/webhook/send/../../x?key=${KEY}`,
    `https://qyapi.weixin.qq.com/cgi-bin/%2e%2e/webhook/send?key=${KEY}`,
    `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}&debug=1`,
    `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}#x`,
    `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}%00`,
    `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=ab%2Fcd1234`,
    'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=short',
    `https://QYAPI.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}`,
    `https://qyapi.weixin.qq.com./cgi-bin/webhook/send?key=${KEY}`,
    `https://qyapi.weixin.qq.com\\@evil.example/cgi-bin/webhook/send?key=${KEY}`,
    `https://127.0.0.1/cgi-bin/webhook/send?key=${KEY}`,
    `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${'a'.repeat(65)}`,
    `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}\nHost: evil`,
    `javascript:alert(1)//https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}`];
  for(const value of bad)assert.throws(()=>validateWebhookUrl(value),{code:'WECOM_WEBHOOK_INVALID',status:422},value);
});

test('payload: markdown message, user text cleaned, content capped at 4000 bytes of UTF-8',()=>{
  assert.deepEqual(markdownPayload('**hi**'),{msgtype:'markdown',markdown:{content:'**hi**'}});
  assert.equal(plainText('Acme <font color="red">*Big*</font> [x](http://e) `y`\n# z'),'Acme font color="red" Big /font x (http://e) y z');
  assert.equal(plainText('a'.repeat(200),10),`${'a'.repeat(9)}…`);
  const chinese='报价'.repeat(2000);
  const cut=truncateUtf8(chinese);
  assert.ok(Buffer.byteLength(cut,'utf8')<=WECOM_CONTENT_MAX_BYTES);
  assert.ok(cut.endsWith('…'));assert.ok(!cut.includes('�'));
  const emoji=truncateUtf8('🙂'.repeat(2000));
  assert.ok(Buffer.byteLength(emoji,'utf8')<=WECOM_CONTENT_MAX_BYTES);assert.doesNotMatch(emoji,/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  assert.equal(truncateUtf8('short'),'short');
});

test('send: POST JSON once, no redirects, errcode 0 is success',async()=>{
  const calls=[];
  const result=await sendMarkdown({url:URL_OK,content:'**测试**',fetchImpl:async(url,init)=>{calls.push({url,init});return reply(200,{errcode:0,errmsg:'ok'});}});
  assert.deepEqual(result,{ok:true});
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,URL_OK);
  assert.equal(calls[0].init.method,'POST');assert.equal(calls[0].init.redirect,'manual');
  assert.equal(calls[0].init.headers['content-type'],'application/json');
  assert.deepEqual(JSON.parse(calls[0].init.body),{msgtype:'markdown',markdown:{content:'**测试**'}});
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test('send: error mapping never throws',async()=>{
  const run=fetchImpl=>sendMarkdown({url:URL_OK,content:'x',fetchImpl,timeoutMs:200});
  assert.deepEqual(await run(async()=>reply(200,{errcode:93000,errmsg:'invalid webhook url, hint: [x]'})),{ok:false,code:'WECOM_ERRCODE_93000',message:'invalid webhook url, hint: [x]'});
  assert.equal((await run(async()=>reply(200,{errcode:45009}))).code,'WECOM_ERRCODE_45009');
  assert.equal((await run(async()=>reply(302,{}))).code,'WECOM_HTTP_302','a redirect is not followed');
  assert.equal((await run(async()=>reply(500,{}))).code,'WECOM_HTTP_500');
  assert.equal((await run(async()=>reply(200,null,{json:false}))).code,'WECOM_BAD_RESPONSE');
  assert.equal((await run(async()=>reply(200,{ok:1}))).code,'WECOM_BAD_RESPONSE');
  assert.equal((await run(async()=>{throw new TypeError('fetch failed');})).code,'WECOM_NETWORK');
  assert.equal((await sendMarkdown({url:'https://evil.example/x',content:'x',fetchImpl:async()=>{throw new Error('must not call');}})).code,'WECOM_WEBHOOK_INVALID');
  assert.equal((await sendMarkdown({url:URL_OK,content:'x'})).code,'WECOM_NETWORK','no fetch given: no fallback to the global one');
});

test('send: a hanging request times out',async()=>{
  const started=Date.now();
  const result=await sendMarkdown({url:URL_OK,content:'x',timeoutMs:50,fetchImpl:(url,init)=>new Promise((resolve,reject)=>{
    init.signal.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'})));
  })});
  assert.deepEqual(result,{ok:false,code:'WECOM_TIMEOUT'});
  assert.ok(Date.now()-started<2000);
});

test('settings card: hint only, events per role, error words, body checks',()=>{
  const data={configured:true,enabled:true,encryption_ready:true,webhook_hint:'…5aaa',events:['REPLY'],available_events:['REPLY','TASK_DIGEST','QUOTE_STATUS'],
    digest_hour:9,timezone:'Asia/Shanghai',last_sent_at:null,last_error_code:'WECOM_ERRCODE_93000',last_error_at:'2026-12-07T01:00:00Z'};
  const markup=groupNotifyMarkup(data);
  assert.match(markup,/已保存：…5aaa/);assert.ok(!markup.includes(KEY.slice(0,-4)),"never the saved key");
  assert.doesNotMatch(markup,/value="APPLICATION"/,'trial applications are for the administrator only');
  assert.match(markup,/value="REPLY" checked/);assert.match(markup,/<option value="9" selected>09:00/);
  assert.match(markup,/机器人地址无效/);
  for(const button of markup.match(/<button[^>]*>/g))assert.match(button,/data-tip="[^"|]+\|[^"]+"/,button);
  assert.deepEqual(groupNotifyErrorText('WECOM_HTTP_502'),groupNotifyErrorText('WECOM_NETWORK'));
  const form=values=>({webhook_url:{value:values.webhook||''},digest_hour:{value:'8'},enabled:{checked:true},
    querySelectorAll:()=>(values.events||[]).map(value=>({value}))});
  assert.ok(groupNotifyBody(form({}),{configured:false}).problem);
  assert.ok(groupNotifyBody(form({webhook:'https://evil.example/x'}),{configured:true}).problem);
  assert.deepEqual(groupNotifyBody(form({events:['REPLY']}),{configured:true,timezone:'Asia/Dubai'}).body,{events:['REPLY'],digest_hour:8,timezone:'Asia/Dubai',enabled:true});
  assert.equal(groupNotifyBody(form({webhook:URL_OK}),{configured:false,timezone:'Asia/Shanghai'}).body.webhook_url,URL_OK);
});
