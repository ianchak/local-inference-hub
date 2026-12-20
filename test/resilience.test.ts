import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync, linkSync, renameSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { configSchema, jobSchema } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { makeDashboard } from '../src/dashboard-main.ts';
import { Usage } from '../src/usage.ts';
import { SseUsage, quote } from '../src/inference.ts';
import { CliTerminationUncertain } from '../src/cli.ts';
import { backupLedger } from '../scripts/backup.ts';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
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

test('v1 ledger migrates retained idempotency keys; pruned results cannot trigger duplicate writes',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'hub-idempotency-')),path=join(dir,'state.sqlite');
  const config=base();config.cli.codex!.allowWorkspaceWrite=true;
  const request=jobSchema.parse({provider:'codex',project:'game',mode:'workspace-write',task:'edit files'});
  const hash=createHash('sha256').update(JSON.stringify(request)).digest('hex');
  let ledger=new Usage(config,path);
  try{
    const id=ledger.transaction(()=>{
      const id=ledger.reserve({provider:'codex',route:'cli:codex',routeDailyLimit:10,reservationUsd:0});
      ledger.insertJob(id,{id,status:'succeeded'},hash,'durable-operation');
      ledger.markRunning(id);ledger.settle(id,{outcome:'succeeded'});return id;
    });
    // Simulate the legacy schema before the tombstone migration.
    ledger.db.exec('DROP TABLE job_idempotency; PRAGMA user_version=1;');
    ledger.close();ledger=new Usage(config,path);
    assert.equal(ledger.db.prepare('PRAGMA user_version').get()?.user_version,2);
    ledger.transaction(()=>ledger.pruneJobs(1));
    assert.equal(ledger.job(id),undefined);
    assert.equal(ledger.byKey('durable-operation')?.view,null);
    ledger.close();
    let executions=0;
    const app=await makeServer(config,{...options,databasePath:path,runner:async()=>{executions++;return {text:'bad'};}});
    try{
      const retry=await app.inject({method:'POST',url:'/v1/jobs',headers:{...w,'idempotency-key':'durable-operation'},payload:request});
      assert.equal(retry.statusCode,409);
      assert.equal(retry.json().error.type,'job_result_expired');
      assert.equal(executions,0);
    }finally{await app.close();}
  }finally{ledger.close();rmSync(dir,{recursive:true,force:true});}
});

test('ledger owner lock is shared by directory aliases and rejects hard-linked databases',()=>{
  const dir=mkdtempSync(join(tmpdir(),'hub-lock-alias-')),actual=join(dir,'actual'),alias=join(dir,'alias');
  mkdirSync(actual);symlinkSync(actual,alias,process.platform==='win32'?'junction':'dir');
  const path=join(actual,'ledger.sqlite');const ledger=new Usage(base(),path);
  try{
    assert.throws(()=>new Usage(base(),join(alias,'ledger.sqlite')),/Another gateway/);
    if(process.platform!=='win32')assert.equal(statSync(path).mode&0o777,0o600);
    ledger.close();const alternate=join(actual,'alternate.sqlite');linkSync(path,alternate);
    assert.throws(()=>new Usage(base(),alternate),/hard links/);
    assert.throws(()=>new Usage(base(),path),/hard links/);
  }finally{ledger.close();rmSync(dir,{recursive:true,force:true});}
});

test('nested workspaces serialize across providers and retargeted queued work is cancelled',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'hub-nested-')),nested=join(dir,'nested');
  mkdirSync(nested);
  const config=base();config.cli.claude={...config.cli.codex!,allowWorkspaceWrite:false,budgetProvider:'claude'};
  config.budgets.claude={...config.budgets.codex};config.workspaces={root:dir,nested};
  let release!:()=>void;const blocked=new Promise<void>(r=>{release=r;});
  let executions=0;
  const app=await makeServer(config,{...options,runner:async()=>{executions++;await blocked;return {text:'ok'};}});
  try{
    const first=await app.inject({method:'POST',url:'/v1/jobs',headers:w,payload:{provider:'codex',project:'root',task:'first'}});
    assert.equal(first.statusCode,202);
    const second=await app.inject({method:'POST',url:'/v1/jobs',headers:w,payload:{provider:'claude',project:'nested',task:'second'}});
    assert.equal(second.statusCode,202);assert.equal(executions,1);
    assert.equal((await app.inject({url:'/v1/jobs/'+second.json().id,headers:w})).json().status,'queued');
    // Keep the original directory alive so inode reuse is not possible.
    renameSync(nested,join(dir,'old-nested'));mkdirSync(nested);
    release();
    let status;
    for(let i=0;i<100;i++){status=(await app.inject({url:'/v1/jobs/'+second.json().id,headers:w})).json().status;if(status==='cancelled')break;await sleep(5);}
    assert.equal(status,'cancelled');assert.equal(executions,1);
  }finally{release();await app.close();rmSync(dir,{recursive:true,force:true});}
});

