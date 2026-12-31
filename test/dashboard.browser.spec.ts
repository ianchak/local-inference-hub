import { test, expect } from '@playwright/test';
import type { FastifyInstance } from 'fastify';
import { configSchema } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import type { ConnectionStatus } from '../src/connection-status.ts';
import { makeDashboard } from '../src/dashboard-main.ts';

const origin='http://127.0.0.1:8789',openOrigin='http://127.0.0.1:8790';
const token='worker-'.padEnd(64,'x'),dashboardToken='dashboard-'.padEnd(64,'z'),password='password-'.padEnd(64,'p');
let hub:FastifyInstance,dashboard:FastifyInstance,open:FastifyInstance;
let finishJob!:()=>void;
let upstreamMode:'healthy'|'offline'|'incompatible'='healthy';
let connection:ConnectionStatus|null=null;
// What the test wants the hub to say about a CLI, on top of its own answer.
let routes:Record<string,object>={};
test.beforeAll(async()=>{
  const wait=new Promise<void>(r=>{finishJob=r;});
  hub=await makeServer(configSchema.parse({budgets:{
    codex:{billing:'subscription',dailyRequests:20,monthlyRequests:300},
    claude:{billing:'subscription',dailyRequests:30,monthlyRequests:500},
    local:{billing:'local',dailyRequests:1000,monthlyRequests:20000},
    'openai-api':{billing:'metered',dailyRequests:50,monthlyRequests:500,dailyUsd:2,monthlyUsd:30},
    'anthropic-api':{billing:'metered',dailyRequests:30,monthlyRequests:300,dailyUsd:2,monthlyUsd:20}
  },cli:{codex:{enabled:true,executable:process.execPath},claude:{enabled:true,executable:process.execPath}},workspaces:{studio:process.cwd()}}),
  {token,dashboardToken,databasePath:':memory:',logger:false,connection:()=>connection,runner:async()=>{await wait;return {text:'test answer',usage:{inputTokens:14400,outputTokens:3200}};}});
  for(const provider of ['codex','claude'])await hub.inject({method:'POST',url:'/v1/jobs',headers:{authorization:'Bearer '+token},payload:{provider,project:'studio',task:'test fixture'}});
  const fetcher:typeof fetch=async(input,init)=>{
    if(upstreamMode==='offline')throw new Error('test network disconnect');
    if(upstreamMode==='incompatible')return Response.json({status:'ok'});
    const url=new URL(String(input)),r=await hub.inject({url:url.pathname,method:init?.method==='PUT'?'PUT':'GET',headers:Object.fromEntries(new Headers(init?.headers)),...(init?.body?{payload:String(init.body)}:{})});
    const body=url.pathname==='/v1/dashboard/snapshot'?JSON.stringify({...r.json(),providers:r.json().providers.map((p:{id:string})=>({...p,...routes[p.id]}))}):r.body;
    return new Response(body,{status:r.statusCode,headers:{'content-type':'application/json'}});
  };
  const settings={hubUrl:'https://worker.example.test:8787',token:dashboardToken,sessionMinutes:480};
  dashboard=makeDashboard({...settings,origin,password},{logger:false,fetcher});
  open=makeDashboard({...settings,origin:openOrigin,listen:['127.0.0.1']},{logger:false,fetcher});
  await dashboard.listen({host:'127.0.0.1',port:8789});
  await open.listen({host:'127.0.0.1',port:8790});
});
test.afterAll(async()=>{finishJob?.();await dashboard?.close();await open?.close();await hub?.close();});

