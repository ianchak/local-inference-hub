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
