// 企业微信群通知 / WeCom group alerts (migration 083). Each owner (SIM = merchant_id NULL, or one merchant)
// may connect one WeCom group robot. The webhook address is a secret: it is stored encrypted with
// MERCHANT_SECRET_KEY (AES-256-GCM, AAD 'wecom-webhook') and only a hint ("…ab12") is ever returned.
//
// run() is called by the worker after each inbound email sync and after the hourly follow-up scan
// (src/server.js). For each enabled channel it posts, at most MAX_PER_RUN messages (and never more than
// WeCom's 20 per minute per robot):
//   REPLY         one message per new customer reply of that owner (event_key = inbound message id)
//   QUOTE_STATUS  a quote or PI marked accepted / declined (event_key = quote event id)
//   APPLICATION   a new trial application (SIM only; event_key = application id)
//   TASK_DIGEST   once per local day at/after digest_hour: overdue and due-today tasks (event_key = local date)
// A SENT row in crm_group_notify_sends stops repeats (unique per owner/provider/kind/key); an event key is
// given up after MAX_FAILED failed attempts. One channel's failure never stops the others.
import {randomUUID} from 'node:crypto';
import {plainText,sendMarkdown,validateWebhookUrl} from './wecomRobot.js';

export const PROVIDER='WECOM';
export const GROUP_NOTIFY_EVENTS=Object.freeze(['REPLY','TASK_DIGEST','QUOTE_STATUS','APPLICATION']);
export const DEFAULT_EVENTS=Object.freeze(['REPLY','TASK_DIGEST']);
export const WEBHOOK_AAD='wecom-webhook';
export const MAX_PER_RUN=20;
export const PER_MINUTE_LIMIT=20;
export const MAX_FAILED=3;
export const REPLY_WINDOW_HOURS=24;
export const EVENT_WINDOW_DAYS=7;
// A reply that is not classified yet waits this long (classification normally follows within minutes).
export const UNCLASSIFIED_HOLD_MINUTES=10;
const DEFAULT_TIMEZONE='Asia/Shanghai';
const fail=(code,message,status=422,extra={})=>Object.assign(new Error(message),{code,status,...extra});

// Same wording as the reply review page (public/ui/v4/crm.js REPLY_INTENTS).
export const INTENT_LABELS=Object.freeze({CATALOGUE:['要目录','Catalog'],SAMPLE:['要样品','Sample request'],QUOTATION:['询价','Price inquiry'],
  MEETING:['约会议','Meeting'],DEFER:['以后再联系','Later'],DECLINE:['婉拒','Declined'],OPT_OUT:['退订','Opt-out'],AUTO_REPLY:['自动回复','Auto-reply'],
  IRRELEVANT:['无关回复','Irrelevant'],REVIEW:['待判断','To review']});
const INTENT_COLOR=Object.freeze({SAMPLE:'info',QUOTATION:'info',MEETING:'info',CATALOGUE:'info',DECLINE:'warning',OPT_OUT:'warning'});

export function validTimezone(value){
  const zone=String(value??'').trim();
  if(!zone||zone.length>64)return null;
  try{return new Intl.DateTimeFormat('en-US',{timeZone:zone}).resolvedOptions().timeZone?zone:null;}catch{return null;}
}

/** {date:'YYYY-MM-DD', hour:0-23} of `at` in `timeZone`. */
export function localParts(at,timeZone){
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'})
    .formatToParts(at).map(part=>[part.type,part.value]));
  return{date:`${parts.year}-${parts.month}-${parts.day}`,hour:Number(parts.hour)%24};
}
export function localTime(at,timeZone){
  return new Intl.DateTimeFormat('zh-CN',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(at));
}

