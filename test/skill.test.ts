import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { configSchema, type Config } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { Usage } from '../src/usage.ts';

// The agent skill (skills/local-inference-hub, installed with `npx skills add ianchak/local-inference-hub`).
const root=resolve('.'),skill=join(root,'skills/local-inference-hub'),fixture=resolve('test/official-cli-fixture.mjs');
const secrets={GATEWAY_TOKEN:'w0rk'.repeat(16),GATEWAY_ADMIN_TOKEN:'adm1'.repeat(16),GATEWAY_DASHBOARD_TOKEN:'da5h'.repeat(16)},password='pa55'.repeat(16);

// ---- The diagnosis script ----
type Machine={directory:string;config:Record<string,any>;save:()=>void;stop:()=>Promise<void>;diagnose:(...args:string[])=>Promise<{code:number;out:string}>};
const run=(...args:string[])=>new Promise<{code:number;out:string}>(done=>execFile(process.execPath,[join(skill,'scripts/diagnose.mjs'),...args],{timeout:60_000},(error,stdout,stderr)=>{
  const out=stdout+stderr;
  for(const secret of [...Object.values(secrets),password])assert(!out.includes(secret),'a secret is shown');
  done({code:typeof error?.code==='number'?error.code:error?-1:0,out});
}));
/** A state directory with a real gateway behind it, and stand-ins for the CLIs. */
async function machine(prepare:(m:{directory:string;config:Record<string,any>})=>void=()=>{},started=true):Promise<Machine>{
  const directory=mkdtempSync(join(tmpdir(),'hub-skill-')),cli=(id:string)=>({enabled:true,executable:process.execPath,prefixArgs:[fixture,'ok'],budgetProvider:id,...(id==='codex'?{answerOnly:true}:{})});
  mkdirSync(join(directory,'sandbox'));
  const budget={billing:'subscription',dailyRequests:20,monthlyRequests:300};
  const config:Record<string,any>={host:'127.0.0.1',port:9,workspaces:{sandbox:join(directory,'sandbox')},cli:{codex:cli('codex'),claude:cli('claude')},budgets:{codex:{...budget},claude:{...budget}}};
  const save=()=>writeFileSync(join(directory,'gateway.config.json'),JSON.stringify(config,null,2));
  writeFileSync(join(directory,'.env'),Object.entries(secrets).map(([k,v])=>k+'='+v).join('\n')+'\n',{mode:0o600});
  prepare({directory,config});
  const app=started?await makeServer(configSchema.parse(config),{token:secrets.GATEWAY_TOKEN,adminToken:secrets.GATEWAY_ADMIN_TOKEN,dashboardToken:secrets.GATEWAY_DASHBOARD_TOKEN,databasePath:join(directory,'gateway.sqlite'),logger:false}):undefined;
  if(app){await app.listen({host:'127.0.0.1',port:0});config.port=(app.server.address() as AddressInfo).port;}
  save();
  return {directory,config,save,diagnose:(...args)=>run(directory,'--package',root,...args),stop:async()=>{await app?.close();rmSync(directory,{recursive:true,force:true});}};
}
const has=(out:string,...parts:(string|RegExp)[])=>{for(const part of parts)assert(typeof part==='string'?out.includes(part):part.test(out),'missing: '+part+'\n'+out);};

