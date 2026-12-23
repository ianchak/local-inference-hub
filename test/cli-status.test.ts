import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { configSchema, type Provider } from '../src/config.ts';
import { CliFailure, failureReason, invocation, runCli, terminate } from '../src/cli.ts';
import { CliStatus, probeSignIn } from '../src/cli-status.ts';
import { makeDashboard } from '../src/dashboard-main.ts';
import { makeServer } from '../src/server.ts';

const token='a'.repeat(40),headers={authorization:'Bearer '+token};
const fixture=resolve('test/official-cli-fixture.mjs');
const budget={billing:'subscription',dailyRequests:100,monthlyRequests:1000};
const config=(state='ok',codex:object={})=>configSchema.parse({budgets:{codex:budget,claude:budget},workspaces:{game:process.cwd()},cli:{
  codex:{enabled:true,executable:process.execPath,prefixArgs:[fixture,state],models:['example'],...codex},
  claude:{enabled:true,executable:process.execPath,prefixArgs:[fixture,state]}}});
const job=(provider:Provider,task='hello & literal')=>({provider,task,project:'game',mode:'read-only' as const});
const run=(provider:Provider,c:ReturnType<typeof config>,extra:object={})=>runCli({...job(provider),...extra},c.cli[provider]!,process.cwd(),new AbortController().signal);

