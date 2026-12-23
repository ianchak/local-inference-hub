import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { loadConfig, type Config } from './config.ts';
import { connectionFiles as file, connectionSchema, ConnectionReport, type Connection } from './connection-status.ts';

// The worker connects out to a server that cannot reach it. An SSH account there may place one Unix socket,
// which leads back to this hub's loopback listener, so nothing here listens on the network (docs/connect.md).
type Tool='ssh'|'ssh-keygen';
export type Tools=(name:Tool)=>{executable:string;prefixArgs:string[]};
export type Context={directory:string;config:Config;tools:Tools;say:(text:string)=>void};

// Windows brings its own OpenSSH. Another one that comes first in PATH may read Windows paths differently.
const installed:Tools=name=>{
  const own=join(process.env.SystemRoot??'C:\\Windows','System32','OpenSSH',name+'.exe');
  return {executable:process.platform==='win32'&&existsSync(own)?own:name,prefixArgs:[]};
};
// ssh splits the value of an option at spaces and expands % in paths.
const quoted=(path:string)=>'"'+path.replaceAll('\\','/').replaceAll('%','%%')+'"';
const common=(c:Connection,knownHosts:string)=>['-F','none','-T','-p',String(c.port),'-o','BatchMode=yes','-o','HostKeyAlgorithms=ssh-ed25519',
  '-o','GlobalKnownHostsFile=none','-o','UserKnownHostsFile='+quoted(knownHosts),'-o','ConnectTimeout=15'];
export function connectionArgs(c:Connection,config:Config,directory:string){
  return [...common(c,join(directory,file.knownHosts)),'-N','-o','StrictHostKeyChecking=yes','-o','IdentityFile='+quoted(join(directory,file.key)),'-o','IdentitiesOnly=yes',
    '-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3','-o','LogLevel=VERBOSE',
    '-R',c.socket+':'+(config.host==='::1'?'[::1]':config.host)+':'+config.port,c.account+'@'+c.server];
}
// What ssh says, in terms of what to do about it.
export function reasonOf(message:string){
  if(/identification has changed|host key verification failed|no .*host key is known/i.test(message))return 'the server does not have the host key you confirmed. Find out why before you run connect setup again';
  // ssh then ignores the key and is refused, so this comes before the refusal.
  if(/unprotected private key|bad permissions/i.test(message))return 'other accounts can read the connection key. Restrict the state directory to this account';
  if(/permission denied/i.test(message))return 'the server refused the key. Run scripts/connect-server.sh setup there with this key, and let --from cover this machine\'s address';
  if(/remote port forwarding failed/i.test(message))return 'the server did not allow the socket. Check that --socket matches the --dir given there';
  if(/could not resolve|timed out|connection refused|unreachable|no route/i.test(message))return 'the server cannot be reached';
  if(/not responding|connection reset|closed by|broken pipe/i.test(message))return 'the connection to the server was lost';
  return message||'the connection ended';
}

