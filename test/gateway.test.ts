import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configSchema } from '../src/config.ts';
import { invocation, parseClaude, parseCodex, runCli } from '../src/cli.ts';
import { makeServer } from '../src/server.ts';
import { setTimeout as sleep } from 'node:timers/promises';
import { resolve } from 'node:path';

const token='a'.repeat(40);
const headers={authorization:'Bearer '+token};
const budget={billing:'subscription',dailyRequests:100,monthlyRequests:1000};
const fakeConfig=()=>configSchema.parse({budgets:{codex:budget,claude:budget,local:{...budget,billing:'local'}},workspaces:{game:process.cwd()},cli:{codex:{enabled:true,executable:process.execPath,models:['example'],dailyJobLimit:3},claude:{enabled:true,executable:process.execPath}},models:{local:{budgetProvider:'local',enabled:true,baseUrl:'http://127.0.0.1:8080/v1',upstreamModel:'actual-model',maxOutputTokens:50,dailyRequestLimit:2}}});
test('LAN listener requires explicit allowlist and secure transport',()=>{
  assert.throws(()=>configSchema.parse({host:'0.0.0.0'}));
  assert.doesNotThrow(()=>configSchema.parse({host:'0.0.0.0',allowedIps:['192.168.20.2'],allowInsecureLanHttp:true}));
  assert.throws(()=>configSchema.parse({cli:{claude:{executable:process.execPath,allowWorkspaceWrite:true}}}));
});
test('CLI invocation never places prompt in arguments; model is selected separately',()=>{
  const config=fakeConfig();
  const cmd=invocation({provider:'codex',task:'& whoami',project:'game',mode:'read-only',model:'example'},config.cli.codex!);
  assert(!cmd.args.includes('& whoami'));assert(cmd.args.includes('read-only'));assert(cmd.args.includes('example'));
  const claude=invocation({provider:'claude',task:'test',project:'game',mode:'read-only'},config.cli.claude!);
  assert(claude.args.includes('--restricted'));assert(claude.args.includes('--tools'));
  assert(claude.args.includes('--safe-mode'));assert(!claude.args.includes('--bare'));
  assert.equal(claude.args[claude.args.indexOf('--tools')+1],'');
  assert.equal(claude.args[claude.args.indexOf('--settings')+1],'{"disableAllHooks":true}');
  assert(claude.args.includes('--strict-mcp-config'));
  assert.equal(claude.args[claude.args.indexOf('--mcp-config')+1],'{"mcpServers":{}}');
  assert(!claude.args.includes('--max-budget-usd'));
});
test('metered Claude uses bare API authentication and a reservation cap, not subscription mode',()=>{
  const config={...fakeConfig().cli.claude!,authEnv:['ANTHROPIC_API_KEY'],reservationUsd:0.25};
  const claude=invocation({provider:'claude',task:'test',project:'game',mode:'read-only'},config);
  assert(claude.args.includes('--bare'));assert(!claude.args.includes('--safe-mode'));
  assert.equal(claude.args[claude.args.indexOf('--max-budget-usd')+1],'0.25');
  assert(claude.args.includes('--restricted'));assert(claude.args.includes('--strict-mcp-config'));
});
test('strict completion parsing',()=>{
  assert.deepEqual(parseCodex('{"type":"item.completed","item":{"type":"agent_message","text":"hello"}}\n{"type":"turn.completed","usage":{"input_tokens":3,"output_tokens":4}}'),{text:'hello',usage:{inputTokens:3,outputTokens:4}});
  assert.throws(()=>parseCodex('{"type":"turn.failed"}'));
  assert.equal(parseClaude('{"type":"result","subtype":"success","result":"world"}').text,'world');
  assert.throws(()=>parseClaude('{"is_error":true,"result":"no"}'));
});
test('real subprocess adapter: stdin prompt, parse JSONL and no gateway secret in child',async()=>{
  process.env.GATEWAY_TOKEN=token;
  const config={...fakeConfig().cli.codex!,prefixArgs:[resolve('test/mock-cli.mjs')]};
  const result=await runCli({provider:'codex',task:'hello & literal',project:'game',mode:'read-only'},config,process.cwd(),new AbortController().signal);
  assert.equal(result.text,'hello & literal');
  delete process.env.GATEWAY_TOKEN;
});
test('authentication, model listing, validation and inference routing',async()=>{
  let calls=0;
  const app=await makeServer(fakeConfig(),{token,databasePath:':memory:',logger:false,fetcher:async(url,init)=>{
    calls++;assert.equal(url,'http://127.0.0.1:8080/v1/chat/completions');
    const req=JSON.parse(String(init?.body));assert.equal(req.model,'actual-model');assert.equal(req.max_tokens,50);
    return Response.json({choices:[{message:{role:'assistant',content:'hi'}}],usage:{prompt_tokens:2,completion_tokens:3}});
  }});
  try {
    assert.equal((await app.inject('/health')).statusCode,401);
    assert.equal((await app.inject({url:'/health',headers})).statusCode,200);
    assert.equal((await app.inject({url:'/v1/models',headers})).json().data[0].id,'local');
    const payload={model:'local',messages:[{role:'user',content:'hi'}]};
    assert.equal((await app.inject({method:'POST',url:'/v1/chat/completions',headers,payload:{...payload,max_tokens:51}})).statusCode,400);
    assert.equal((await app.inject({method:'POST',url:'/v1/chat/completions',headers,payload:{...payload,base_url:'http://arbitrary'}})).statusCode,400);
    for(let i=0;i<2;i++)assert.equal((await app.inject({method:'POST',url:'/v1/chat/completions',headers,payload})).statusCode,200);
    assert.equal((await app.inject({method:'POST',url:'/v1/chat/completions',headers,payload})).statusCode,429);
    assert.equal(calls,2);assert.equal((await app.inject({url:'/v1/usage',headers})).json().providers.find((x:{id:string})=>x.id==='local').daily.outputTokens,6);
  } finally {await app.close();}
});
test('jobs serialize per provider and workspace, cancel, reject unsafe modes and expose results',async()=>{
  let running=0,peak=0;
  const app=await makeServer(fakeConfig(),{token,databasePath:':memory:',logger:false,runner:async(req,_,__,signal)=>{
    running++;peak=Math.max(peak,running);
    try{await sleep(50,undefined,{signal});return {text:req.task};}finally{running--;}
  }});
  const submit=(payload:object)=>app.inject({method:'POST',url:'/v1/jobs',headers,payload});
  const base={provider:'codex',project:'game',task:'review'};
  try{
    assert.equal((await submit({...base,project:'../../'})).statusCode,400);
    assert.equal((await submit({...base,model:'other'})).statusCode,400);
    assert.equal((await submit({...base,mode:'workspace-write'})).statusCode,403);
    const first=(await submit(base)).json();
    const second=(await submit({...base,provider:'claude'})).json();
    const cancelled=(await submit(base)).json();
    assert.equal((await app.inject({method:'DELETE',url:'/v1/jobs/'+cancelled.id,headers})).json().status,'cancelled');
    let final;
    for(let i=0;i<50;i++){final=(await app.inject({url:'/v1/jobs/'+second.id,headers})).json();if(final.status==='succeeded')break;await sleep(20);}
    assert.equal(final.status,'succeeded');assert.equal(peak,1);
    assert.equal((await app.inject({url:'/v1/jobs/'+first.id,headers})).json().result.text,'review');
  }finally{await app.close();}
});
test('streaming inference forwards SSE',async()=>{
  const app=await makeServer(fakeConfig(),{token,databasePath:':memory:',logger:false,fetcher:async()=>new Response('data: {"choices":[]}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}})});
  try{const response=await app.inject({method:'POST',url:'/v1/chat/completions',headers,payload:{model:'local',stream:true,messages:[{role:'user',content:'hi'}]}});
    assert.equal(response.statusCode,200);assert(response.body.includes('[DONE]'));
  }finally{await app.close();}
});

// Exercise the real child process boundary on both CI operating systems.
test('Claude subprocess keeps its worker identity and workspace, filters secrets and chooses auth mode',async()=>{
  const {mkdtempSync,rmSync,realpathSync}=await import('node:fs');
  const {tmpdir,homedir,userInfo}=await import('node:os');
  const {join}=await import('node:path');
  const dir=mkdtempSync(join(tmpdir(),'hub worker identity '));
  const env={GATEWAY_TOKEN:'fixture-worker',GATEWAY_ADMIN_TOKEN:'fixture-admin',GATEWAY_DASHBOARD_TOKEN:'fixture-dashboard',OPENAI_API_KEY:'fixture-other-provider',ANTHROPIC_API_KEY:'fixture-metered'};
  const before=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
  Object.assign(process.env,env);
  try{
    const config={...fakeConfig().cli.claude!,prefixArgs:[resolve('test/worker-cli-fixture.mjs'),'inspect']};
    const req={provider:'claude' as const,project:'game',mode:'read-only' as const,task:'a literal prompt & 日本語',model:'example'};
    for(const metered of [false,true]){
      const result=await runCli(req,{...config,authEnv:metered?['ANTHROPIC_API_KEY']:[],...(metered?{reservationUsd:0.25}:{})},dir,new AbortController().signal);
      const actual=JSON.parse(result.text);
      assert.equal(actual.prompt,req.task);assert.equal(realpathSync(actual.cwd),realpathSync(dir));
      assert.equal(actual.user,userInfo().username);assert.equal(actual.home,homedir());
      assert.equal(actual.model,'example');assert.equal(actual.tools,'');
      assert.equal(actual.safeMode,!metered);assert.equal(actual.bare,metered);assert.equal(actual.apiKeyPresent,metered);
      assert.equal(actual.gatewayKeyPresent,false);assert.equal(actual.unrelatedKeyPresent,false);
      assert.equal(result.usage?.costUsd,0.02);
    }
  }finally{
    for(const [key,value] of Object.entries(before))if(value===undefined)delete process.env[key];else process.env[key]=value;
    rmSync(dir,{recursive:true,force:true});
  }
});
test('real CLI failures never return a success and preserve available usage without leaking diagnostics',async()=>{
  const config=fakeConfig().cli.claude!;
  const req={provider:'claude' as const,project:'game',mode:'read-only' as const,task:'test'};
  for(const mode of ['bad-json','provider-error','nonzero']){
    await assert.rejects(runCli(req,{...config,prefixArgs:[resolve('test/worker-cli-fixture.mjs'),mode]},process.cwd(),new AbortController().signal),error=>{
      assert(error instanceof Error);assert(!error.message.includes('sensitive fixture error'));
      if(mode!=='bad-json')assert.equal((error as import('../src/cli.ts').CliFailure).usage?.costUsd,0.02);
      return true;
    });
  }
});
test('real cancellation terminates child and descendant work before releasing the workspace', {timeout:20_000},async()=>{
  const {mkdtempSync,rmSync,existsSync,readFileSync,statSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');const {join}=await import('node:path');
  const dir=mkdtempSync(join(tmpdir(),'hub cancellation '));
  const controller=new AbortController();const marker=join(dir,'child.json'),heartbeat=join(dir,'heartbeat');
  const run=runCli({provider:'codex',task:'never completes',project:'game',mode:'read-only'},{...fakeConfig().cli.codex!,prefixArgs:[resolve('test/worker-cli-fixture.mjs'),'tree']},dir,controller.signal);
  // Observe rejection immediately to avoid unhandled failures during polling.
  const outcome=run.then(()=>null,error=>error);
  let confirmed=false;
  try{
    for(let i=0;i<100&&(!existsSync(marker)||!existsSync(heartbeat));i++)await sleep(50);
    assert(existsSync(marker)&&existsSync(heartbeat),'fixture process tree did not start');
    const first=statSync(heartbeat).size;await sleep(200);assert(statSync(heartbeat).size>first);
    controller.abort();const error=await outcome;
    assert(error instanceof Error);assert.equal(error.message,'Cancelled or timed out');
    const settled=statSync(heartbeat).size;await sleep(350);assert.equal(statSync(heartbeat).size,settled,'descendant continued work after cancellation');confirmed=true;
  }finally{
    controller.abort();await outcome;
    if(!confirmed&&existsSync(marker)){
      const pids=JSON.parse(readFileSync(marker,'utf8'));
      for(const pid of [pids.child,pids.root])try{process.kill(pid,'SIGKILL');}catch{/* exited */}
    }
    rmSync(dir,{recursive:true,force:true});
  }
});