test('operator can sign in, see active jobs, change budget, use mobile layout and sign out',async({page},info)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.setViewportSize({width:1440,height:1000});
  await page.goto(origin+'/dashboard/');
  await page.getByLabel('Dashboard password').fill(password);
  await page.getByRole('button',{name:'Sign in'}).click();
  await expect(page.getByRole('heading',{name:'Providers & budgets'})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Server connection'})).toHaveCount(0);
  await page.screenshot({path:info.outputPath('desktop.png'),fullPage:true});
  await page.getByRole('button',{name:'Edit OpenAI API budget'}).click();
  await page.getByLabel('Monthly USD limit').fill('25');
  await page.screenshot({path:info.outputPath('edit-budget.png')});
  await page.getByRole('button',{name:'Save limits'}).click();
  await expect(page.getByText('OpenAI API budget updated')).toBeVisible();
  await expect(page.getByText('of $25.00 left')).toBeVisible({timeout:15000});
  await page.getByRole('button',{name:'Active',exact:true}).click();
  await page.getByRole('textbox',{name:'Search jobs'}).fill('studio');
  await expect(page.getByRole('row').filter({hasText:'studio'})).toHaveCount(2);
  await page.getByRole('button',{name:'Today',exact:true}).click();
  await expect(page.getByRole('button',{name:'Today',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:info.outputPath('mobile.png'),fullPage:true});
  const widths=await page.evaluate<{client:number;scroll:number}>('({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth})');
  expect(widths.scroll).toBeLessThanOrEqual(widths.client+1);
  await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('button',{name:'Sign out'}).click();
  await expect(page.getByRole('heading',{name:'Sign in to your hub'})).toBeVisible();
  expect(errors).toEqual([]);
});

test('the server connection: its state and duration, where it leads, reconnects and the last problem',async({page},info)=>{
  const ago=(minutes:number)=>new Date(Date.now()-minutes*60_000).toISOString();
  const base={server:'studio.example.test',port:22,account:'hub-worker',socket:'/var/lib/local-inference-hub/hub.sock',startedAt:ago(3*24*60),updatedAt:ago(0)};
  const problem={reason:'the connection to the server was lost',at:ago(127)};
  try{
    connection={...base,state:'connected',since:ago(125),reconnects:2,lastProblem:problem};
    await page.setViewportSize({width:1440,height:1000});
    await page.goto(origin+'/dashboard/');
    await page.getByLabel('Dashboard password').fill(password);
    await page.getByRole('button',{name:'Sign in'}).click();
    const panel=page.getByRole('region',{name:'Server connection'});
    await expect(panel).toContainText('Connected for2h 5m');
    for(const text of ['Services on studio.example.test can use this hub','as hub-worker','/var/lib/local-inference-hub/hub.sock','2 times','Last problem','the connection to the server was lost'])await expect(panel).toContainText(text);
    await page.getByRole('link',{name:'Server connection'}).click();
    await panel.screenshot({path:info.outputPath('connected.png')});
    connection={...base,state:'disconnected',since:ago(1),reconnects:2,lastProblem:{...problem,at:ago(1)}};
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await expect(panel).toContainText('Not connected');
    await expect(panel).toContainText('cannot use this hub now');
    await panel.screenshot({path:info.outputPath('disconnected.png')});
    connection={...base,state:'stopped',since:ago(1),reconnects:0,lastProblem:null};
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await expect(panel).toContainText('Not running');
    await expect(panel).toContainText('local-inference-hub connect');
    await page.setViewportSize({width:390,height:844});
    await expect(page.locator('.sidebar')).not.toBeInViewport();
    await panel.screenshot({path:info.outputPath('mobile.png')});
    const widths=await page.evaluate<{client:number;scroll:number}>('({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth})');
    expect(widths.scroll).toBeLessThanOrEqual(widths.client+1);
  }finally{connection=null;}
});

test('plan usage: how full each subscription is, when a limit resets, and where jobs stop',async({page},info)=>{
  const at=(minutes:number)=>new Date(Date.now()+minutes*60_000).toISOString();
  try{
    routes={codex:{plan:{limits:[{name:'Week',usedPercent:39,resetsAt:at(3*24*60),stopsJobs:true}],stopsAt:100,paidBeyond:false,checkedAt:at(-2)}},
      claude:{status:'plan_limit',available:false,models:['sonnet','opus'],plan:{limits:[{name:'Session',usedPercent:24,resetsAt:at(100),stopsJobs:true},{name:'Week',usedPercent:96,resetsAt:at(2*24*60),stopsJobs:true},{name:'Week (Large)',usedPercent:3,resetsAt:null,stopsJobs:false}],stopsAt:95,paidBeyond:true,checkedAt:at(-2)}}};
    await page.setViewportSize({width:1440,height:1000});
    await page.goto(origin+'/dashboard/');
    await page.getByLabel('Dashboard password').fill(password);
    await page.getByRole('button',{name:'Sign in'}).click();
    const block=(name:string)=>page.locator('.provider-block').filter({hasText:name}),codex=block('Codex'),claude=block('Claude Code');
    await expect(codex).toContainText('Week39% used');
    await expect(codex).not.toContainText('Resets');
    await expect(claude).toContainText('Plan limit reached');
    await expect(claude).toContainText('Session24% used');
    await expect(claude).toContainText('Week96% used');
    await expect(claude.getByText('Resets',{exact:false})).toHaveCount(1);
    await expect(claude.getByRole('progressbar',{name:'Plan used: Week'})).toHaveAttribute('aria-valuenow','96');
    await expect(claude).not.toContainText('Week (Large)');
    await claude.getByRole('button',{name:'details',exact:false}).click();
    for(const text of ['jobs may ask for sonnet, opus','Week (Large)3% used','for one model only',/as Claude Code reports it, 2m \d+s ago\. Jobs stop at 95%, before this plan goes on with paid usage\./])await expect(claude).toContainText(text);
    await page.locator('#providers').screenshot({path:info.outputPath('plan.png')});
    await page.setViewportSize({width:390,height:844});
    await expect(page.locator('.sidebar')).not.toBeInViewport();
    await page.locator('#providers').screenshot({path:info.outputPath('mobile.png')});
    const widths=await page.evaluate<{client:number;scroll:number}>('({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth})');
    expect(widths.scroll).toBeLessThanOrEqual(widths.client+1);
    // An older worker says nothing about the plan.
    routes={codex:{plan:undefined}};
    await page.setViewportSize({width:1440,height:1000});
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await expect(codex).toContainText('Plan usage unknown');
  }finally{routes={};}
});

test('stale or incompatible upstream data preserves previous snapshot and disables edits until recovery',async({page},info)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  try{
    await page.goto(origin+'/dashboard/');
    await page.getByLabel('Dashboard password').fill(password);
    await page.getByRole('button',{name:'Sign in'}).click();
    const edit=page.getByRole('button',{name:'Edit OpenAI API budget'});
    await expect(edit).toBeEnabled();
    upstreamMode='offline';
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await expect(page.getByText('Showing last successful snapshot.',{exact:false})).toBeVisible();
    await expect(page.getByText('Updates paused',{exact:true})).toBeVisible();
    await expect(edit).toBeDisabled();
    await page.screenshot({path:info.outputPath('offline.png'),fullPage:true});
    upstreamMode='incompatible';
    await page.getByRole('button',{name:'Retry',exact:true}).click();
    await expect(page.getByText('Hub returned an incompatible response',{exact:false})).toBeVisible();
    await expect(edit).toBeDisabled();
    upstreamMode='healthy';
    await page.getByRole('button',{name:'Retry',exact:true}).click();
    await expect(edit).toBeEnabled();
    await expect(page.getByText('Updates paused',{exact:true})).toHaveCount(0);
    expect(errors).toEqual([]);
  }finally{upstreamMode='healthy';}
});

test('without a password the dashboard opens directly, changes a budget and offers no sign-out',async({page},info)=>{
  await page.setViewportSize({width:1440,height:1000});
  await page.goto(openOrigin+'/dashboard/');
  await expect(page.getByRole('heading',{name:'Providers & budgets'})).toBeVisible();
  await expect(page.getByLabel('Dashboard password')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Sign out'})).toHaveCount(0);
  await page.getByRole('button',{name:'Edit Anthropic API budget'}).click();
  await page.getByLabel('Monthly USD limit').fill('15');
  await page.getByRole('button',{name:'Save limits'}).click();
  await expect(page.getByText('Anthropic API budget updated')).toBeVisible();
  await page.screenshot({path:info.outputPath('no-password.png')});
});