test('diagnosis: a hub that works has no problem, and shows its routes, plans and limits',async()=>{
  const m=await machine();
  try{
    // The first look at a plan happens in the background.
    await m.diagnose();
    const {code,out}=await m.diagnose();
    assert.equal(code,0,out);
    has(out,'0 problems',/codex: signed in/,/claude: signed in/,/codex \(cli\): available, 20 more today/,'Session 24%','No job was sent and nothing was changed');
  }finally{await m.stop();}
});
test('diagnosis: a paused provider after a crash, a limit in the file that does not count, and a program that has moved',async()=>{
  const m=await machine(({directory,config})=>{
    // A gateway that was killed while a Claude job ran, and a limit that somebody had changed in the dashboard.
    const usage=new Usage(configSchema.parse(config),join(directory,'gateway.sqlite')),id=usage.reserve({provider:'claude',route:'cli:claude',routeDailyLimit:20,reservationUsd:0});
    usage.updatePolicy('claude',{paused:false,dailyRequests:20,monthlyRequests:300});
    usage.insertJob(id,{id,provider:'claude',project:'sandbox',mode:'read-only',status:'running',createdAt:new Date().toISOString()},null,null);
    usage.markRunning(id);usage.close();
  });
  try{
    m.config.budgets.claude.dailyRequests=100;m.config.cli.codex.executable=join(m.directory,'codex-old','codex');m.save();
    const {code,out}=await m.diagnose();
    assert.equal(code,1);
    has(out,/claude \(cli\): paused/,/interrupted/,/resume/i,/claude: the file says dailyRequests 100, the hub uses 20/,/codex: there is no file at .*codex-old/,'2 problems');
  }finally{await m.stop();}
});
test('diagnosis: the lower of two daily limits is named, and the program in the state directory is the one looked at',async()=>{
  const m=await machine(({directory,config})=>{
    config.budgets.codex.dailyRequests=100;config.budgets.codex.monthlyRequests=3000;
    // An installation of its own, and an old one: the plan limits came with 0.4.6.
    const installed=join(directory,'node_modules/local-inference-hub');
    mkdirSync(installed,{recursive:true});writeFileSync(join(installed,'package.json'),JSON.stringify({name:'local-inference-hub',version:'0.4.4'}));
  });
  try{
    const {code,out}=await run(m.directory);
    assert.equal(code,1);
    has(out,/0\.4\.4 is too old/,/codex: 20 jobs a day count, not 100: cli\.codex\.dailyJobLimit is lower than the budget/);
    assert(!/claude: 20 jobs a day count/.test(out));
  }finally{await m.stop();}
});
test('diagnosis: not running, another token, and a configuration the hub refuses',async()=>{
  const off=await machine(undefined,false);
  try{has((await off.diagnose()).out,/nothing answers at 127\.0\.0\.1:9/i,/local-inference-hub start/);}finally{await off.stop();}
  const m=await machine();
  try{
    writeFileSync(join(m.directory,'.env'),'GATEWAY_TOKEN='+'x'.repeat(64)+'\n',{mode:0o600});
    has((await m.diagnose()).out,/does not accept GATEWAY_TOKEN/);
    m.config.cli.codex.executable=join(m.directory,'codex.cmd');m.config.dailyJobs=5;m.save();
    has((await m.diagnose()).out,'shell wrappers are not allowed',/dailyJobs/);
    writeFileSync(join(m.directory,'gateway.config.json'),'{ "host": ');
    has((await m.diagnose()).out,/gateway\.config\.json is not valid JSON/);
    // What Windows PowerShell 5 writes: UTF-8 with a byte order mark, or UTF-16.
    writeFileSync(join(m.directory,'gateway.config.json'),'\uFEFF{}');
    has((await m.diagnose()).out,/gateway\.config\.json starts with a byte order mark/);
    writeFileSync(join(m.directory,'.env'),'\uFEFFGATEWAY_TOKEN='+secrets.GATEWAY_TOKEN,'utf16le');
    has((await m.diagnose()).out,/\.env is UTF-16/);
  }finally{await m.stop();}
});
test('diagnosis: sign-ins, tools that can read files, the server connection and the dashboard',async()=>{
  const m=await machine(({directory,config})=>{
    config.cli.claude.prefixArgs=[fixture,'signed-out'];config.cli.codex.answerOnly=false;
    const connection={server:'server.example.test',port:22,account:'hub-worker',socket:'/var/lib/local-inference-hub/hub.sock'},now=new Date().toISOString();
    writeFileSync(join(directory,'connection.json'),JSON.stringify(connection));
    writeFileSync(join(directory,'connection.status.json'),JSON.stringify({...connection,state:'disconnected',since:now,startedAt:now,reconnects:3,lastProblem:{reason:'the server refused the key',at:now},updatedAt:now}));
  });
  try{
    writeFileSync(join(m.directory,'.env.dashboard'),'HUB_URL=http://127.0.0.1:1\nDASHBOARD_PORT=2\nDASHBOARD_HUB_TOKEN='+secrets.GATEWAY_TOKEN+'\nDASHBOARD_PASSWORD='+password+'\n',{mode:0o600});
    const {code,out}=await m.diagnose();
    assert.equal(code,1);
    has(out,/claude: signed out/,/claude auth login/,/answerOnly/,/server\.example\.test: disconnected/,'the server refused the key',/HUB_URL/,/DASHBOARD_HUB_TOKEN is not the hub's GATEWAY_DASHBOARD_TOKEN/,/dashboard does not answer/i);
    // One cause is one problem.
    has(out,/note +claude \(cli\): signed_out, see above/);
    // A password is optional, unless others can reach the dashboard.
    const lines='HUB_URL=http://127.0.0.1:1\nDASHBOARD_PORT=2\nDASHBOARD_HUB_TOKEN='+secrets.GATEWAY_DASHBOARD_TOKEN+'\n',says=async(extra:string)=>{writeFileSync(join(m.directory,'.env.dashboard'),lines+extra);return (await m.diagnose()).out;};
    const [none,short,open]=[await says(''),await says('DASHBOARD_PASSWORD=short\n'),await says('DASHBOARD_HOST=0.0.0.0\n')];
    assert(!none.includes('DASHBOARD_PASSWORD'));has(short,/DASHBOARD_PASSWORD is shorter/);has(open,/DASHBOARD_PASSWORD is missing/);
  }finally{await m.stop();}
});
test('diagnosis: credentials that other accounts can read, unless they cannot enter the directory',{skip:process.platform==='win32'},async()=>{
  const m=await machine();
  try{
    chmodSync(join(m.directory,'.env'),0o644);chmodSync(join(m.directory,'gateway.config.json'),0o644);
    assert.equal((await m.diagnose()).code,0);
    chmodSync(m.directory,0o755);
    const {code,out}=await m.diagnose();
    assert.equal(code,1);has(out,/other accounts can read .*\.env\n/,'chmod 600','1 problem.');
  }finally{await m.stop();}
});
test('diagnosis: without a state directory it says how to go on',async()=>{
  const empty=mkdtempSync(join(tmpdir(),'hub-skill-'));
  try{const {code,out}=await run(empty,'--package',root);assert.equal(code,1);has(out,/no gateway\.config\.json/,/local-inference-hub init/);}
  finally{rmSync(empty,{recursive:true,force:true});}
});

// ---- The example client ----
const job=(env:Record<string,string>,...args:string[])=>new Promise<{code:number;out:string;err:string}>(done=>execFile(process.execPath,[join(skill,'scripts/job.mjs'),...args],{env:{...process.env,...env},timeout:60_000},(error,out,err)=>{
  for(const secret of Object.values(secrets))assert(!(out+err).includes(secret),'a secret is shown');
  done({code:typeof error?.code==='number'?error.code:error?-1:0,out,err});
}));
test('client: sends a job, waits and prints only the answer; auto takes the plan that is used least',async()=>{
  const m=await machine(({config})=>{config.cli.codex.prefixArgs=[fixture,'limited'];config.cli.claude.models=['sonnet'];});
  try{
    assert.deepEqual(await job({},'--state',m.directory,'claude','hello there'),{code:0,out:'hello there\n',err:''});
    // A model by name, where the route allows it.
    assert.equal((await job({},'--state',m.directory,'claude:sonnet','with a model')).out,'with a model\n');
    has((await job({},'--state',m.directory,'claude:other','hello')).err,/Model is not allowlisted/);
    await job({},'--state',m.directory,'claude','so that both plans are known');
    // Codex is at its limit.
    assert.equal((await job({},'--state',m.directory,'auto','who answers?')).code,0);
    const refused=await job({},'--state',m.directory,'codex','hello');
    assert.equal(refused.code,1);has(refused.err,/codex: plan_limit/);assert.equal(refused.out,'');
    // The same from another place: only an address and the token.
    assert.equal((await job({HUB_URL:'http://127.0.0.1:'+m.config.port,GATEWAY_TOKEN:secrets.GATEWAY_TOKEN},'claude','by address')).out,'by address\n');
    const wrong=await job({HUB_URL:'http://127.0.0.1:'+m.config.port,GATEWAY_TOKEN:'x'.repeat(64)},'claude','hello');
    assert.equal(wrong.code,1);has(wrong.err,/Unauthorized/);
  }finally{await m.stop();}
});
test('client: through a socket, and what it says without a hub or with a wrong call',async()=>{
  const m=await machine(undefined,false),path=process.platform==='win32'?'\\\\.\\pipe\\hub-skill-'+process.pid:join(m.directory,'hub.sock');
  const app=await makeServer(configSchema.parse(m.config),{token:secrets.GATEWAY_TOKEN,databasePath:join(m.directory,'socket.sqlite'),logger:false});
  try{
    await app.listen({path});
    assert.equal((await job({HUB_SOCKET:path,GATEWAY_TOKEN:secrets.GATEWAY_TOKEN},'auto','through the socket')).out,'through the socket\n');
    const away=await job({},'--state',m.directory,'codex','hello');
    assert.equal(away.code,1);has(away.err,/no hub answers/i);
    const usage=await job({},'codex');assert.equal(usage.code,2);has(usage.err,/Usage/);
  }finally{await app.close();await m.stop();}
});

test('client: a lost answer or a busy hub does not end a running job, and it asks slowly enough',async()=>{
  const asked:number[]=[];
  const server=createServer((request,response)=>{
    const send=(status:number,body:unknown)=>response.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(body));
    if(request.url==='/v1/providers')return send(200,{providers:[{id:'codex',route:'cli',available:true,status:'configured',routeDailyRequestsRemaining:5,plan:null}]});
    if(request.method==='POST')return send(202,{id:'job-1',provider:'codex',status:'queued'});
    asked.push(Date.now());
    if(asked.length===2)return request.socket.destroy();
    if(asked.length===3)return send(429,{error:{message:'Gateway request limit reached',type:'gateway_error'}});
    return asked.length<8?send(200,{id:'job-1',provider:'codex',status:'running'}):send(200,{id:'job-1',provider:'codex',status:'succeeded',result:{text:'still here'}});
  });
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  try{
    assert.deepEqual(await job({HUB_URL:'http://127.0.0.1:'+(server.address() as AddressInfo).port,GATEWAY_TOKEN:secrets.GATEWAY_TOKEN},'codex','a long one'),{code:0,out:'still here\n',err:''});
    // At most 40 a minute once a job takes longer: the hub allows 120 for all clients together.
    assert(asked.at(-1)!-asked.at(-2)!>=1500,'asked again after '+(asked.at(-1)!-asked.at(-2)!)+' ms');
  }finally{server.close();}
});