function call(ctx:Context,name:Tool,args:string[]){
  return new Promise<{code:number|null;stderr:string}>((done,fail)=>{
    const {executable,prefixArgs}=ctx.tools(name);
    const child=spawn(executable,[...prefixArgs,...args],{shell:false,windowsHide:true,stdio:['ignore','ignore','pipe'],timeout:30_000});
    let stderr='';child.stderr.setEncoding('utf8').on('data',(s:string)=>{if(stderr.length<8192)stderr+=s;});
    child.once('error',()=>fail(new Error(name+' was not found. Install the OpenSSH client.')));
    child.once('close',code=>done({code,stderr:stderr.trim()}));
  });
}
// Two connections would take the socket from each other. The system frees the lock when the process ends.
function exclusive(directory:string){
  const lock=new DatabaseSync(join(directory,file.lock));
  try{lock.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE');return lock;}
  catch{lock.close();throw new Error('The connection is already open in another process. Stop that one first.');}
}
const savedConnection=(directory:string)=>{
  const path=join(directory,file.settings);
  if(!existsSync(path))throw new Error('No server is set up yet. Start with: local-inference-hub connect key');
  return connectionSchema.parse(JSON.parse(readFileSync(path,'utf8')));
};

export async function connectKey(ctx:Context,serverScript:string){
  const key=join(ctx.directory,file.key);
  if(!existsSync(key)){
    // No passphrase: the connection comes back by itself. The key opens nothing but the socket.
    const made=await call(ctx,'ssh-keygen',['-q','-t','ed25519','-N','','-C','hub-worker','-f',key]);
    if(made.code!==0||!existsSync(key+'.pub'))throw new Error('ssh-keygen could not create the key: '+made.stderr);
  }
  ctx.say(`The key of this worker is ready. Once, on the server:

1. Copy this script there: ${serverScript}
2. Run it as root, with this worker's address or network, and the group of the service that will use the hub:

   sudo bash connect-server.sh setup --key '${readFileSync(key+'.pub','utf8').trim()}' --from <address> --group <group>

It answers with the command that finishes the setup here.`);
}

/** The host key the server shows, and its fingerprint. Nothing is authenticated or forwarded. */
async function hostKey(ctx:Context,c:Connection){
  const temporary=mkdtempSync(join(tmpdir(),'hub-connect-')),found=join(temporary,'known_hosts');
  try{
    const asked=await call(ctx,'ssh',[...common(c,found),'-o','StrictHostKeyChecking=accept-new','-o','HashKnownHosts=no','-o','PreferredAuthentications=none',c.account+'@'+c.server]);
    const line=existsSync(found)?readFileSync(found,'utf8').split(/\r?\n/).find(l=>/ ssh-ed25519 /.test(l)):undefined;
    if(!line)throw new Error('No host key from '+c.server+': '+reasonOf(asked.stderr));
    return {line,fingerprint:'SHA256:'+createHash('sha256').update(Buffer.from(line.split(' ')[2]!,'base64')).digest('base64').replace(/=+$/,'')};
  }finally{rmSync(temporary,{recursive:true,force:true});}
}

type Timing={firstDelay:number;maxDelay:number;steady:number;settled:number};
const timing:Timing={firstDelay:2000,maxDelay:60_000,steady:20_000,settled:1000};
/** Opens the connection and opens it again whenever it ends. `changed` hears each change once, not every attempt. */
export function keepOpen(ctx:Context,c:Connection,changed:(connected:boolean,reason?:string)=>void,times:Partial<Timing>={}){
  const {firstDelay,maxDelay,steady,settled}={...timing,...times};
  let child:ChildProcess|undefined,timer:NodeJS.Timeout|undefined,delay=firstDelay,stopping=false,last:string|undefined;
  const tell=(connected:boolean,reason?:string)=>{const now=connected?'connected':reason;if(now!==last){last=now;changed(connected,reason);}};
  const open=()=>{
    const {executable,prefixArgs}=ctx.tools('ssh'),began=Date.now();
    let message='',settle:NodeJS.Timeout|undefined;
    const ssh=child=spawn(executable,[...prefixArgs,...connectionArgs(c,ctx.config,ctx.directory)],{shell:false,windowsHide:true,stdio:['ignore','ignore','pipe']});
    createInterface({input:ssh.stderr}).on('line',line=>{
      // Signed in, and still there a moment later: a refused socket would have ended it.
      if(/^Authenticated to /.test(line))settle=setTimeout(()=>tell(true),settled);
      else if(!/^(Transferred:|Bytes per second:|Warning: Permanently added|\s*$)/.test(line))message=(message+' '+line.trim()).trim().slice(-1000);
    });
    let ended=false;
    const end=(reason:string)=>{
      if(ended)return;
      ended=true;clearTimeout(settle);child=undefined;
      if(stopping)return;
      tell(false,reason);
      const wait=Date.now()-began>=steady?firstDelay:delay;
      delay=Math.min(wait*2,maxDelay);
      timer=setTimeout(open,wait);
    };
    ssh.once('error',()=>end('ssh was not found. Install the OpenSSH client'));
    ssh.once('close',()=>end(reasonOf(message)));
  };
  open();
  return {stop:async()=>{
    stopping=true;clearTimeout(timer);
    const ssh=child;
    if(ssh&&ssh.exitCode===null&&ssh.signalCode===null)await new Promise<void>(done=>{ssh.once('close',()=>done());ssh.kill();});
  }};
}

export async function connectSetup(ctx:Context,args:string[],times:Partial<Timing>&{patience?:number}={}){
  const {values,positionals}=parseArgs({args,allowPositionals:true,strict:true,options:{port:{type:'string'},account:{type:'string'},socket:{type:'string'}}});
  const [server,fingerprint]=positionals;
  if(!server||positionals.length!==2||!/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint??''))throw new Error('Usage: local-inference-hub connect setup <server> <SHA256:fingerprint> [--port n] [--account name] [--socket path]');
  const parsed=connectionSchema.safeParse({server,...(values.port?{port:Number(values.port)}:{}),...(values.account?{account:values.account}:{}),...(values.socket?{socket:values.socket}:{})});
  if(!parsed.success)throw new Error(parsed.error.issues.map(i=>i.message).join('. '));
  if(!existsSync(join(ctx.directory,file.key)))throw new Error('There is no key yet. Start with: local-inference-hub connect key');
  const c=parsed.data,lock=exclusive(ctx.directory);
  try{
    const shown=await hostKey(ctx,c);
    if(shown.fingerprint!==fingerprint)throw new Error('This is not the server you set up: it shows '+shown.fingerprint+'. Check the address. If it is right, something is between you and the server. Nothing was saved.');
    writeFileSync(join(ctx.directory,file.knownHosts),shown.line+'\n',{mode:0o600});
    writeFileSync(join(ctx.directory,file.settings),JSON.stringify(c,null,2)+'\n',{mode:0o600});
    await new Promise<void>((done,fail)=>{
      const deadline=setTimeout(()=>finish(new Error('The server did not answer in time. Try again.')),times.patience??30_000);
      const open=keepOpen(ctx,c,(connected,reason)=>finish(connected?undefined:new Error('Saved, but not connected: '+reason+'.')),times);
      const finish=(problem?:Error)=>{clearTimeout(deadline);void open.stop().then(()=>problem?fail(problem):done());};
    });
  }finally{lock.close();}
  const running=await fetch('http://'+(ctx.config.host==='::1'?'[::1]':ctx.config.host)+':'+ctx.config.port+'/health',{signal:AbortSignal.timeout(2000)}).then(()=>true,()=>false);
  ctx.say(`It works. Keep the connection open with:

   local-inference-hub connect

Services on ${c.server} then reach this hub at ${c.socket}, with the worker token.${running?'':'\nThe hub is not running here yet: local-inference-hub start'}`);
}

