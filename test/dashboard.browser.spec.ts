import { test, expect } from '@playwright/test';
import type { FastifyInstance } from 'fastify';
import { configSchema } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { makeDashboard } from '../src/dashboard-main.ts';

const origin='http://127.0.0.1:8789';
const token='worker-'.padEnd(64,'x'),dashboardToken='dashboard-'.padEnd(64,'z'),password='password-'.padEnd(64,'p');
let hub:FastifyInstance,dashboard:FastifyInstance;
let finishJob!:()=>void;
let upstreamMode:'healthy'|'offline'|'incompatible'='healthy';
test.beforeAll(async()=>{
  const wait=new Promise<void>(r=>{finishJob=r;});
  hub=await makeServer(configSchema.parse({budgets:{
    codex:{billing:'subscription',dailyRequests:20,monthlyRequests:300},
    claude:{billing:'subscription',dailyRequests:30,monthlyRequests:500},
    local:{billing:'local',dailyRequests:1000,monthlyRequests:20000},
    'openai-api':{billing:'metered',dailyRequests:50,monthlyRequests:500,dailyUsd:2,monthlyUsd:30},
    'anthropic-api':{billing:'metered',dailyRequests:30,monthlyRequests:300,dailyUsd:2,monthlyUsd:20}
  },cli:{codex:{enabled:true,executable:process.execPath},claude:{enabled:true,executable:process.execPath}},workspaces:{studio:process.cwd()}}),
  {token,dashboardToken,databasePath:':memory:',logger:false,runner:async()=>{await wait;return {text:'test answer',usage:{inputTokens:14400,outputTokens:3200}};}});
  for(const provider of ['codex','claude'])await hub.inject({method:'POST',url:'/v1/jobs',headers:{authorization:'Bearer '+token},payload:{provider,project:'studio',task:'test fixture'}});
  dashboard=makeDashboard({hubUrl:'https://worker.example.test:8787',origin,password,token:dashboardToken,sessionMinutes:480},{logger:false,fetcher:async(input,init)=>{
    if(upstreamMode==='offline')throw new Error('test network disconnect');
    if(upstreamMode==='incompatible')return Response.json({status:'ok'});
    const url=new URL(String(input)),r=await hub.inject({url:url.pathname,method:init?.method==='PUT'?'PUT':'GET',headers:Object.fromEntries(new Headers(init?.headers)),...(init?.body?{payload:String(init.body)}:{})});
    return new Response(r.body,{status:r.statusCode,headers:{'content-type':'application/json'}});
  }});
  await dashboard.listen({host:'127.0.0.1',port:8789});
});
test.afterAll(async()=>{finishJob?.();await dashboard?.close();await hub?.close();});

test('operator can sign in, see active jobs, change budget, use mobile layout and sign out',async({page},info)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.setViewportSize({width:1440,height:1000});
  await page.goto(origin+'/dashboard/');
  await page.getByLabel('Dashboard password').fill(password);
  await page.getByRole('button',{name:'Sign in'}).click();
  await expect(page.getByRole('heading',{name:'Providers & budgets'})).toBeVisible();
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
    await expect(edit).toBeDisabled();
    await page.screenshot({path:info.outputPath('offline.png'),fullPage:true});
    upstreamMode='incompatible';
    await page.getByRole('button',{name:'Retry',exact:true}).click();
    await expect(page.getByText('Hub returned an incompatible response',{exact:false})).toBeVisible();
    await expect(edit).toBeDisabled();
    upstreamMode='healthy';
    await page.getByRole('button',{name:'Retry',exact:true}).click();
    await expect(edit).toBeEnabled();
    await expect(page.getByText('Live monitoring',{exact:true})).toBeVisible();
    expect(errors).toEqual([]);
  }finally{upstreamMode='healthy';}
});