/** Validated settings body. `existing` is the stored channel (or null). */
export function groupNotifyInput(body={},{existing=null,simOwner=false}={}){
  const out={};
  if(body.events!==undefined||!existing){
    const list=body.events===undefined?[...DEFAULT_EVENTS]:body.events;
    if(!Array.isArray(list)||list.length>GROUP_NOTIFY_EVENTS.length)throw fail('GROUP_NOTIFY_EVENTS_INVALID','Choose which events to send',422,{field:'events'});
    const events=[...new Set(list.map(item=>String(item??'').trim().toUpperCase()))];
    for(const event of events){
      if(!GROUP_NOTIFY_EVENTS.includes(event))throw fail('GROUP_NOTIFY_EVENTS_INVALID','Unknown event type',422,{field:'events'});
      if(event==='APPLICATION'&&!simOwner)throw fail('GROUP_NOTIFY_EVENTS_INVALID','Trial applications are sent to the administrator only',422,{field:'events'});
    }
    out.events=GROUP_NOTIFY_EVENTS.filter(event=>events.includes(event));
  }
  if(body.digest_hour!==undefined||!existing){
    const hour=body.digest_hour===undefined||body.digest_hour===null||body.digest_hour===''?9:Number(body.digest_hour);
    if(!Number.isInteger(hour)||hour<0||hour>23)throw fail('GROUP_NOTIFY_DIGEST_HOUR_INVALID','The digest hour must be 0–23',422,{field:'digest_hour'});
    out.digest_hour=hour;
  }
  if(body.timezone!==undefined||!existing){
    const zone=body.timezone===undefined||body.timezone===null||body.timezone===''?DEFAULT_TIMEZONE:validTimezone(body.timezone);
    if(!zone)throw fail('GROUP_NOTIFY_TIMEZONE_INVALID','Unknown time zone',422,{field:'timezone'});
    out.timezone=zone;
  }
  if(body.enabled!==undefined){
    if(typeof body.enabled!=='boolean')throw fail('GROUP_NOTIFY_ENABLED_INVALID','enabled must be true or false',422,{field:'enabled'});
    out.enabled=body.enabled;
  }else if(!existing)out.enabled=true;
  const webhook=body.webhook_url??body.webhook;
  if(webhook!==undefined&&webhook!==null&&String(webhook).trim()!=='')out.webhook=validateWebhookUrl(webhook);
  else if(!existing)throw fail('GROUP_NOTIFY_WEBHOOK_REQUIRED','Paste the webhook address of the group bot',422,{field:'webhook_url'});
  return out;
}

const view=(row,{simOwner,encryptionReady})=>({
  provider:PROVIDER,configured:Boolean(row),encryption_ready:encryptionReady,is_sim:simOwner,
  available_events:simOwner?[...GROUP_NOTIFY_EVENTS]:GROUP_NOTIFY_EVENTS.filter(event=>event!=='APPLICATION'),
  webhook_hint:row?.webhook_hint||null,enabled:row?row.enabled:false,events:row?[...row.events]:[...DEFAULT_EVENTS],
  digest_hour:row?Number(row.digest_hour):9,timezone:row?.timezone||DEFAULT_TIMEZONE,active_since:row?.active_since||null,
  last_sent_at:row?.last_sent_at||null,last_error_code:row?.last_error_code||null,last_error_at:row?.last_error_at||null,
  updated_at:row?.updated_at||null,updated_by:row?.updated_by||null
});

const nowDate=value=>value instanceof Date?value:new Date(value);

export class GroupNotifyService{
  constructor({pool,secretBox,fetchImpl=(...args)=>globalThis.fetch(...args),now=()=>new Date(),log=()=>{},timeoutMs=8000}={}){
    Object.assign(this,{pool,secretBox,fetchImpl,now,log,timeoutMs});
  }
  owner(scope){return scope?.merchantId??null;}
  get encryptionReady(){return Boolean(this.secretBox?.configured);}

  async channel(queryable,owner,{lock=false}={}){
    return(await queryable.query(`SELECT * FROM leadgen.crm_group_notify_channels WHERE merchant_id IS NOT DISTINCT FROM $1::uuid AND provider=$2${lock?' FOR UPDATE':''}`,
      [owner,PROVIDER])).rows[0]||null;
  }

  /** Settings for the caller's owner; never the webhook address. */
  async get(scope=null){
    const owner=this.owner(scope);
    return view(await this.channel(this.pool,owner),{simOwner:owner===null,encryptionReady:this.encryptionReady});
  }

  requireKey(){
    if(!this.encryptionReady)throw fail('MERCHANT_SECRET_KEY_MISSING','The server encryption key is not configured',503);
  }

  async event(client,owner,action,detail,actor){
    await client.query(`INSERT INTO leadgen.crm_group_notify_channel_events(merchant_id,provider,action,detail,changed_by) VALUES($1,$2,$3,$4::jsonb,$5)`,
      [owner,PROVIDER,action,JSON.stringify(detail),actor]);
  }

