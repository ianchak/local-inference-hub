import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { configSchema } from '../src/config.ts';
import { connect, connectionArgs, connectKey, connectSetup, keepOpen, reasonOf, type Context } from '../src/connect.ts';
import { connectionSchema, ConnectionReport, readConnection } from '../src/connection-status.ts';
import { dashboardSnapshot } from '../src/dashboard-contract.ts';
import { makeDashboard } from '../src/dashboard-main.ts';
import { makeServer } from '../src/server.ts';

const blob=(seed:string)=>Buffer.concat([Buffer.from([0,0,0,11]),Buffer.from('ssh-ed25519'),Buffer.from([0,0,0,32]),createHash('sha256').update(seed).digest()]).toString('base64');
const HOST_KEY='ssh-ed25519 '+blob('server');
const fingerprint=(key:string)=>'SHA256:'+createHash('sha256').update(Buffer.from(key.split(' ')[1]!,'base64')).digest('base64').replace(/=+$/,'');
const fast={firstDelay:20,maxDelay:40,settled:60,patience:8000};
/** A state directory with a space in its name, and a server whose behaviour the test sets. */
async function world(body:(w:{ctx:Context;said:string[];server:(s:object)=>void;calls:()=>string[][]})=>Promise<void>){
  const directory=mkdtempSync(join(tmpdir(),'hub connect ')),control=join(directory,'server.json'),said:string[]=[];
  const server=(s:object)=>writeFileSync(control,JSON.stringify({hostKey:HOST_KEY,mode:'up',...s}));
  server({});
  const ctx:Context={directory,config:configSchema.parse({port:1}),say:text=>said.push(text),
    tools:name=>name==='ssh'?{executable:process.execPath,prefixArgs:[resolve('test/fake-ssh.mjs'),control]}:{executable:name,prefixArgs:[]}};
  try{await body({ctx,said,server,calls:()=>readFileSync(control+'.calls','utf8').trim().split('\n').map(l=>JSON.parse(l))});}
  finally{rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
}
const key=(ctx:Context)=>{writeFileSync(join(ctx.directory,'connection_ed25519'),'fixture');};
const until=async(what:()=>boolean)=>{for(let i=0;i<400&&!what();i++)await sleep(20);assert(what());};

test('the connection asks for the socket only, and never for an unknown host or a password',()=>{
  const c=connectionSchema.parse({server:'studio.example.test'}),args=connectionArgs(c,configSchema.parse({port:8787}),'/state of 100%');
  const at=args.indexOf('-R');
  assert.deepEqual(args.slice(at),['-R','/var/lib/local-inference-hub/hub.sock:127.0.0.1:8787','hub-worker@studio.example.test']);
  assert.equal(args.filter(a=>/^-[LDRWw]$/.test(a)).length,1);
  for(const o of ['BatchMode=yes','StrictHostKeyChecking=yes','IdentitiesOnly=yes','ExitOnForwardFailure=yes','GlobalKnownHostsFile=none'])assert(args.includes(o),o);
  // ssh splits an option's value at spaces and expands %.
  assert(args.some(a=>/^UserKnownHostsFile=".*\/state of 100%%\/connection_known_hosts"$/.test(a)));
  assert(connectionArgs(c,configSchema.parse({host:'::1'}),'/s').includes('/var/lib/local-inference-hub/hub.sock:[::1]:8787'));
  for(const bad of [{server:'-oProxyCommand=x'},{server:'a b'},{server:'x',account:'-l'},{server:'x',account:'Root'},{server:'x',socket:'relative'},{server:'x',socket:'/a:b'},{server:'x',port:0},{server:'x',extra:1}])
    assert.throws(()=>connectionSchema.parse(bad),JSON.stringify(bad));
});
test('ssh\'s messages become something to act on',()=>{
  for(const [message,reason] of [['hub-worker@server: Permission denied (publickey).',/refused the key/],['Host key verification failed.',/not have the host key you confirmed/],
    ['Error: remote port forwarding failed for listen path /x',/did not allow the socket/],['ssh: connect to host server port 22: Connection timed out',/cannot be reached/],
    ['Timeout, server 192.0.2.1 not responding.',/was lost/],['Connection to 192.0.2.1 closed by remote host.',/was lost/],
    ['WARNING: UNPROTECTED PRIVATE KEY FILE! This private key will be ignored. Load key "x": bad permissions hub-worker@server: Permission denied (publickey).',/Restrict the state directory/],['something new',/^something new$/],['',/ended/]] as const)assert.match(reasonOf(message),reason);
});
test('the key is made once, without a passphrase, and shown with the command for the server',{skip:spawnSync('ssh-keygen',['-?']).error?'ssh-keygen is not installed':false},()=>world(async({ctx,said})=>{
  await connectKey(ctx,'/package/scripts/connect-server.sh');
  const file=join(ctx.directory,'connection_ed25519'),before=readFileSync(file,'utf8'),line=readFileSync(file+'.pub','utf8').trim();
  assert.match(line,/^ssh-ed25519 \S{68} hub-worker$/);
  assert(said[0]!.includes("connect-server.sh setup --key '"+line+"'"));assert(said[0]!.includes('/package/scripts/connect-server.sh'));
  assert(!said[0]!.includes(before.split('\n')[1]!));
  assert.equal(spawnSync('ssh-keygen',['-y','-P','','-f',file],{encoding:'utf8'}).stdout.split(' ')[1],line.split(' ')[1]);
  await connectKey(ctx,'x');assert.equal(readFileSync(file,'utf8'),before);
}));
test('setup confirms the server by its fingerprint, saves it and tries the connection',()=>world(async({ctx,said,calls})=>{
  const good=fingerprint(HOST_KEY);
  await assert.rejects(connectSetup(ctx,['server',good],fast),/no key yet/);
  key(ctx);
  for(const args of [[],['server'],['server','SHA256:short'],['server',good,'more'],['server',good,'--unknown','x'],['-x',good]])await assert.rejects(connectSetup(ctx,args,fast),/./,args.join(' '));
  assert(!existsSync(join(ctx.directory,'connection.json')));
  await connectSetup(ctx,['server',good,'--socket','/srv/hub/hub.sock','--account','lab-hub','--port','2222'],fast);
  assert.deepEqual(JSON.parse(readFileSync(join(ctx.directory,'connection.json'),'utf8')),{server:'server',port:2222,account:'lab-hub',socket:'/srv/hub/hub.sock'});
  assert.equal(readFileSync(join(ctx.directory,'connection_known_hosts'),'utf8'),'server '+HOST_KEY+'\n');
  assert.match(said.at(-1)!,/^It works/);assert.match(said.at(-1)!,/not running here yet/);
  // The first call only looks at the host key: it signs in with nothing and asks for nothing.
  const [look,open]=calls();
  assert(look!.includes('PreferredAuthentications=none'));assert(!look!.includes('-R'));assert(!look!.some(a=>a.startsWith('IdentityFile=')));
  assert(open!.includes('StrictHostKeyChecking=yes'));assert(open!.includes('/srv/hub/hub.sock:127.0.0.1:1'));
}));
test('setup saves nothing for another server, and says why a saved one does not connect',()=>world(async({ctx,server})=>{
  key(ctx);
  await assert.rejects(connectSetup(ctx,['server',fingerprint('ssh-ed25519 '+blob('somebody else'))],fast),/not the server you set up.*Nothing was saved/s);
  assert(!existsSync(join(ctx.directory,'connection.json')));
  server({mode:'away'});
  await assert.rejects(connectSetup(ctx,['server',fingerprint(HOST_KEY)],fast),/No host key from server: the server cannot be reached/);
  server({mode:'no socket'});
  await assert.rejects(connectSetup(ctx,['server',fingerprint(HOST_KEY)],fast),/Saved, but not connected: the server did not allow the socket/);
  server({mode:'refused'});
  await assert.rejects(connectSetup(ctx,['server',fingerprint(HOST_KEY)],fast),/refused the key/);
}));
test('the connection comes back by itself, and tells each change once',()=>world(async({ctx,server})=>{
  key(ctx);
  await connectSetup(ctx,['server',fingerprint(HOST_KEY)],fast);
  const c=connectionSchema.parse({server:'server'}),heard:string[]=[],report=new ConnectionReport(ctx.directory,c);
  const now=()=>readConnection(ctx.directory)!;
  assert.equal(now().state,'connecting');
  const open=keepOpen(ctx,c,(connected,reason)=>{heard.push(connected?'connected':reason!);report.change(connected,reason);},fast);
  try{
    await until(()=>heard.length===1);
    assert.deepEqual([now().state,now().reconnects,now().lastProblem],['connected',0,null]);
    server({mode:'away'});await until(()=>heard.length===3);
    await sleep(400);// several attempts, one message
    assert.deepEqual(heard,['connected','the connection to the server was lost','the server cannot be reached']);
    assert.equal(now().state,'disconnected');assert.equal(now().lastProblem!.reason,'the server cannot be reached');
    server({});await until(()=>heard.length===4);
    assert.deepEqual([now().state,now().reconnects,now().lastProblem!.reason],['connected',1,'the server cannot be reached']);
    // Somebody else answers at that address later on.
    server({mode:'away'});await until(()=>heard.length===6);
    server({hostKey:'ssh-ed25519 '+blob('impostor')});await until(()=>heard.length===7);
    assert.match(heard[6]!,/not have the host key you confirmed/);
  }finally{await open.stop();report.stop();}
  assert.equal(now().state,'stopped');
}));
test('only one process keeps the connection',()=>world(async({ctx})=>{
  key(ctx);
  const first=connectSetup(ctx,['server',fingerprint(HOST_KEY)],{...fast,settled:600});
  await assert.rejects(connectSetup(ctx,['server',fingerprint(HOST_KEY)],fast),/already open in another process/);
  await first;
}));
test('the state for the dashboard: none, not running, silent, and never a broken file',()=>world(async({ctx})=>{
  const at=(name:string)=>join(ctx.directory,name);
  assert.equal(readConnection(ctx.directory),null);
  writeFileSync(at('connection.json'),JSON.stringify({server:'server'}));
  const off={server:'server',port:22,account:'hub-worker',socket:'/var/lib/local-inference-hub/hub.sock',state:'stopped',since:null,startedAt:null,reconnects:0,lastProblem:null,updatedAt:null};
  assert.deepEqual(readConnection(ctx.directory),off);
  writeFileSync(at('connection.status.json'),'{"state":');assert.deepEqual(readConnection(ctx.directory),off);
  const report=new ConnectionReport(ctx.directory,connectionSchema.parse({server:'server'}));report.change(true);
  const live=readConnection(ctx.directory)!;assert.equal(live.state,'connected');
  // Its process was ended hard: the last sign of life gets too old.
  assert.deepEqual(readConnection(ctx.directory,Date.now()+60_000),{...live,state:'stopped',since:live.updatedAt});
  report.stop();
}));
test('the gateway gives the state to the dashboard only, and an older worker without it stays readable',async()=>{
  const worker='w'.repeat(40),dashboardToken='d'.repeat(40),status=readConnectionFixture();
  const app=await makeServer(configSchema.parse({}),{token:worker,dashboardToken,databasePath:':memory:',logger:false,connection:()=>status});
  try{
    const headers={authorization:'Bearer '+dashboardToken},snapshot=(await app.inject({url:'/v1/dashboard/snapshot',headers})).json();
    assert.deepEqual(snapshot.connection,status);
    assert.deepEqual(dashboardSnapshot.parse(snapshot).connection,status);
    assert.equal(dashboardSnapshot.parse({...snapshot,connection:null}).connection,null);
    const {connection:_,...older}=snapshot;assert.equal(dashboardSnapshot.parse(older).connection,undefined);
    for(const url of ['/v1/providers','/health'])assert(!(await app.inject({url,headers:{authorization:'Bearer '+worker}})).body.includes(status.server));
  }finally{await app.close();}
});
const readConnectionFixture=()=>({server:'studio.example.test',port:22,account:'hub-worker',socket:'/var/lib/local-inference-hub/hub.sock',state:'connected' as const,since:'2026-01-02T03:04:05.000Z',startedAt:'2026-01-02T03:00:00.000Z',reconnects:2,lastProblem:{reason:'the server cannot be reached',at:'2026-01-02T03:03:05.000Z'},updatedAt:'2026-01-02T03:05:05.000Z'});
test('the command wants a hub that listens on this machine only',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'hub-connect-')),config=join(directory,'gateway.config.json'),before=process.env.GATEWAY_CONFIG;
  t.after(()=>{if(before===undefined)delete process.env.GATEWAY_CONFIG;else process.env.GATEWAY_CONFIG=before;rmSync(directory,{recursive:true,force:true});});
  process.env.GATEWAY_CONFIG=config;
  await assert.rejects(connect(['key']),/state directory/);
  for(const [c,why] of [[{host:'192.0.2.10',allowedIps:['192.0.2.20'],allowInsecureLanHttp:true},/loopback listener/],[{allowedIps:['192.0.2.20']},/arrive from 127\.0\.0\.1/],[{},/Usage: local-inference-hub connect/]] as const){
    writeFileSync(config,JSON.stringify(c));await assert.rejects(connect(['nonsense']),why);
  }
});
test('the native dashboard reads a hub on this machine over plain HTTP, and any other over HTTPS only',()=>{
  const settings={origin:'http://localhost:8788',password:'p'.repeat(40),token:'d'.repeat(40),sessionMinutes:480};
  for(const hubUrl of ['http://127.0.0.1:8787','http://localhost:8787','http://[::1]:8787','https://worker.example.test:8787'])assert.doesNotThrow(()=>{void makeDashboard({...settings,hubUrl},{logger:false}).close();},hubUrl);
  for(const hubUrl of ['http://192.0.2.10:8787','http://127.0.0.1.example.test','http://worker.example.test:8787','ftp://127.0.0.1'])assert.throws(()=>makeDashboard({...settings,hubUrl},{logger:false}),/HTTPS/,hubUrl);
});
