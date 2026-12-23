// Stand-in for ssh in tests: node fake-ssh.mjs <control file> <ssh arguments>. The control file says what the server
// does: {hostKey, mode: 'up' | 'refused' | 'no socket' | 'away'}. It is read again all the time, so that a test can end a
// connection. Every call is noted in <control file>.calls.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const [control,...args]=process.argv.slice(2);
appendFileSync(control+'.calls',JSON.stringify(args)+'\n');
const state=()=>JSON.parse(readFileSync(control,'utf8'));
const option=name=>args.find((a,i)=>args[i-1]==='-o'&&a.startsWith(name+'='))?.slice(name.length+1);
const end=(message,code=255)=>{console.error(message);process.exit(code);};
const {hostKey,mode}=state();
if(mode==='away')end('ssh: connect to host server port 22: Connection timed out');
const known=option('UserKnownHostsFile').replaceAll('"','').replaceAll('%%','%');
if(option('StrictHostKeyChecking')==='accept-new'){writeFileSync(known,'server '+hostKey+'\n');end('hub-worker@server: Permission denied (publickey).');}
if(readFileSync(known,'utf8').trim()!=='server '+hostKey)end('@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed.');
if(mode==='refused')end('hub-worker@server: Permission denied (publickey).');
console.error('Authenticated to server ([192.0.2.1]:22) using "publickey".');
if(mode==='no socket')end('Error: remote port forwarding failed for listen path '+args[args.indexOf('-R')+1].split(':')[0]);
setInterval(()=>{let now='up';try{now=state().mode;}catch{}if(now!=='up')end('client_loop: send disconnect: Connection reset by peer');},20);
