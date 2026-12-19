import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { configSchema } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { makeDashboard } from '../src/dashboard-main.ts';

const token='worker-'.padEnd(64,'x'),adminToken='admin-'.padEnd(64,'y'),dashboardToken='dashboard-'.padEnd(64,'z'),password='password-'.padEnd(64,'p');
const worker={authorization:'Bearer '+token},admin={authorization:'Bearer '+adminToken},monitor={authorization:'Bearer '+dashboardToken};
const origin='https://dashboard.example.test',host='dashboard.example.test';
const config=()=>configSchema.parse({budgets:{codex:{billing:'subscription',dailyRequests:5,monthlyRequests:10},paid:{billing:'metered',dailyRequests:10,monthlyRequests:20,dailyUsd:1,monthlyUsd:5}},cli:{codex:{enabled:true,executable:process.execPath}},workspaces:{game:process.cwd()}});
const settings={hubUrl:'https://worker.example.test:8787',origin,password,token:dashboardToken,sessionMinutes:480};

test('dashboard credential is scoped to metadata and audited optimistic budget writes',async()=>{
  const app=await makeServer(config(),{token,adminToken,dashboardToken,databasePath:':memory:',logger:false,runner:async()=>({text:'SECRET RESULT',usage:{inputTokens:20,outputTokens:4}})});
  try{
    assert.equal((await app.inject({url:'/v1/dashboard/snapshot',headers:worker})).statusCode,401);
    assert.equal((await app.inject({url:'/v1/dashboard/snapshot',headers:admin})).statusCode,401);
    for(const url of ['/health','/v1/jobs','/v1/usage','/v1/budgets','/v1/budgets/audit','/metrics'])assert.equal((await app.inject({url,headers:monitor})).statusCode,401,url);
    assert.equal((await app.inject({method:'POST',url:'/v1/jobs',headers:monitor,payload:{provider:'codex',project:'game',task:'SECRET PROMPT'}})).statusCode,401);
    const job=await app.inject({method:'POST',url:'/v1/jobs',headers:worker,payload:{provider:'codex',project:'game',task:'SECRET PROMPT'}});assert.equal(job.statusCode,202);
    const id=job.json().id;
    for(let i=0;i<100;i++){if((await app.inject({url:'/v1/jobs/'+id,headers:worker})).json().status==='succeeded')break;await sleep(5);}
    const snapshot=await app.inject({url:'/v1/dashboard/snapshot',headers:monitor});assert.equal(snapshot.statusCode,200);assert(!snapshot.body.includes('SECRET'));assert.equal(snapshot.json().jobs[0].id,id);assert.equal(snapshot.json().usage.providers.find((p:{id:string})=>p.id==='codex').daily.requests,1);
    assert.equal((await app.inject({url:'/v1/jobs/'+id,headers:monitor})).statusCode,401);
    const expected=snapshot.json().usage.providers.find((p:{id:string})=>p.id==='paid').policy;
    const limits={dailyRequests:8,monthlyRequests:16,dailyUsd:0.5,monthlyUsd:2,paused:true};
    const update={method:'PUT' as const,url:'/v1/dashboard/budgets/paid',payload:{expected,limits}};
    assert.equal((await app.inject({...update,headers:worker})).statusCode,401);
    assert.equal((await app.inject({...update,headers:monitor})).statusCode,200);
    assert.equal((await app.inject({...update,headers:monitor})).statusCode,409);
    assert.equal((await app.inject({url:'/v1/budgets/audit',headers:admin})).json().changes.length,1);
    assert.equal((await app.inject({url:'/v1/budgets',headers:worker})).json().providers.find((p:{id:string})=>p.id==='paid').policy.monthlyUsd,2);
  }finally{await app.close();}
});

