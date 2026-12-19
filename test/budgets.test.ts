import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { configSchema } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { Usage } from '../src/usage.ts';
import { quote, estimateCost, SseUsage } from '../src/inference.ts';

const token='worker-'.padEnd(64,'x'),adminToken='admin-'.padEnd(64,'y');
const headers={authorization:'Bearer '+token},adminHeaders={authorization:'Bearer '+adminToken};
const policy={billing:'metered',dailyRequests:10,monthlyRequests:20,dailyUsd:1,monthlyUsd:1};
const model={enabled:true,budgetProvider:'paid',baseUrl:'https://example.invalid/v1',upstreamModel:'mock',apiKeyEnv:'TEST_UPSTREAM_KEY',pricing:{inputUsdPerMillion:1,outputUsdPerMillion:2},reservationUsd:0.6,maxOutputTokens:50};
const config=()=>configSchema.parse({budgets:{paid:policy,codex:{billing:'subscription',dailyRequests:2,monthlyRequests:3},claude:{billing:'subscription',dailyRequests:3,monthlyRequests:10}},models:{a:model,b:model},cli:{codex:{enabled:true,executable:process.execPath,allowWorkspaceWrite:true},claude:{enabled:true,executable:process.execPath}},workspaces:{game:process.cwd()}});
const usagePayload=(model='a',stream=false)=>({model,stream,messages:[{role:'user',content:'hi'}]});
const response=()=>Response.json({choices:[{message:{role:'assistant',content:'hello'}}],usage:{prompt_tokens:1000,completion_tokens:1000,prompt_tokens_details:{cached_tokens:100}}});
const withKey=()=>{process.env.TEST_UPSTREAM_KEY='mock-key';};
test('atomic reservations share a dollar budget across multiple model aliases',async()=>{
  withKey();let release!:()=>void;const blocked=new Promise<void>(r=>{release=r;});
  let calls=0;
  const app=await makeServer(config(),{token,adminToken,databasePath:':memory:',logger:false,fetcher:async()=>{calls++;await blocked;return response();}});
  try{
    const first=app.inject({method:'POST',url:'/v1/chat/completions',headers,payload:usagePayload('a')});
    for(let i=0;i<100&&!calls;i++)await sleep(5);
    assert.equal(calls,1);
    const second=await app.inject({method:'POST',url:'/v1/chat/completions',headers,payload:usagePayload('b')});
    assert.equal(second.statusCode,429);assert.equal(second.json().error.type,'budget_exceeded');
    let paid=(await app.inject({url:'/v1/budgets',headers})).json().providers.find((x:{id:string})=>x.id==='paid');
    assert.equal(paid.daily.reservedUsd,0.6);
    release();assert.equal((await first).statusCode,200);
    paid=(await app.inject({url:'/v1/usage',headers})).json().providers.find((x:{id:string})=>x.id==='paid');
    assert.equal(paid.daily.chargedUsd,0.003);assert.equal(paid.daily.reservedUsd,0);assert.equal(paid.daily.cachedInputTokens,100);
    assert.equal(paid.remaining.monthlyUsd,0.997);
  }finally{release();await app.close();}
});
test('failed or missing usage retains the reservation and stops spend',async()=>{
  withKey();const app=await makeServer(config(),{token,databasePath:':memory:',logger:false,fetcher:async()=>new Response('rate limited',{status:429})});
  try{
    assert.equal((await app.inject({method:'POST',url:'/v1/chat/completions',headers,payload:usagePayload()})).statusCode,429);
    const paid=(await app.inject({url:'/v1/usage',headers})).json().providers.find((x:{id:string})=>x.id==='paid');
    assert.equal(paid.daily.chargedUsd,0.6);assert.equal(paid.daily.unknown,1);assert.equal(paid.daily.rateLimited,1);
    assert.equal((await app.inject({method:'POST',url:'/v1/chat/completions',headers,payload:usagePayload()})).json().error.type,'budget_exceeded');
  }finally{await app.close();}
});
test('streamed usage and split UTF-8 frames are settled',async()=>{
  withKey();const app=await makeServer(config(),{token,databasePath:':memory:',logger:false,fetcher:async(_,init)=>{
    assert.deepEqual(JSON.parse(String(init?.body)).stream_options,{include_usage:true});
    const data='data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":9}}\n\ndata: [DONE]\n\n';
    const body=new ReadableStream<Uint8Array>({start(controller){const bytes=Buffer.from(data);controller.enqueue(bytes.subarray(0,17));controller.enqueue(bytes.subarray(17));controller.close();}});
    return new Response(body,{headers:{'content-type':'text/event-stream'}});
  }});
  try{
    const r=await app.inject({method:'POST',url:'/v1/chat/completions',headers,payload:usagePayload('a',true)});assert.equal(r.statusCode,200);
    const paid=(await app.inject({url:'/v1/usage',headers})).json().providers.find((x:{id:string})=>x.id==='paid');
    assert.equal(paid.daily.inputTokens,12);assert.equal(paid.daily.outputTokens,9);assert.equal(paid.daily.chargedUsd,0.00003);
    assert.equal(paid.daily.reservedUsd,0);
    const metrics=(await app.inject({url:'/metrics',headers})).body;
    assert(metrics.includes('hub_provider_charged_usd{provider="paid",period="daily"} 0.00003'));
  }finally{await app.close();}
});
test('worker cannot change budget; operator updates are persisted and audited',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'hub-budget-')),databasePath=join(dir,'ledger.sqlite');
  let app=await makeServer(config(),{token,adminToken,databasePath,logger:false});
  try{
    const request={method:'PUT' as const,url:'/v1/budgets/paid',payload:{paused:true,dailyRequests:3,monthlyRequests:4,dailyUsd:0.1,monthlyUsd:0.2}};
    assert.equal((await app.inject({...request,headers})).statusCode,403);
    assert.equal((await app.inject({...request,headers:adminHeaders})).statusCode,200);
    assert.equal((await app.inject({url:'/v1/budgets/audit',headers:adminHeaders})).json().changes.length,1);
    await app.close();app=await makeServer(config(),{token,adminToken,databasePath,logger:false});
    assert.equal((await app.inject({url:'/v1/budgets',headers})).json().providers.find((x:{id:string})=>x.id==='paid').policy.paused,true);
  }finally{await app.close();rmSync(dir,{recursive:true,force:true});}
});
test('restart recovery charges in-flight metered requests and quarantines interrupted CLI jobs',()=>{
  const dir=mkdtempSync(join(tmpdir(),'hub-recovery-')),path=join(dir,'ledger.sqlite');
  let ledger=new Usage(config(),path);
  try{
    const apiId=ledger.transaction(()=>{const id=ledger.reserve({provider:'paid',route:'api:a',reservationUsd:0.6,routeDailyLimit:10});ledger.markRunning(id);return id;});
    const cliId=ledger.transaction(()=>{const id=ledger.reserve({provider:'codex',route:'cli:codex',reservationUsd:0,routeDailyLimit:10});ledger.insertJob(id,{id,status:'running'},null,null);ledger.markRunning(id);return id;});
    assert.throws(()=>new Usage(config(),path),/Another gateway/);
    ledger.close();ledger=new Usage(config(),path);
    const paid=ledger.snapshot().providers.find(p=>p.id==='paid')!;
    assert.equal(paid.daily.chargedUsd,0.6);assert.equal(paid.daily.pending,0);assert.equal(paid.daily.unknown,1);
    assert.equal(JSON.parse(ledger.job(cliId)!.view).status,'interrupted');assert.equal(ledger.policy('codex').paused,true);
    assert.equal(ledger.db.prepare('SELECT outcome FROM reservations WHERE id=?').get(apiId)?.outcome,'interrupted');
    assert.throws(()=>ledger.transaction(()=>ledger.reserve({provider:'paid',route:'api:b',reservationUsd:0.6,routeDailyLimit:10})),/dollar budget/);
  }finally{ledger.close();rmSync(dir,{recursive:true,force:true});}
});
test('write jobs require idempotency; finished jobs and counters survive restart',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'hub-jobs-')),databasePath=join(dir,'state.sqlite');
  let calls=0;const runner=async()=>{calls++;return {text:'ok',usage:{inputTokens:20,outputTokens:5}};};
  let app=await makeServer(config(),{token,databasePath,logger:false,runner});
  const payload={provider:'codex',project:'game',mode:'workspace-write',task:'test'};
  try{
    assert.equal((await app.inject({method:'POST',url:'/v1/jobs',headers,payload})).statusCode,400);
    const options={method:'POST' as const,url:'/v1/jobs',headers:{...headers,'idempotency-key':'task-1'},payload};
    const first=await app.inject(options);assert.equal(first.statusCode,202);
    const dup=await app.inject(options);assert.equal(dup.statusCode,200);assert.equal(dup.json().id,first.json().id);
    assert.equal((await app.inject({...options,payload:{...payload,task:'different'}})).statusCode,409);
    for(let i=0;i<100;i++){if((await app.inject({url:'/v1/jobs/'+first.json().id,headers})).json().status==='succeeded')break;await sleep(5);}
    await app.close();app=await makeServer(config(),{token,databasePath,logger:false,runner});
    assert.equal((await app.inject(options)).json().id,first.json().id);assert.equal(calls,1);
    assert.equal((await app.inject({url:'/v1/jobs/'+first.json().id,headers})).json().result.text,'ok');
    const subs=(await app.inject({url:'/v1/usage',headers})).json().providers.find((x:{id:string})=>x.id==='codex');
    assert.equal(subs.monthly.requests,1);assert.equal(subs.monthly.inputTokens,20);assert.equal(subs.monthly.chargedUsd,0);
  }finally{await app.close();rmSync(dir,{recursive:true,force:true});}
});
test('daily/monthly limits, prior day reservations, and measured cost overruns',()=>{
  const ledger=new Usage(config(),':memory:');
  try{
    const first=ledger.transaction(()=>{const id=ledger.reserve({provider:'paid',route:'api:a',reservationUsd:0.6,routeDailyLimit:10});ledger.markRunning(id);return id;});
    ledger.db.prepare("UPDATE reservations SET admitted_at=datetime('now','-1 day') WHERE id=?").run(first);
    assert.throws(()=>ledger.transaction(()=>ledger.reserve({provider:'paid',route:'api:b',reservationUsd:0.1,routeDailyLimit:10})),/prior-day/);
    ledger.transaction(()=>ledger.settle(first,{outcome:'succeeded',chargeUsd:1.2,kind:'estimated'}));
    // Test a current-period overrun independent of month boundary.
    ledger.db.prepare("UPDATE reservations SET admitted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
    assert.throws(()=>ledger.transaction(()=>ledger.reserve({provider:'paid',route:'api:b',reservationUsd:0.01,routeDailyLimit:10})),/dollar budget/);
  }finally{ledger.close();}
});
test('quote rejects media, estimates conservative reserve and parses incomplete usage',()=>{
  const tariff={inputUsdPerMillion:1,outputUsdPerMillion:2};
  assert.throws(()=>quote({messages:[{role:'user',content:[{type:'image_url',image_url:'https://example.invalid/image'}]}]},10,10000,tariff,0,true),/text-only/);
  assert(quote({messages:[{role:'user',content:'hello'}]},100,10000,tariff,0,true)>0.0002);
  assert.equal(estimateCost({inputTokens:4},tariff),undefined);
  const parser=new SseUsage();parser.feed(Buffer.from('data: {"usage":{"prompt_tokens":12,"completion_tokens":3}}\n'));parser.end();assert.equal(parser.done,false);assert.equal(parser.usage?.inputTokens,12);
});
test('operator can reconcile a settled conservative reservation against verified billing',async()=>{
  withKey();const app=await makeServer(config(),{token,adminToken,databasePath:':memory:',logger:false,fetcher:async()=>new Response('failure',{status:502})});
  try{
    const r=await app.inject({method:'POST',url:'/v1/chat/completions',headers,payload:usagePayload()});
    const id=r.headers['x-hub-reservation-id'];assert.equal(typeof id,'string');
    const req={method:'POST' as const,url:'/v1/usage/transactions/'+id+'/reconcile',payload:{actualUsd:0.01,reason:'Verified invoice record'}};
    assert.equal((await app.inject({...req,headers})).statusCode,403);
    assert.equal((await app.inject({...req,headers:adminHeaders})).json().chargedUsd,0.01);
    const list=(await app.inject({url:'/v1/usage/transactions?provider=paid&limit=1',headers:adminHeaders})).json();
    assert.equal(list.transactions[0].cost_kind,'reconciled');
    const audit=(await app.inject({url:'/v1/budgets/audit',headers:adminHeaders})).json();
    assert.equal(audit.reconciliations[0].previousUsd,0.6);
  }finally{await app.close();}
});
test('client stream disconnect settles unknown usage without releasing its allowance',async()=>{
  withKey();
  const app=await makeServer(config(),{token,databasePath:':memory:',logger:false,fetcher:async()=>{
    return new Response(new ReadableStream<Uint8Array>({start(controller){controller.enqueue(Buffer.from('data: {"choices":[]}\n\n'));}}),{headers:{'content-type':'text/event-stream'}});
  }});
  try{
    const address=await app.listen({host:'127.0.0.1',port:0});
    const upstream=await fetch(address+'/v1/chat/completions',{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(usagePayload('a',true))});
    assert.equal(upstream.status,200);
    const reader=upstream.body!.getReader();await reader.read();await reader.cancel();
    let paid;
    for(let i=0;i<100;i++){paid=(await app.inject({url:'/v1/usage',headers})).json().providers.find((x:{id:string})=>x.id==='paid');if(!paid.daily.pending)break;await sleep(10);}
    assert.equal(paid.daily.chargedUsd,0.6);assert.equal(paid.daily.pending,0);
  }finally{await app.close();}
});