test('worker rate exhaustion cannot prevent an administrator from pausing a provider',async()=>{
  const config=base();config.requestsPerMinute=1;
  const app=await makeServer(config,options);
  try{
    assert.equal((await app.inject({url:'/health',headers:w})).statusCode,200);
    assert.equal((await app.inject({url:'/health',headers:w})).statusCode,429);
    const paused=await app.inject({method:'PUT',url:'/v1/budgets/codex',headers:a,payload:{dailyRequests:100,monthlyRequests:100,paused:true}});
    assert.equal(paused.statusCode,200);assert.equal(paused.json().paused,true);
  }finally{await app.close();}
});

test('IP allowlists normalize mapped IPv4 and IPv6 and reject nonliteral values',()=>{
  const c=configSchema.parse({allowedIps:['::ffff:192.168.20.2','2001:0db8:0:0:0:0:0:1']});
  assert.deepEqual(c.allowedIps,['192.168.20.2','2001:db8::1']);
  assert.throws(()=>configSchema.parse({allowedIps:['192.168.20.0/24']}));
  assert.throws(()=>configSchema.parse({allowedIps:['localhost']}));
  assert.throws(()=>configSchema.parse({cli:{codex:{executable:process.execPath,models:['--unsafe']}}}));
});

test('metered API rejects nested non-function tool shapes and unsupported response format',()=>{
  const tariff={inputUsdPerMillion:1,outputUsdPerMillion:2};
  for(const body of [
    {messages:[{role:'user',content:'hi',tool_calls:[{type:'custom',custom:{name:'compute',input:'x'}}]}]},
    {messages:[{role:'user',content:'hi'}],tools:[{type:'function',function:{name:'f'},extra:'hosted'}]},
    {messages:[{role:'user',content:'hi'}],response_format:{type:'audio'}},
    {messages:[{role:'user',content:'hi'}],tool_choice:{type:'web_search'}}
  ])assert.throws(()=>quote(body,10,10000,tariff,0,true));
  assert(quote({messages:[{role:'user',content:'hi'}],tools:[{type:'function',function:{name:'f',parameters:{type:'object',properties:{}}}}],tool_choice:'auto'},10,10000,tariff,0,true)>0);
});

test('ambiguous and regressing metered streams retain the reservation',async()=>{
  setKey();
  const frames=[
    'data: {"usage":{"prompt_tokens":12,"completion_tokens":9}}\n\ndata: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n',
    'data: {"usage":{"prompt_tokens":120,"completion_tokens":90}}\n\ndata: {"usage":{"prompt_tokens":12,"completion_tokens":9}}\n\ndata: [DONE]\n\n',
    'data: {"usage":{"prompt_tokens":0,"completion_tokens":0}}\n\ndata: [DONE]\n\n',
    'data: {"usage":{"prompt_tokens":12,"completion_tokens":9}}\n\ndata: invalid-json\n\ndata: [DONE]\n\n'
  ];
  for(const frame of frames){
    const app=await makeServer(base(),{...options,fetcher:async()=>new Response(frame,{headers:{'content-type':'text/event-stream'}})});
    try{
      await app.inject({method:'POST',url:'/v1/chat/completions',headers:w,payload:payload('other',true)});
      const paid=(await app.inject({url:'/v1/usage',headers:w})).json().providers.find((p:{id:string})=>p.id==='paid');
      assert.equal(paid.daily.chargedUsd,0.6);assert.equal(paid.daily.unknown,1);
    }finally{await app.close();}
  }
});

test('zero-cost success cannot silently return an entire metered reservation',async()=>{
  setKey();
  const app=await makeServer(base(),{...options,fetcher:async()=>Response.json({choices:[{message:{role:'assistant',content:'ok'}}],usage:{prompt_tokens:0,completion_tokens:0}})});
  try{
    assert.equal((await app.inject({method:'POST',url:'/v1/chat/completions',headers:w,payload:payload('other')})).statusCode,200);
    const paid=(await app.inject({url:'/v1/usage',headers:w})).json().providers.find((p:{id:string})=>p.id==='paid');
    assert.equal(paid.daily.chargedUsd,0.6);assert.equal(paid.daily.unknown,1);
  }finally{await app.close();}
});