  /** Creates or updates the owner's channel; webhook_url is optional on update (the stored one is kept). */
  async save(body={},actor,scope=null){
    this.requireKey();
    const owner=this.owner(scope);
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      const existing=await this.channel(client,owner,{lock:true});
      const input=groupNotifyInput(body,{existing,simOwner:owner===null});
      const encrypted=input.webhook?this.secretBox.encrypt(input.webhook.url,WEBHOOK_AAD):null;
      let row;
      if(!existing){
        row=(await client.query(`INSERT INTO leadgen.crm_group_notify_channels(merchant_id,provider,webhook_encrypted,webhook_hint,enabled,events,digest_hour,timezone,updated_by)
          VALUES($1,$2,$3,$4,$5,$6::text[],$7,$8,$9) RETURNING *`,
          [owner,PROVIDER,encrypted,input.webhook.hint,input.enabled,input.events,input.digest_hour,input.timezone,actor])).rows[0];
      }else{
        const enabling=input.enabled===true&&!existing.enabled;
        row=(await client.query(`UPDATE leadgen.crm_group_notify_channels SET webhook_encrypted=coalesce($2,webhook_encrypted),webhook_hint=coalesce($3,webhook_hint),
            enabled=coalesce($4,enabled),events=coalesce($5::text[],events),digest_hour=coalesce($6,digest_hour),timezone=coalesce($7,timezone),
            active_since=CASE WHEN $8 THEN now() ELSE active_since END,updated_by=$9,updated_at=now()
          WHERE id=$1 RETURNING *`,
          [existing.id,encrypted,input.webhook?.hint??null,input.enabled??null,input.events??null,input.digest_hour??null,input.timezone??null,enabling,actor])).rows[0];
      }
      const detail={events:row.events,digest_hour:row.digest_hour,timezone:row.timezone,enabled:row.enabled,webhook_hint:row.webhook_hint,created:!existing};
      await this.event(client,owner,'SAVED',detail,actor);
      if(existing&&input.webhook)await this.event(client,owner,'WEBHOOK_REPLACED',{previous_hint:existing.webhook_hint,webhook_hint:row.webhook_hint},actor);
      if(existing&&row.enabled!==existing.enabled)await this.event(client,owner,row.enabled?'ENABLED':'DISABLED',{},actor);
      await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
    return this.get(scope);
  }