test('Docker dashboard authenticates sessions, enforces CSRF, forwards only scoped operations',async()=>{
  const assets=mkdtempSync(join(tmpdir(),'hub-web-'));
  mkdirSync(join(assets,'assets'));writeFileSync(join(assets,'index.html'),'<!doctype html><title>Hub</title>');writeFileSync(join(assets,'assets','index-test.js'),'console.log("ok")');
  const app=await makeServer(config(),{token,adminToken,dashboardToken,databasePath:':memory:',logger:false});
  const proxy=makeDashboard(settings,{assets,logger:false,fetcher:async(input,init)=>{
    const url=new URL(String(input));assert.equal(url.origin,'https://worker.example.test:8787');assert.equal(new Headers(init?.headers).get('authorization'),'Bearer '+dashboardToken);
    assert(['GET','PUT'].includes(init?.method??''));assert(url.pathname.startsWith('/v1/dashboard/'));
    const r=await app.inject({url:url.pathname,method:init?.method==='PUT'?'PUT':'GET',headers:Object.fromEntries(new Headers(init?.headers)),...(init?.body?{payload:String(init.body)}:{})});
    return new Response(r.body,{status:r.statusCode,headers:{'content-type':'application/json'}});
  }});
  try{
    const h={host,origin};
    const index=await proxy.inject({url:'/dashboard/',headers:h});assert.equal(index.statusCode,200);assert(index.headers['content-security-policy']);assert(!index.body.includes(password));
    assert.equal((await proxy.inject({url:'/dashboard/assets/index-test.js',headers:h})).statusCode,200);
    assert.equal((await proxy.inject({url:'/dashboard/',headers:{host:'evil.test'}})).statusCode,403);
    assert.equal((await proxy.inject({url:'/dashboard/api/snapshot',headers:h})).statusCode,401);
    assert.equal((await proxy.inject({method:'POST',url:'/dashboard/api/login',headers:{host,origin:'https://evil.test'},payload:{password}})).statusCode,403);
    assert.equal((await proxy.inject({method:'POST',url:'/dashboard/api/login',headers:h,payload:{password:'wrong'}})).statusCode,401);
    const login=await proxy.inject({method:'POST',url:'/dashboard/api/login',headers:h,payload:{password}});assert.equal(login.statusCode,200);
    const raw=String(login.headers['set-cookie']);assert(raw.includes('HttpOnly'));assert(raw.includes('Secure'));assert(raw.includes('SameSite=Strict'));assert(!login.body.includes(dashboardToken));
    const cookie=raw.split(';')[0],csrf=login.json().csrf,session={...h,cookie};
    const snap=await proxy.inject({url:'/dashboard/api/snapshot',headers:session});assert.equal(snap.statusCode,200);
    const expected=snap.json().usage.providers.find((p:{id:string})=>p.id==='paid').policy;
    const update={method:'PUT' as const,url:'/dashboard/api/budgets/paid',payload:{expected,limits:{dailyRequests:2,monthlyRequests:3,dailyUsd:0.1,monthlyUsd:0.2,paused:false}}};
    assert.equal((await proxy.inject({...update,headers:session})).statusCode,403);
    assert.equal((await proxy.inject({...update,headers:{...session,'x-csrf-token':csrf,origin:'https://evil.test'}})).statusCode,403);
    assert.equal((await proxy.inject({...update,headers:{...session,'x-csrf-token':csrf}})).statusCode,200);
    assert.equal((await proxy.inject({...update,headers:{...session,'x-csrf-token':csrf}})).statusCode,409);
    assert.equal((await proxy.inject({url:'/v1/jobs',headers:session})).statusCode,404);
    assert.equal((await proxy.inject({method:'POST',url:'/dashboard/api/logout',headers:{...session,'x-csrf-token':csrf}})).statusCode,200);
    assert.equal((await proxy.inject({url:'/dashboard/api/snapshot',headers:session})).statusCode,401);
    for(let i=0;i<5;i++)assert.equal((await proxy.inject({method:'POST',url:'/dashboard/api/login',headers:h,payload:{password:'wrong'}})).statusCode,401);
    assert.equal((await proxy.inject({method:'POST',url:'/dashboard/api/login',headers:h,payload:{password}})).statusCode,429);
  }finally{await proxy.close();await app.close();rmSync(assets,{recursive:true,force:true});}
});

test('dashboard rejects insecure upstream and non-loopback HTTP; distinct hub credentials required',async()=>{
  assert.throws(()=>makeDashboard({...settings,hubUrl:'http://worker.example.test:8787'}),/HTTPS/);
  assert.throws(()=>makeDashboard({...settings,origin:'http://dashboard.example.test'}),/HTTPS/);
  assert.throws(()=>makeDashboard({...settings,password:dashboardToken}),/differ/);
  await assert.rejects(makeServer(config(),{token,dashboardToken:token,databasePath:':memory:',logger:false}),/distinct/);
});