export async function connectRun(ctx:Context){
  const c=savedConnection(ctx.directory),lock=exclusive(ctx.directory);
  const log=(text:string)=>ctx.say(new Date().toISOString()+' '+text);
  // The dashboard shows this too.
  const report=new ConnectionReport(ctx.directory,c);
  const open=keepOpen(ctx,c,(connected,reason)=>{
    report.change(connected,reason);
    log(connected?'Connected to '+c.server+': services there reach this hub at '+c.socket:'Not connected: '+reason+'. Trying again, at least once a minute.');
  });
  await new Promise<void>(done=>{for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>done());});
  await open.stop();report.stop();lock.close();
}

/** `local-inference-hub connect [key | setup ...]`, in the hub's state directory. */
export async function connect(args:string[],serverScript=fileURLToPath(new URL('../scripts/connect-server.sh',import.meta.url))){
  const path=process.env.GATEWAY_CONFIG??'gateway.config.json';
  if(!existsSync(path))throw new Error('Run this in the hub\'s state directory, where gateway.config.json is.');
  const config=loadConfig(path);
  if(!['127.0.0.1','::1','localhost'].includes(config.host)||config.tls)throw new Error('The connection leads to a loopback listener, and SSH encrypts it. Set host to 127.0.0.1 and remove tls in '+path+'.');
  if(config.allowedIps.length&&!config.allowedIps.includes('127.0.0.1'))throw new Error('Requests from the server arrive from 127.0.0.1. Add it to allowedIps in '+path+', or leave the list empty.');
  const ctx:Context={directory:process.cwd(),config,tools:installed,say:text=>console.log(text)};
  const [action,...rest]=args;
  if(action===undefined)await connectRun(ctx);
  else if(action==='key'&&!rest.length)await connectKey(ctx,resolve(serverScript));
  else if(action==='setup')await connectSetup(ctx,rest);
  else throw new Error('Usage: local-inference-hub connect [key | setup <server> <SHA256:fingerprint>]');
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{await connect(process.argv.slice(2));}
  catch(error){console.error(error instanceof Error?error.message:'The connection failed');process.exitCode=1;}
}
