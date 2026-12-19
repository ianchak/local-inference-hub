import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { configSchema } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { makeDashboard } from '../src/dashboard-main.ts';
import { Usage } from '../src/usage.ts';
import { SseUsage } from '../src/inference.ts';
const worker='worker-'.padEnd(64,'x'),admin='admin-'.padEnd(64,'y'),monitor='monitor-'.padEnd(64,'z'),password='password-'.padEnd(64,'p');
const w={authorization:'Bearer '+worker},a={authorization:'Bearer '+admin},d={authorization:'Bearer '+monitor};
const subscription={billing:'subscription',dailyRequests:100,monthlyRequests:100};
const paid={billing:'metered',dailyRequests:100,monthlyRequests:100,dailyUsd:1,monthlyUsd:5};
const meterModel={enabled:true,budgetProvider:'paid',baseUrl:'https://example.invalid/v1',upstreamModel:'mock',apiKeyEnv:'RESILIENCE_TEST_KEY',pricing:{inputUsdPerMillion:1,outputUsdPerMillion:2},reservationUsd:0.6,maxOutputTokens:50,dailyRequestLimit:1};
const base=()=>configSchema.parse({budgets:{codex:subscription,paid},cli:{codex:{enabled:true,executable:process.execPath,dailyJobLimit:2}},models:{metered:meterModel,other:{...meterModel,dailyRequestLimit:20}},workspaces:{game:process.cwd()}});
const options={token:worker,adminToken:admin,dashboardToken:monitor,databasePath:':memory:',logger:false};
const payload=(model='metered',stream=false)=>({model,stream,messages:[{role:'user',content:'hi'}]});
const response=()=>Response.json({choices:[{message:{role:'assistant',content:'ok'}}],usage:{prompt_tokens:100,completion_tokens:10}});
const setKey=()=>{process.env.RESILIENCE_TEST_KEY='fixture';};
test('pausing a busy provider immediately cancels queued jobs, even if resumed before current job finishes',async()=>{
  let release!:()=>void;const blocked=new Promise<void>(r=>{release=r;});let calls=0;
  const app=await makeServer(base(),{...options,runner:async()=>{calls++;await blocked;return {text:'ok'};}});
  try{
    const submit=()=>app.inject({method:'POST',url:'/v1/jobs',headers:w,payload:{provider:'codex',project:'game',task:'test'}});
    const first=(await submit()).json(),second=(await submit()).json();
    assert.equal(calls,1);
    assert.equal(second.status,'queued');
    const before=(await app.inject({url:'/v1/dashboard/snapshot',headers:d})).json().usage.providers.find((x:{id:string})=>x.id==='codex').policy;
    const limits={dailyRequests:100,monthlyRequests:100,paused:true};
    const updated=await app.inject({method:'PUT',url:'/v1/dashboard/budgets/codex',headers:d,payload:{expected:before,limits}});
    assert.equal(updated.statusCode,200);
    assert.equal((await app.inject({url:'/v1/jobs/'+second.id,headers:w})).json().status,'cancelled');
    assert.equal((await app.inject({url:'/v1/jobs/'+first.id,headers:w})).json().status,'running');
    assert.equal((await app.inject({method:'PUT',url:'/v1/budgets/codex',headers:a,payload:{...limits,paused:false}})).statusCode,200);
    release();
    for(let i=0;i<100;i++){if((await app.inject({url:'/v1/jobs/'+first.id,headers:w})).json().status==='succeeded')break;await sleep(5);}
    assert.equal(calls,1);
  }finally{release();await app.close();}
});
test('readiness reports exhausted route limits and insufficient remaining reserve, not configured',async()=>{
  setKey();
  const app=await makeServer(base(),{...options,fetcher:async()=>response()});
  try{
    assert.equal((await app.inject({method:'POST',url:'/v1/chat/completions',headers:w,payload:payload()})).statusCode,200);
    const routes=()=>app.inject({url:'/v1/providers',headers:w}).then(r=>r.json().providers);
    assert.equal((await routes()).find((p:{id:string})=>p.id==='metered').status,'budget_exhausted');
    assert.equal((await routes()).find((p:{id:string})=>p.id==='other').status,'configured');
    assert.equal((await app.inject({method:'PUT',url:'/v1/budgets/paid',headers:a,payload:{dailyRequests:100,monthlyRequests:100,dailyUsd:0.1,monthlyUsd:5,paused:false}})).statusCode,200);
    assert.equal((await routes()).find((p:{id:string})=>p.id==='other').status,'budget_exhausted');
  }finally{await app.close();}
});
test('error envelopes sent with HTTP 200 must not be successful or release reservation',async()=>{
  setKey();
  const app=await makeServer(base(),{...options,fetcher:async()=>Response.json({error:{message:'failure'},choices:[],usage:{prompt_tokens:0,completion_tokens:0}})});
  try{
    const r=await app.inject({method:'POST',url:'/v1/chat/completions',headers:w,payload:payload()});
    assert.equal(r.statusCode,502);
    const paid=(await app.inject({url:'/v1/usage',headers:w})).json().providers.find((p:{id:string})=>p.id==='paid');
    assert.equal(paid.daily.chargedUsd,0.6);assert.equal(paid.daily.failed,1);
  }finally{await app.close();}
});
test('SSE handles multiline data and never treats an error followed by DONE as success',()=>{
  const parser=new SseUsage();
  parser.feed(Buffer.from('data: {"usage":{\r\ndata: "prompt_tokens":12,"completion_tokens":3}}\r\n\r\n'));
  parser.feed(Buffer.from('data: [DONE]\n\n'));parser.end();
  assert.equal(parser.usage?.inputTokens,12);assert.equal(parser.done,true);
  const failure=new SseUsage();
  failure.feed(Buffer.from('event: error\ndata: {"error":{"message":"provider failed"},"usage":{"prompt_tokens":0,"completion_tokens":0}}\n\ndata: [DONE]\n\n'));failure.end();
  assert.equal(failure.done,false);
});
test('daily maintenance is retried after a rejected reservation rolls back cleanup',t=>{
  const now=new Date('2026-01-20T12:00:00Z');
  t.mock.timers.enable({apis:['Date'],now});
  const config=base();config.jobRetentionDays=1;config.budgets.codex.dailyRequests=1;
  const ledger=new Usage(config,':memory:');
  try{
    const id=ledger.transaction(()=>{const id=ledger.reserve({provider:'codex',route:'cli:codex',routeDailyLimit:10,reservationUsd:0});ledger.insertJob(id,{id,status:'succeeded'},null,null);ledger.markRunning(id);ledger.settle(id,{outcome:'succeeded'});return id;});
    ledger.db.prepare("UPDATE jobs SET updated_at='2026-01-18T12:00:00.000Z' WHERE id=?").run(id);
    t.mock.timers.setTime(now.getTime()+86400000);
    ledger.updatePolicy('codex',{dailyRequests:0,monthlyRequests:100,paused:false});
    assert.throws(()=>ledger.transaction(()=>ledger.reserve({provider:'codex',route:'cli:codex',routeDailyLimit:10,reservationUsd:0})),/budget exhausted/);
    ledger.updatePolicy('codex',{dailyRequests:1,monthlyRequests:100,paused:false});
    ledger.transaction(()=>ledger.reserve({provider:'codex',route:'cli:codex',routeDailyLimit:10,reservationUsd:0}));
    assert.equal(ledger.job(id),undefined);
  }finally{ledger.close();t.mock.timers.reset();}
});
test('dashboard rejects incompatible successful upstream JSON instead of passing it to the UI',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'hub-invalid-snapshot-'));
  mkdirSync(join(dir,'assets'));writeFileSync(join(dir,'index.html'),'<!doctype html>');
  const host='dashboard.example.test',origin='https://'+host;
  const app=makeDashboard({hubUrl:'https://example.invalid',origin,password,token:monitor,sessionMinutes:480},{assets:dir,logger:false,fetcher:async()=>Response.json({status:'ok',providers:[]})});
  try{
    const login=await app.inject({method:'POST',url:'/dashboard/api/login',headers:{host,origin},payload:{password}});
    assert.equal(login.statusCode,200);
    const r=await app.inject({url:'/dashboard/api/snapshot',headers:{host,cookie:String(login.headers['set-cookie']).split(';')[0]}});
    assert.equal(r.statusCode,502);assert.match(r.json().error.message,/incompatible/i);
  }finally{await app.close();rmSync(dir,{recursive:true,force:true});}
});
test('absurd token telemetry cannot poison subsequent readiness or usage queries',async()=>{
  setKey();
  const app=await makeServer(base(),{...options,fetcher:async()=>Response.json({choices:[{message:{role:'assistant',content:'ok'}}],usage:{prompt_tokens:Number.MAX_SAFE_INTEGER,completion_tokens:Number.MAX_SAFE_INTEGER}})});
  try{
    assert.equal((await app.inject({method:'POST',url:'/v1/chat/completions',headers:w,payload:payload('other')})).statusCode,200);
    const balance=await app.inject({url:'/v1/usage',headers:w});assert.equal(balance.statusCode,200);
    const paid=balance.json().providers.find((p:{id:string})=>p.id==='paid');
    assert.equal(paid.daily.inputTokens,0);assert.equal(paid.daily.chargedUsd,0.6);assert.equal(paid.daily.unknown,1);
    assert.equal((await app.inject({url:'/v1/dashboard/snapshot',headers:d})).statusCode,200);
  }finally{await app.close();}
});
test('failed SSE with a terminal marker still charges conservative reservation',async()=>{
  setKey();
  const app=await makeServer(base(),{...options,fetcher:async()=>new Response('data: {"choices":[],"usage":{"prompt_tokens":0,"completion_tokens":0}}\n\nevent: error\ndata: {"error":{"message":"provider failed"}}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}})});
  try{
    await app.inject({method:'POST',url:'/v1/chat/completions',headers:w,payload:payload('other',true)});
    const paid=(await app.inject({url:'/v1/usage',headers:w})).json().providers.find((p:{id:string})=>p.id==='paid');
    assert.equal(paid.daily.failed,1);assert.equal(paid.daily.chargedUsd,0.6);assert.equal(paid.daily.pending,0);
  }finally{await app.close();}
});
test('path-reserved provider identifiers cannot be configured',()=>{
  assert.throws(()=>configSchema.parse({budgets:{'..':subscription}}));
  assert.throws(()=>configSchema.parse({budgets:{'.':subscription}}));
});
