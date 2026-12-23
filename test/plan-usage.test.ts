import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { setImmediate as soon, setTimeout as sleep } from 'node:timers/promises';
import { CliFailure } from '../src/cli.ts';
import { CliStatus } from '../src/cli-status.ts';
import { configSchema, type Provider } from '../src/config.ts';
import { dashboardSnapshot } from '../src/dashboard-contract.ts';
import { isReached, stop, type PlanUsage } from '../src/plan-limits.ts';
import { claudeUsage, codexUsage, probeUsage } from '../src/plan-usage.ts';
import { makeServer } from '../src/server.ts';

const NOW=Date.parse('2026-03-18T12:00:00Z'),at=(minutes:number)=>new Date(NOW+minutes*60_000).toISOString();
const token='w'.repeat(40),dashboardToken='d'.repeat(40),headers={authorization:'Bearer '+token};
const budget={billing:'subscription',dailyRequests:100,monthlyRequests:1000},fixture=resolve('test/official-cli-fixture.mjs');
const config=(state='ok')=>configSchema.parse({budgets:{codex:budget,claude:budget},workspaces:{game:process.cwd()},cli:Object.fromEntries(['codex','claude'].map(id=>[id,{enabled:true,executable:process.execPath,prefixArgs:[fixture,state]}]))});
const plan=(usedPercent:number,more:Partial<PlanUsage>={},limit:Partial<PlanUsage['limits'][number]>={}):PlanUsage=>({limits:[{name:'Week',usedPercent,resetsAt:null,stopsJobs:true,...limit}],...stop(false),checkedAt:new Date().toISOString(),...more});
const report=(limits:unknown,extra?:object)=>JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'Top skills: /private-project'}]},usage_report:{session:{},rate_limits:{limits,extra_usage:extra}}});

