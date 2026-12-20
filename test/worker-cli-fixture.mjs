// Cross-platform subprocess fixture. Never invokes an actual provider.
import { appendFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const mode=process.argv[2];
if(mode==='descendant'){
  const file=join(process.cwd(),'heartbeat');
  appendFileSync(file,'x');
  setInterval(()=>appendFileSync(file,'x'),50);
}else if(mode==='tree'){
  const child=spawn(process.execPath,[fileURLToPath(import.meta.url),'descendant'],{stdio:'ignore',windowsHide:true});
  child.once('spawn',()=>writeFileSync(join(process.cwd(),'child.json'),JSON.stringify({root:process.pid,child:child.pid})));
  setInterval(()=>{},1000);
}else{
  const chunks=[];
  for await(const chunk of process.stdin)chunks.push(chunk);
  const args=process.argv.slice(3);
  if(mode==='bad-json'){console.log('not json');}
  else if(mode==='provider-error'){
    console.log(JSON.stringify({type:'result',subtype:'error_during_execution',is_error:true,result:'sensitive fixture error',usage:{input_tokens:3,output_tokens:2},total_cost_usd:0.02}));
    process.exitCode=1;
  }else if(mode==='nonzero'){
    console.log(JSON.stringify({type:'result',subtype:'success',result:'not a success',usage:{input_tokens:3,output_tokens:2},total_cost_usd:0.02}));
    process.exitCode=1;
  }else{
    console.log(JSON.stringify({type:'result',subtype:'success',result:JSON.stringify({
      prompt:Buffer.concat(chunks).toString('utf8'),cwd:process.cwd(),user:userInfo().username,home:homedir(),
      model:args.includes('--model')?args[args.indexOf('--model')+1]:null,
      bare:args.includes('--bare'),safeMode:args.includes('--safe-mode'),apiKeyPresent:!!process.env.ANTHROPIC_API_KEY,
      gatewayKeyPresent:Object.keys(process.env).some(k=>/^GATEWAY_(TOKEN|ADMIN_TOKEN|DASHBOARD_TOKEN)$/i.test(k)),
      unrelatedKeyPresent:!!process.env.OPENAI_API_KEY,tools:args[args.indexOf('--tools')+1]
    }),usage:{input_tokens:3,output_tokens:2},total_cost_usd:0.02}));
  }
}