// ---- The text ----
const text=(file:string)=>readFileSync(join(skill,file),'utf8').replaceAll('\r\n','\n');
const files=()=>['SKILL.md',...readdirSync(join(skill,'references')).map(f=>'references/'+f)];
const source=()=>['src','scripts','bin'].flatMap(d=>readdirSync(join(root,d)).map(f=>readFileSync(join(root,d,f),'utf8'))).join('\n');

test('the skill has the header that agents and `npx skills` need, and a size they can load',()=>{
  const [,header,body]=/^---\n(.*?)\n---\n(.*)$/s.exec(text('SKILL.md'))!,field=(name:string)=>new RegExp('^'+name+': (.+)$','m').exec(header!)?.[1]??'';
  assert.equal(field('name'),'local-inference-hub');
  assert(field('description').startsWith('Use when')&&field('description').length<=1024);
  // A value with ": " would need quotes in YAML.
  assert(!/: /.test(field('description')));
  assert(Buffer.byteLength(text('SKILL.md'))<20_000&&body!.split('\n').length<500);
});
test('its links lead to files, and every reference is reachable from SKILL.md',()=>{
  for(const file of files())for(const [,target] of text(file).matchAll(/\]\((?!https?:|#)([^)#]+)[^)]*\)/g))assert.doesNotThrow(()=>readFileSync(join(skill,dirname(file),target!)),file+' -> '+target);
  for(const file of files().slice(1))assert(text('SKILL.md').includes('('+file+')'),file);
  const anchors=(file:string)=>[...text(file).matchAll(/^#+ (.+)$/gm)].map(m=>m[1]!.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu,'').replaceAll(' ','-'));
  for(const file of files())for(const [,target,anchor] of text(file).matchAll(/\]\((?!https?:)([^)#]*)#([^)]+)\)/g))
    assert(anchors(target?join(dirname(file),target).replaceAll('\\','/'):file).includes(anchor!),file+' -> '+target+'#'+anchor);
});
test('it knows every configuration key, route status, error type and command',()=>{
  const keys=new Set<string>(),walk=(node:any)=>{
    if(!node||typeof node!=='object')return;
    for(const [key,value] of Object.entries(node.properties??{})){keys.add(key);walk(value);}
    for(const next of [node.additionalProperties,node.items,...(node.anyOf??[]),...(node.allOf??[])])walk(next);
  };
  walk(z.toJSONSchema(configSchema,{io:'input',unrepresentable:'any'}));
  assert(keys.size>40);
  const configuration=text('references/configuration.md'),all=files().map(text).join('\n'),code=source();
  assert.deepEqual([...keys].filter(k=>!['codex','claude'].includes(k)&&!configuration.includes('`'+k+'`')),[],'keys missing in configuration.md');
  const statuses=[...new Set([...code.matchAll(/'(ledger_unavailable|paused|budget_exhausted|missing_configuration|configured|signed_out|plan_limit)'/g)].map(m=>m[1]!))];
  assert.equal(statuses.length,7);
  const types=[...new Set([...code.matchAll(/HttpError\([^\n]*?'([a-z]+(?:_[a-z]+)+)'\)/g)].map(m=>m[1]!))];
  assert(types.length>=4);
  for(const word of [...statuses,...types])assert(all.includes('`'+word+'`'),word+' is not explained');
  for(const [,command] of all.matchAll(/local-inference-hub(?:\.cmd)? ([a-z]+)\b/g))assert(['init','start','dashboard','backup','connect'].includes(command!),'no such command: '+command);
});
test('the messages it explains are the hub\'s own',()=>{
  const code=source().replaceAll("\\'","'"),quoted=[...text('references/troubleshooting.md').matchAll(/^\| `([^`]+)`/gm)].map(m=>m[1]!);
  assert(quoted.length>25);
  assert.deepEqual(quoted.filter(message=>!code.includes(message)),[]);
});