test('Claude Code\'s usage report: only its limits are kept, and a limit of one model does not stop jobs',()=>{
  const usage=claudeUsage(report([
    {kind:'session',percent:23,resets_at:'2026-03-18T21:00:00+00:00',scope:null},{kind:'weekly_all',percent:82.4,resets_at:null,scope:null},
    {kind:'weekly_scoped',percent:100,resets_at:null,scope:{model:{display_name:'Large'},surface:null}},{kind:'monthly_new',percent:1,resets_at:'never'}],{is_enabled:true,monthly_limit:4000}),NOW)!;
  assert.deepEqual(usage,{stopsAt:95,paidBeyond:true,checkedAt:at(0),limits:[{name:'Session',usedPercent:23,resetsAt:'2026-03-18T21:00:00.000Z',stopsJobs:true},{name:'Week',usedPercent:82.4,resetsAt:null,stopsJobs:true},
    {name:'Week (Large)',usedPercent:100,resetsAt:null,stopsJobs:false},{name:'Monthly new',usedPercent:1,resetsAt:null,stopsJobs:true}]});
  assert(!JSON.stringify(usage).includes('private'));
  assert.equal(isReached(usage,NOW),false);
  for(const line of ['','{"type":"result"}',report(null)])assert.equal(claudeUsage(line,NOW),undefined);
  assert.throws(()=>claudeUsage('{"usage_report"'));
});
test('Codex\'s rate limits: names for the windows, seconds or milliseconds, and a no without a full window',()=>{
  const window=(usedPercent:number,windowDurationMins:number,resetsAt:number)=>({usedPercent,windowDurationMins,resetsAt});
  const read=(r:object,more:object={})=>codexUsage({accountId:'private-account',rateLimits:{primary:null,secondary:null,...r},...more},NOW);
  const usage=read({primary:window(39,300,NOW/1000+3600),secondary:window(12,10_080,NOW+7_200_000),credits:{hasCredits:true,unlimited:false,balance:'12'}});
  assert.deepEqual(usage,{stopsAt:95,paidBeyond:true,checkedAt:at(0),limits:[{name:'5 hours',usedPercent:39,resetsAt:at(60),stopsJobs:true},{name:'Week',usedPercent:12,resetsAt:at(120),stopsJobs:true}]});
  assert.deepEqual([60,300,1440,4320,10_080].map(m=>read({primary:window(1,m,0)}).limits[0]!.name),['1 hour','5 hours','1 day','3 days','Week']);
  for(const [r,more] of [[{primary:window(60,300,0)},{ordinaryUsageAllowed:false}],[{rateLimitReachedType:'workspace_limit'},{}]] as const)assert.equal(isReached(read(r,more),NOW),true);
  assert.equal(isReached(read({primary:window(60,300,0)},{ordinaryUsageAllowed:true}),NOW),false);
  assert.throws(()=>codexUsage({rateLimits:'none'}));
});
test('jobs stop at the limit, a little earlier where going on costs money, and go on after the reset',()=>{
  assert.deepEqual([99.9,100].map(p=>isReached(plan(p),NOW)),[false,true]);
  assert.deepEqual([94.9,95].map(p=>isReached(plan(p,stop(true)),NOW)),[false,true]);
  assert.deepEqual([at(1),at(-1)].map(resetsAt=>isReached(plan(100,{},{resetsAt}),NOW)),[true,false]);
  assert.equal(isReached(plan(100,{},{stopsJobs:false}),NOW),false);
});
test('both CLIs are asked in the way they accept, and one that cannot say is simply unknown',async()=>{
  for(const id of ['codex','claude'] as const){
    const usage=await probeUsage(id,config().cli[id]!);
    assert.deepEqual(usage!.limits.map(l=>[l.usedPercent,l.stopsJobs]),[[24,true],[41,true]],id);
    assert.equal(isReached(usage!),false);assert(!JSON.stringify(usage).includes('private'));
    assert.equal(isReached((await probeUsage(id,config('limited').cli[id]!))!),true);
    assert.equal(await probeUsage(id,{...config().cli[id]!,executable:resolve('no-such-program.exe')}),undefined);
    assert.equal(await probeUsage(id,{...config().cli[id]!,prefixArgs:['-e','']}),undefined);
  }
  // Signed out: both say so at once, and nobody waits for a time limit.
  const start=Date.now();
  assert.deepEqual(await Promise.all((['codex','claude'] as const).map(id=>probeUsage(id,config('signed-out').cli[id]!))),[undefined,undefined]);
  assert(Date.now()-start<10_000);
});
/** A gateway whose CLIs report what the test says. */
async function gateway(usage:Partial<Record<Provider,PlanUsage>>){
  const asked:Provider[]=[],ran:Provider[]=[];
  const app=await makeServer(config(),{token,dashboardToken,databasePath:':memory:',logger:false,signIn:async()=>true,planUsage:async id=>{asked.push(id);return usage[id];},
    runner:async request=>{ran.push(request.provider);return {text:'done'};}});
  const providers=async()=>Object.fromEntries((await app.inject({url:'/v1/providers',headers})).json().providers.map((r:{id:string})=>[r.id,r]));
  const submit=(provider:Provider)=>app.inject({method:'POST',url:'/v1/jobs',headers,payload:{provider,project:'game',task:'hello'}});
  const finished=async(id:string)=>{for(let i=0;i<200;i++){const job=(await app.inject({url:'/v1/jobs/'+id,headers})).json();if(!['queued','running'].includes(job.status))return job;await sleep(10);}assert.fail('the job did not end');};
  return {app,asked,ran,providers,submit,finished};
}
test('a CLI route says which models a job may ask for, and an API route does not',async()=>{
  const c=config();c.cli.claude!.models=['sonnet','opus'];c.cli.claude!.defaultModel='sonnet';
  const asked:(string|undefined)[]=[],app=await makeServer(c,{token,dashboardToken,databasePath:':memory:',logger:false,signIn:async()=>true,planUsage:async()=>undefined,runner:async request=>{asked.push(request.model);return {text:'done'};}});
  try{
    const routes=(await app.inject({url:'/v1/providers',headers})).json().providers,route=(id:string)=>routes.find((r:{id:string})=>r.id===id);
    assert.deepEqual([route('claude').models,route('claude').defaultModel],[['sonnet','opus'],'sonnet']);
    assert.deepEqual([route('codex').models,route('codex').defaultModel],[[],null]);
    const submit=(model:string)=>app.inject({method:'POST',url:'/v1/jobs',headers,payload:{provider:'claude',project:'game',task:'hello',model}});
    const {id}=(await submit('opus')).json();
    for(let i=0;i<100&&!asked.length;i++)await sleep(10);
    assert.deepEqual([asked,(await app.inject({url:'/v1/jobs/'+id,headers})).json().model],[['opus'],'opus']);
    assert.equal((await submit('haiku')).json().error.message,'Model is not allowlisted');
    const snapshot=dashboardSnapshot.parse((await app.inject({url:'/v1/dashboard/snapshot',headers:{authorization:'Bearer '+dashboardToken}})).json());
    assert.deepEqual(snapshot.providers.find(r=>r.id==='claude')!.models,['sonnet','opus']);
  }finally{await app.close();}
});
test('a full plan makes its source unavailable and takes no job; the others go on',async()=>{
  const g=await gateway({codex:plan(39),claude:plan(100,{},{resetsAt:new Date(Date.now()+3_600_000).toISOString()})});
  try{
    // Nobody who only looks waits for the report: the first look starts it.
    assert.equal((await g.providers()).claude.plan,null);await soon();
    const {codex,claude}=await g.providers();
    assert.deepEqual([codex.status,codex.available,codex.plan.limits[0].usedPercent],['configured',true,39]);
    assert.deepEqual([claude.status,claude.available,claude.plan.limits[0].usedPercent],['plan_limit',false,100]);
    const refused=await g.submit('claude');
    assert.equal(refused.statusCode,429);assert.equal(refused.json().error.type,'cli_plan_limit');
    assert.equal((await g.app.inject({url:'/v1/usage',headers})).json().providers.find((p:{id:string})=>p.id==='claude').daily.requests,0);
    assert.equal((await g.finished((await g.submit('codex')).json().id)).status,'succeeded');
    assert.deepEqual(g.ran,['codex']);
    const snapshot=dashboardSnapshot.parse((await g.app.inject({url:'/v1/dashboard/snapshot',headers:{authorization:'Bearer '+dashboardToken}})).json());
    assert.equal(snapshot.providers.find(r=>r.id==='claude')!.plan!.limits[0]!.usedPercent,100);
  }finally{await g.app.close();}
});
test('a report that is too old for how full the plan is gets renewed before the job, and can stop it',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const usage:Partial<Record<Provider,PlanUsage>>={codex:plan(30),claude:plan(82)},g=await gateway(usage);
  const count=(id:Provider)=>g.asked.filter(x=>x===id).length;
  try{
    await g.providers();await soon();
    for(let i=0;i<5;i++)await g.providers();
    assert.deepEqual([count('codex'),count('claude')],[1,1],'a report serves everybody for a while');
    t.mock.timers.tick(61_000);
    usage.claude=plan(100);
    const job=await g.finished((await g.submit('claude')).json().id);
    assert.deepEqual([job.status,job.error],['failed','Claude has reached its plan limit']);
    assert.equal((await g.finished((await g.submit('codex')).json().id)).status,'succeeded');
    assert.deepEqual(g.ran,['codex'],'the full plan was not touched');
    assert.deepEqual([count('codex'),count('claude')],[1,2],'a plan at 30% needs no new report yet');
    // Codex used some of its plan: the next look asks again, without waiting. Claude did not start.
    await g.providers();await soon();
    assert.deepEqual([count('codex'),count('claude')],[2,2]);
    t.mock.timers.tick(10*60_000);await g.providers();await soon();
    assert.deepEqual([count('codex'),count('claude')],[3,3]);
  }finally{await g.app.close();}
});
test('numbers do not outlive a CLI that stopped answering, but a limit that is still reached does',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const answers:Partial<Record<Provider,PlanUsage>>={codex:plan(39,{checkedAt:at(0)}),claude:plan(100,{checkedAt:at(0)},{resetsAt:at(180)})};
  const status=new CliStatus(config(),async()=>true,async id=>answers[id]);
  const used=()=>(['codex','claude'] as const).map(id=>status.plan(id)?.limits[0]!.usedPercent);
  await status.refresh();await soon();
  delete answers.codex;delete answers.claude;
  t.mock.timers.tick(59*60_000);await status.refresh();await soon();
  assert.deepEqual(used(),[39,100]);
  t.mock.timers.tick(2*60_000);
  assert.deepEqual([used(),status.state('codex'),status.state('claude')],[[undefined,100],undefined,'plan_limit']);
  t.mock.timers.tick(120*60_000);
  assert.deepEqual([used(),status.state('claude')],[[undefined,undefined],undefined]);
});
test('another sign-in does not keep the limits of the account before',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  let signedIn=true,answer:PlanUsage|undefined=plan(100);
  const status=new CliStatus(config(),async()=>signedIn,async()=>answer),look=async()=>{t.mock.timers.tick(16_000);await status.refresh();await soon();return status.state('claude');};
  assert.equal(await look(),'plan_limit');
  signedIn=false;assert.equal(await look(),'signed_out');
  signedIn=true;answer=undefined;assert.equal(await look(),undefined);
  assert.equal(status.plan('claude'),undefined);
});
test('cancelling a job does not wait for a slow report, and starts nothing',async()=>{
  let asked=()=>{};const waiting=new Promise<void>(done=>{asked=done;}),ran:Provider[]=[];
  const app=await makeServer(config(),{token,databasePath:':memory:',logger:false,signIn:async()=>true,planUsage:()=>new Promise(()=>asked()),runner:async request=>{ran.push(request.provider);return {text:'done'};}});
  try{
    const {id}=(await app.inject({method:'POST',url:'/v1/jobs',headers,payload:{provider:'claude',project:'game',task:'hello'}})).json();
    await waiting;
    await app.inject({method:'DELETE',url:'/v1/jobs/'+id,headers});await soon();
    assert.equal((await app.inject({url:'/v1/jobs/'+id,headers})).json().status,'cancelled');
    assert.deepEqual(ran,[]);
  }finally{await app.close();}
});
test('the source is back when its limit resets, not after a fixed time, and a lost report changes nothing',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  let answer:PlanUsage|undefined=plan(100,{},{resetsAt:at(4)});
  const status=new CliStatus(config(),async()=>true,async()=>answer);
  await status.beforeJob('claude');
  status.record('claude','plan_limit',false);
  answer=undefined;await status.beforeJob('claude');
  assert.equal(status.state('claude'),'plan_limit');
  t.mock.timers.tick(5*60_000);
  assert.equal(status.state('claude'),undefined);
  // Refused although the report has room, for example at the limit of one model: that is held for a while.
  answer=plan(10);await status.beforeJob('claude');
  status.record('claude','plan_limit',false);
  assert.equal(status.state('claude'),'plan_limit');
  t.mock.timers.tick(15*60_000+1);
  assert.equal(status.state('claude'),undefined);
  assert(new CliFailure('x') instanceof Error);
});
test('the dashboard\'s image contains every file its server needs',()=>{
  const needed=new Set<string>(),visit=(file:string)=>{
    if(needed.has(file))return;needed.add(file);
    for(const [,path] of readFileSync(file,'utf8').matchAll(/from '(\.[^']+\.ts)'/g))visit(join(dirname(file),path!));
  };
  visit(resolve('src/dashboard-main.ts'));
  const copied=[...readFileSync('Dockerfile.dashboard','utf8').matchAll(/\/app\/(src\/[a-z-]+\.ts)/g)].map(m=>m[1]!).sort();
  assert.deepEqual(copied,[...needed].map(f=>relative(process.cwd(),f).replaceAll('\\','/')).sort());
});