test('both CLIs accept the arguments the hub gives them, with and without a model or tools',async()=>{
  for(const c of [config(),config('ok',{answerOnly:true})])for(const extra of [{},{model:'example'}]){
    const result=await run('codex',c,extra);
    assert.deepEqual(result,{text:'hello & literal',usage:{inputTokens:9,outputTokens:2,cachedInputTokens:4}});
  }
  assert.equal((await run('claude',config())).text,'hello & literal');
});
test('answer-only Codex starts without file, command, web and app tools, and cannot write',()=>{
  const args=(answerOnly:boolean)=>invocation(job('codex'),config('ok',{answerOnly}).cli.codex!).args.slice(2);
  assert.equal(args(true)[0],'exec');assert.equal(args(false)[0],'exec');assert(!args(false).includes('--disable'));
  const off=args(true).filter((_,i,all)=>all[i-1]==='--disable');
  for(const tool of ['shell_tool','unified_exec','view_image','apps','plugins','browser_use','computer_use','code_mode_host'])assert(off.includes(tool),tool);
  assert(args(true).includes('web_search="disabled"'));assert(args(true).includes('--ignore-rules'));assert.equal(args(true).at(-1),'-');
  assert.throws(()=>config('ok',{answerOnly:true,allowWorkspaceWrite:true}),/answer-only/);
});
test('a refusal is told apart without passing the CLI message on',async()=>{
  const failure=async(p:Provider,state:string)=>{try{await run(p,config(state));}catch(e){assert(e instanceof CliFailure);return [e.reason,e.message];}assert.fail('no failure');};
  assert.deepEqual(await failure('codex','limited'),['plan_limit','Codex has reached its plan limit']);
  assert.deepEqual(await failure('claude','limited'),['plan_limit','Claude has reached its plan limit']);
  assert.deepEqual(await failure('claude','signed-out'),['signed_out','Claude is not signed in on this worker']);
  for(const text of ['Not logged in \u00b7 Please run /login','Login expired \u00b7 Please run /login','unexpected status 401 Unauthorized','OAuth token revoked'])assert.equal(failureReason(text),'signed_out',text);
  for(const text of ["You've hit your weekly limit","You've hit your Opus limit","Out of usage credits","You've hit your org's monthly spend limit"])assert.equal(failureReason(text),'plan_limit',text);
  for(const text of ['The model is overloaded','',undefined,{message:'limit'}])assert.equal(failureReason(text),undefined);
});
test('the sign-in is asked from the CLI itself, by exit code',async()=>{
  for(const provider of ['codex','claude'] as const){
    assert.equal(await probeSignIn(provider,config('ok').cli[provider]!),true);
    assert.equal(await probeSignIn(provider,config('signed-out').cli[provider]!),false);
    assert.equal(await probeSignIn(provider,{...config().cli[provider]!,executable:resolve('no-such-program.exe')}),undefined);
  }
});
test('a signed-out CLI is not available and takes no job, until it is signed in again',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-23T12:00:00Z')});
  let claude:boolean|undefined=false,asked=0;
  const app=await makeServer(config(),{token,databasePath:':memory:',logger:false,signIn:async p=>{asked++;return p==='claude'?claude:true;}});
  const routes=async()=>Object.fromEntries((await app.inject({url:'/v1/providers',headers})).json().providers.map((r:{id:string;status:string;available:boolean})=>[r.id,[r.status,r.available]]));
  const submit=()=>app.inject({method:'POST',url:'/v1/jobs',headers,payload:job('claude')});
  try{
    assert.deepEqual(await routes(),{codex:['configured',true],claude:['signed_out',false]});
    const refused=await submit();
    assert.equal(refused.statusCode,503);assert.equal(refused.json().error.type,'cli_signed_out');
    assert.equal((await app.inject({url:'/v1/usage',headers})).json().providers.find((p:{id:string})=>p.id==='claude').daily.requests,0);
    assert.equal(asked,2,'asked once per CLI while the answer is fresh');
    claude=true;t.mock.timers.tick(16_000);
    assert.deepEqual((await routes()).claude,['configured',true]);
    const accepted=await submit();assert.equal(accepted.statusCode,202);
    let ended;for(let i=0;i<200;i++){ended=(await app.inject({url:'/v1/jobs/'+accepted.json().id,headers})).json().status;if(ended==='succeeded')break;await sleep(25);}
    assert.equal(ended,'succeeded');
    // A CLI that cannot be asked counts as configured: its next job tells.
    claude=undefined;t.mock.timers.tick(16_000);
    assert.deepEqual((await routes()).claude,['configured',true]);
  }finally{await app.close();}
});
test('a job refused at the plan limit makes the CLI unavailable for a while, and a success clears it',async()=>{
  const app=await makeServer(config('limited'),{token,databasePath:':memory:',logger:false,signIn:async()=>true});
  try{
    const id=(await app.inject({method:'POST',url:'/v1/jobs',headers,payload:job('codex')})).json().id;
    let done;for(let i=0;i<200;i++){done=(await app.inject({url:'/v1/jobs/'+id,headers})).json();if(done.status==='failed')break;await sleep(25);}
    assert.equal(done.error,'Codex has reached its plan limit');
    const codex=(await app.inject({url:'/v1/providers',headers})).json().providers.find((r:{id:string})=>r.id==='codex');
    assert.equal(codex.status,'plan_limit');assert.equal(codex.available,false);
    const next=await app.inject({method:'POST',url:'/v1/jobs',headers,payload:job('codex')});
    assert.equal(next.statusCode,429);assert.equal(next.json().error.type,'cli_plan_limit');
  }finally{await app.close();}
  const status=new CliStatus(config(),async()=>true);
  status.record('codex','plan_limit',false);assert.equal(status.state('codex'),'plan_limit');
  status.record('codex',undefined,false);assert.equal(status.state('codex'),'plan_limit','another failure proves nothing');
  status.record('codex',undefined,true);assert.equal(status.state('codex'),undefined);
});
test('stopping a CLI that has just ended by itself is confirmed, and does not quarantine the hub',async()=>{
  const child=spawn(process.execPath,['-e',''],{stdio:'ignore',windowsHide:true,detached:process.platform!=='win32'});
  await once(child,'exit');
  assert.equal(await terminate(child),true);
  const alive=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true,detached:process.platform!=='win32'});
  await once(alive,'spawn');
  const ended=once(alive,'exit');
  assert.equal(await terminate(alive),true);await ended;
});
test('the dashboard reads a hub on this machine over plain HTTP, and any other hub over HTTPS only',()=>{
  const settings={origin:'http://localhost:8788',password:'p'.repeat(40),token:'d'.repeat(40),sessionMinutes:480};
  for(const hubUrl of ['http://127.0.0.1:8787','http://localhost:8787','http://[::1]:8787','https://worker.example.test:8787'])assert.doesNotThrow(()=>{void makeDashboard({...settings,hubUrl},{logger:false}).close();},hubUrl);
  for(const hubUrl of ['http://192.0.2.10:8787','http://127.0.0.1.example.test','http://worker.example.test:8787','ftp://127.0.0.1'])assert.throws(()=>makeDashboard({...settings,hubUrl},{logger:false}),/HTTPS/,hubUrl);
});