test('large nominal provider telemetry does not crash history or budget snapshots',()=>{
  const ledger=new Usage(base(),':memory:');
  try{
    for(let i=0;i<10;i++)ledger.transaction(()=>{
      const id=ledger.reserve({provider:'codex',route:'cli:codex',routeDailyLimit:100,reservationUsd:0});
      ledger.markRunning(id);ledger.settle(id,{outcome:'succeeded',usage:{costUsd:1_000_000_000}});
    });
    assert.equal(ledger.history().rows[0].reportedCostUsd,10_000_000_000);
    assert.equal(ledger.snapshot().providers.find(p=>p.id==='codex')?.daily.chargedUsd,0);
  }finally{ledger.close();}
});

test('unconfirmed CLI termination durably pauses CLI routes and quarantines worker',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'hub-orphan-')),path=join(dir,'state.sqlite');
  const config=base();config.cli.claude={...config.cli.codex!,budgetProvider:'claude'};config.budgets.claude={...config.budgets.codex};
  const oldExit=process.exitCode;
  const app=await makeServer(config,{...options,databasePath:path,runner:async()=>{throw new CliTerminationUncertain();}});
  try{
    const job=await app.inject({method:'POST',url:'/v1/jobs',headers:w,payload:{provider:'codex',project:'game',task:'orphan'}});
    assert.equal(job.statusCode,202);
    let status;
    for(let i=0;i<50;i++){status=(await app.inject({url:'/v1/jobs/'+job.json().id,headers:w})).json().status;if(status==='interrupted')break;await sleep(5);}
    assert.equal(status,'interrupted');assert.equal((await app.inject({url:'/health',headers:w})).statusCode,503);
  }finally{await app.close();process.exitCode=oldExit;}
  const ledger=new Usage(config,path);
  try{assert.equal(ledger.policy('codex').paused,true);assert.equal(ledger.policy('claude').paused,true);}
  finally{ledger.close();rmSync(dir,{recursive:true,force:true});}
});

test('concurrent verified backups publish at most one file and leave no partial staging data',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'hub-backup-race-')),path=join(dir,'state.sqlite'),destination=join(dir,'backup.sqlite'),configPath=join(dir,'config.json');
  const config=base();config.databasePath=path;writeFileSync(configPath,JSON.stringify(config));
  const ledger=new Usage(config,path),previous=process.env.GATEWAY_CONFIG;
  process.env.GATEWAY_CONFIG=configPath;
  try{
    const results=await Promise.allSettled([backupLedger(destination),backupLedger(destination)]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(results.filter(r=>r.status==='rejected').length,1);
    const check=new DatabaseSync(destination,{readOnly:true});
    try{assert.equal(check.prepare('PRAGMA quick_check').get()?.quick_check,'ok');}finally{check.close();}
    assert(!readdirSync(dir).some(name=>name.startsWith('.hub-backup-')));
  }finally{
    if(previous===undefined)delete process.env.GATEWAY_CONFIG;else process.env.GATEWAY_CONFIG=previous;
    ledger.close();rmSync(dir,{recursive:true,force:true});
  }
});

test('dashboard rejects malformed origins which happen to normalize to the expected host',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'hub-origin-'));mkdirSync(join(dir,'assets'));writeFileSync(join(dir,'index.html'),'<!doctype html>');
  const host='dashboard.example.test',origin='https://'+host;
  const app=makeDashboard({hubUrl:'https://example.invalid',origin,password,token:monitor,sessionMinutes:480},{assets:dir,logger:false});
  try{
    for(const malformed of [origin+'/path',origin+'?x=1',origin+'#fragment','https://user@'+host]){
      const r=await app.inject({method:'POST',url:'/dashboard/api/login',headers:{host,origin:malformed},payload:{password}});assert.equal(r.statusCode,403);
    }
    assert.equal((await app.inject({method:'POST',url:'/dashboard/api/login',headers:{host,origin},payload:{password}})).statusCode,200);
  }finally{await app.close();rmSync(dir,{recursive:true,force:true});}
});

test('graceful shutdown closes job event streams and cancels running work',async()=>{
  const app=await makeServer(base(),{...options,runner:async(_req,_config,_cwd,signal)=>{await sleep(60_000,undefined,{signal});return {text:'unexpected'};}});
  try{
    const url=await app.listen({host:'127.0.0.1',port:0});
    const job=await app.inject({method:'POST',url:'/v1/jobs',headers:w,payload:{provider:'codex',project:'game',task:'long job'}});
    assert.equal(job.statusCode,202);
    const response=await fetch(url+'/v1/jobs/'+job.json().id+'/events',{headers:w,signal:AbortSignal.timeout(5000)});
    const reader=response.body!.getReader();assert.equal(response.status,200);assert.equal((await reader.read()).done,false);
    const result=await Promise.race([app.close().then(()=>true),sleep(2500,false,{ref:false})]);
    assert.equal(result,true);
    await reader.cancel();
  }finally{await app.close();}
});