  /** Removes the owner's channel (send history and settings history stay). */
  async remove(actor,scope=null){
    const owner=this.owner(scope);
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      const existing=await this.channel(client,owner,{lock:true});
      if(existing){
        await client.query('DELETE FROM leadgen.crm_group_notify_channels WHERE id=$1',[existing.id]);
        await this.event(client,owner,'REMOVED',{webhook_hint:existing.webhook_hint},actor);
      }
      await client.query('COMMIT');
      return{removed:Boolean(existing),...await this.get(scope)};
    }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
  }

  decrypt(row){
    return this.secretBox.decrypt(row.webhook_encrypted,WEBHOOK_AAD);
  }

  async recordSend(owner,kind,key,result){
    await this.pool.query(`INSERT INTO leadgen.crm_group_notify_sends(merchant_id,provider,event_kind,event_key,status,error_code) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT DO NOTHING`,[owner,PROVIDER,kind,String(key).slice(0,200),result.ok?'SENT':'FAILED',result.ok?null:String(result.code||'WECOM_NETWORK').slice(0,80)]);
  }

  async markChannel(id,result){
    if(result.ok)await this.pool.query(`UPDATE leadgen.crm_group_notify_channels SET last_sent_at=now(),last_error_code=NULL,last_error_at=NULL WHERE id=$1`,[id]);
    else await this.pool.query(`UPDATE leadgen.crm_group_notify_channels SET last_error_code=$2,last_error_at=now() WHERE id=$1`,[id,String(result.code).slice(0,80)]);
  }

  /** Sends one short test message to the owner's group; returns {ok, code}. */
  async test(actor,scope=null){
    this.requireKey();
    const owner=this.owner(scope);
    const row=await this.channel(this.pool,owner);
    if(!row)throw fail('GROUP_NOTIFY_NOT_FOUND','Connect a group bot first',404);
    const at=nowDate(this.now());
    let result;
    try{
      const url=this.decrypt(row);
      result=await sendMarkdown({url,fetchImpl:this.fetchImpl,timeoutMs:this.timeoutMs,
        content:`**SIM外贸获客系统 · 测试消息 / Test message**\n> 群通知已连接，客户回复和每日待办会发到这个群。\n> Group alerts are connected.\n> 时间 Time：${localTime(at,row.timezone)}（${row.timezone}）`});
    }catch(error){result={ok:false,code:error.code||'MERCHANT_SECRET_INVALID'};}
    await this.recordSend(owner,'TEST',`test:${randomUUID()}`,result);
    await this.markChannel(row.id,result);
    await this.event(this.pool,owner,'TESTED',{ok:result.ok,code:result.ok?null:result.code,webhook_hint:row.webhook_hint},actor);
    return{ok:result.ok,code:result.ok?null:result.code,...await this.get(scope)};
  }

  // ---- automatic messages -------------------------------------------------------------------------

  async replyEvents(row,owner,at){
    const rows=(await this.pool.query(`SELECT i.id,coalesce(i.received_at,i.created_at) received_at,i.subject_sanitized subject,c.company_name,rc.intent,rc.reply_category
      FROM leadgen.inbound_messages i
      LEFT JOIN leadgen.outreach_threads t ON t.id=i.thread_id
      LEFT JOIN leadgen.outbound_messages m ON m.id=i.correlation_outbound_message_id
      JOIN leadgen.companies c ON c.id=coalesce(t.company_id,m.company_id)
      LEFT JOIN LATERAL(SELECT x.intent,x.reply_category FROM leadgen.reply_classifications x WHERE x.inbound_message_id=i.id
        ORDER BY x.classification_revision DESC,x.created_at DESC LIMIT 1) rc ON true
      WHERE i.merchant_id IS NOT DISTINCT FROM $1::uuid
        AND coalesce(i.received_at,i.created_at)>greatest($2::timestamptz,$3::timestamptz-make_interval(hours=>$4))
        AND coalesce(i.received_at,i.created_at)<=$3::timestamptz
        AND (rc.intent IS NOT NULL OR coalesce(i.received_at,i.created_at)<=$3::timestamptz-make_interval(mins=>$5))
        AND coalesce(rc.intent,'') NOT IN('AUTO_REPLY')
        AND coalesce(rc.reply_category,'') NOT IN('AUTO_REPLY','OUT_OF_OFFICE','BOUNCE_DSN')
      ORDER BY 2,i.id LIMIT 100`,[owner,row.active_since,at,REPLY_WINDOW_HOURS,UNCLASSIFIED_HOLD_MINUTES])).rows;
    return rows.map(item=>{
      const [zh,en]=INTENT_LABELS[item.intent]||INTENT_LABELS.REVIEW;
      const color=INTENT_COLOR[item.intent]||'comment';
      const subject=plainText(item.subject,80);
      return{kind:'REPLY',key:item.id,content:[`**客户回复 / Customer reply · ${plainText(item.company_name,80)}**`,
        `> 意向 Intent：<font color="${color}">${zh} ${en}</font>`,
        subject?`> 主题 Subject：${subject}`:null,
        `> 收到 Received：${localTime(item.received_at,row.timezone)}`,
        '在系统「消息 › 客户回复」查看并处理（/#replies）'].filter(Boolean).join('\n')};
    });
  }

  async quoteEvents(row,owner,at){
    const rows=(await this.pool.query(`SELECT e.id,e.event,e.created_at,q.doc_type,q.doc_no,q.revision,q.total,q.currency,c.company_name
      FROM leadgen.crm_quote_events e JOIN leadgen.crm_quotes q ON q.id=e.quote_id JOIN leadgen.companies c ON c.id=e.company_id
      WHERE e.merchant_id IS NOT DISTINCT FROM $1::uuid AND e.event IN('ACCEPTED','DECLINED')
        AND e.created_at>greatest($2::timestamptz,$3::timestamptz-make_interval(days=>$4)) AND e.created_at<=$3::timestamptz
      ORDER BY e.created_at,e.id LIMIT 50`,[owner,row.active_since,at,EVENT_WINDOW_DAYS])).rows;
    return rows.map(item=>{
      const accepted=item.event==='ACCEPTED';
      const doc=item.doc_type==='PI'?'形式发票 PI':'报价单 Quote';
      const number=`${plainText(item.doc_no,40)}${Number(item.revision)>1?` Rev.${item.revision}`:''}`;
      const amount=`${String(item.currency||'').trim()} ${Number(item.total).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
      return{kind:'QUOTE_STATUS',key:item.id,content:[`**${doc} ${accepted?'已接受 / Accepted':'被拒绝 / Declined'} · ${plainText(item.company_name,80)}**`,
        `> 单号 No.：${number}`,`> 金额 Amount：<font color="${accepted?'info':'warning'}">${amount}</font>`,
        `> 时间 Time：${localTime(item.created_at,row.timezone)}`,'在客户详情的报价单中查看（/#opportunities）'].join('\n')};
    });
  }

  async applicationEvents(row,owner,at){
    if(owner!==null)return[];
    const rows=(await this.pool.query(`SELECT id,company_name,country,created_at FROM leadgen.merchant_applications
      WHERE status='PENDING' AND created_at>greatest($1::timestamptz,$2::timestamptz-make_interval(days=>$3)) AND created_at<=$2::timestamptz
      ORDER BY created_at,id LIMIT 50`,[row.active_since,at,EVENT_WINDOW_DAYS])).rows;
    return rows.map(item=>({kind:'APPLICATION',key:item.id,content:[`**新的试用申请 / New trial application · ${plainText(item.company_name,80)}**`,
      item.country?`> 国家/地区 Country：${plainText(item.country,60)}`:null,`> 提交 Submitted：${localTime(item.created_at,row.timezone)}`,
      '在「商家管理 › 试用申请」审核（/#merchants）'].filter(Boolean).join('\n')}));
  }

  async digestEvent(row,owner,at){
    const local=localParts(at,row.timezone);
    if(local.hour<Number(row.digest_hour))return[];
    const params=[owner,at,row.timezone];
    const counts=(await this.pool.query(`SELECT count(*) FILTER(WHERE t.due_at<$2::timestamptz)::int overdue,
        count(*) FILTER(WHERE t.due_at>=$2::timestamptz AND t.due_at<((date_trunc('day',$2::timestamptz AT TIME ZONE $3)+interval '1 day') AT TIME ZONE $3))::int today
      FROM leadgen.sales_tasks t WHERE t.record_scope='PROSPECT' AND t.merchant_id IS NOT DISTINCT FROM $1::uuid
        AND t.task_status IN('OPEN','IN_PROGRESS') AND t.due_at IS NOT NULL`,params)).rows[0];
    if(!counts.overdue&&!counts.today)return[];
    const top=(await this.pool.query(`SELECT coalesce(nullif(t.details->>'title',''),t.task_type) title,t.due_at,c.company_name
      FROM leadgen.sales_tasks t LEFT JOIN leadgen.companies c ON c.id=t.company_id
      WHERE t.record_scope='PROSPECT' AND t.merchant_id IS NOT DISTINCT FROM $1::uuid AND t.task_status IN('OPEN','IN_PROGRESS') AND t.due_at IS NOT NULL
        AND t.due_at<((date_trunc('day',$2::timestamptz AT TIME ZONE $3)+interval '1 day') AT TIME ZONE $3)
      ORDER BY t.due_at,t.id LIMIT 5`,params)).rows;
    const lines=top.map((task,index)=>`${index+1}. ${plainText(task.title,60)}${task.company_name?` · ${plainText(task.company_name,50)}`:''}（${localTime(task.due_at,row.timezone).slice(5)}）`);
    return[{kind:'TASK_DIGEST',key:local.date,content:[`**今日待办 / Today's tasks · ${local.date}**`,
      `> 已逾期 Overdue：<font color="warning">${counts.overdue}</font>`,`> 今天到期 Due today：<font color="info">${counts.today}</font>`,
      ...lines,'在「任务」页处理（/#tasks）'].join('\n')}];
  }

  /** Candidate messages for one channel, oldest first per kind, minus keys already sent or given up. */
  async candidates(row,at){
    const owner=row.merchant_id??null;
    const wanted=new Set(row.events||[]);
    const lists=[];
    if(wanted.has('REPLY'))lists.push(await this.replyEvents(row,owner,at));
    if(wanted.has('QUOTE_STATUS'))lists.push(await this.quoteEvents(row,owner,at));
    if(wanted.has('APPLICATION'))lists.push(await this.applicationEvents(row,owner,at));
    if(wanted.has('TASK_DIGEST'))lists.push(await this.digestEvent(row,owner,at));
    const all=lists.flat();
    if(!all.length)return[];
    const history=(await this.pool.query(`SELECT event_kind,event_key,bool_or(status='SENT') sent,count(*) FILTER(WHERE status='FAILED')::int failed
      FROM leadgen.crm_group_notify_sends WHERE owner_key=coalesce($1::uuid,'00000000-0000-0000-0000-000000000000'::uuid) AND provider=$2
        AND (event_kind,event_key) IN(SELECT * FROM unnest($3::text[],$4::text[]))
      GROUP BY 1,2`,[owner,PROVIDER,all.map(item=>item.kind),all.map(item=>String(item.key))])).rows;
    const done=new Map(history.map(item=>[`${item.event_kind}|${item.event_key}`,item]));
    return all.filter(item=>{const seen=done.get(`${item.kind}|${item.key}`);return!seen||(!seen.sent&&seen.failed<MAX_FAILED);});
  }

  async runChannel(row,at){
    const owner=row.merchant_id??null;
    // WeCom accepts 20 messages per minute per robot: count this owner's attempts in the last minute.
    const recent=Number((await this.pool.query(`SELECT count(*)::int n FROM leadgen.crm_group_notify_sends
      WHERE owner_key=coalesce($1::uuid,'00000000-0000-0000-0000-000000000000'::uuid) AND provider=$2 AND attempted_at>now()-interval '1 minute'`,[owner,PROVIDER])).rows[0].n);
    const budget=Math.max(0,Math.min(MAX_PER_RUN,PER_MINUTE_LIMIT-recent));
    const pending=await this.candidates(row,at);
    if(!pending.length||!budget)return{channel_id:row.id,sent:0,failed:0,pending:pending.length};
    let url;
    try{url=this.decrypt(row);}
    catch(error){await this.markChannel(row.id,{ok:false,code:error.code||'MERCHANT_SECRET_INVALID'});return{channel_id:row.id,sent:0,failed:0,code:error.code||'MERCHANT_SECRET_INVALID'};}
    let sent=0;let failed=0;let last=null;
    for(const item of pending.slice(0,budget)){
      const result=await sendMarkdown({url,content:item.content,fetchImpl:this.fetchImpl,timeoutMs:this.timeoutMs});
      await this.recordSend(owner,item.kind,item.key,result);
      if(result.ok)sent+=1;else failed+=1;
      last=result;
      // A wrong or removed robot fails every message the same way; stop this run after a failure.
      if(!result.ok)break;
    }
    if(last)await this.markChannel(row.id,last);
    return{channel_id:row.id,sent,failed,pending:pending.length-sent,...(last&&!last.ok?{code:last.code}:{})};
  }

  /** One pass over every enabled channel (SIM and merchants). Never throws for one channel. */
  async run({now=null}={}){
    if(!this.encryptionReady)return{status:'SKIPPED',code:'MERCHANT_SECRET_KEY_MISSING',channels:0};
    const at=nowDate(now||this.now());
    const channels=(await this.pool.query(`SELECT * FROM leadgen.crm_group_notify_channels WHERE enabled AND provider=$1 ORDER BY updated_at`,[PROVIDER])).rows;
    const results=[];
    for(const row of channels){
      // One process at a time per channel (the hourly scan and the inbound sync may overlap).
      const client=await this.pool.connect();
      let locked=false;
      try{
        locked=(await client.query(`SELECT pg_try_advisory_lock(hashtextextended($1,0)) ok`,[`group-notify:${row.id}`])).rows[0].ok;
        if(!locked){results.push({channel_id:row.id,status:'BUSY'});continue;}
        results.push(await this.runChannel(row,at));
      }catch(error){
        this.log('GROUP_NOTIFY_CHANNEL_FAILED',{channel_id:row.id,code:error?.code||'GROUP_NOTIFY_ERROR'});
        results.push({channel_id:row.id,status:'FAILED',code:error?.code||'GROUP_NOTIFY_ERROR'});
      }finally{
        if(locked)await client.query(`SELECT pg_advisory_unlock(hashtextextended($1,0))`,[`group-notify:${row.id}`]).catch(()=>{});
        client.release();
      }
    }
    return{status:'COMPLETED',channels:channels.length,sent:results.reduce((sum,item)=>sum+(item.sent||0),0),
      failed:results.reduce((sum,item)=>sum+(item.failed||0),0),results};
  }
}
