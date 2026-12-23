import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

// `local-inference-hub connect` is a process of its own. It leaves its state in the state directory, where the
// gateway reads it for the dashboard.
export const connectionSchema=z.object({
  // Neither may begin with a dash: both end up in an ssh command line.
  server:z.string().regex(/^[A-Za-z0-9:][A-Za-z0-9.:_-]{0,252}$/,'The server is a host name or address'),
  port:z.number().int().min(1).max(65535).default(22),
  account:z.string().regex(/^[a-z][a-z0-9-]{0,30}$/,'The account is a lowercase name').default('hub-worker'),
  socket:z.string().max(100).regex(/^\/[A-Za-z0-9._/-]*[A-Za-z0-9_-]$/,'The socket is an absolute path on the server').default('/var/lib/local-inference-hub/hub.sock')
}).strict();
export type Connection=z.infer<typeof connectionSchema>;
const time=z.iso.datetime();
export const connectionStatus=z.object({
  server:z.string().max(253),port:z.number().int().min(1).max(65535),account:z.string().max(32),socket:z.string().max(100),
  state:z.enum(['connecting','connected','disconnected','stopped']),
  since:time.nullable(),startedAt:time.nullable(),reconnects:z.number().int().nonnegative(),
  lastProblem:z.object({reason:z.string().max(400),at:time}).nullable(),updatedAt:time.nullable()
});
export type ConnectionStatus=z.infer<typeof connectionStatus>;

export const connectionFiles={settings:'connection.json',status:'connection.status.json',key:'connection_ed25519',knownHosts:'connection_known_hosts',lock:'connection.lock'};
const heartbeat=15_000,fresh=3*heartbeat;
const read=(directory:string,name:string):unknown=>JSON.parse(readFileSync(join(directory,name),'utf8'));

/** The state of the server connection, or null when none is set up. */
export function readConnection(directory:string,now=Date.now()):ConnectionStatus|null{
  let settings:Connection;
  try{settings=connectionSchema.parse(read(directory,connectionFiles.settings));}catch{return null;}
  try{
    const s=connectionStatus.parse({...read(directory,connectionFiles.status) as object,...settings});
    // A process that was ended hard could not say so: its last sign of life is then too old.
    return s.state!=='stopped'&&now-Date.parse(s.updatedAt??'')>fresh?{...s,state:'stopped',since:s.updatedAt}:s;
  }catch{return {...settings,state:'stopped',since:null,startedAt:null,reconnects:0,lastProblem:null,updatedAt:null};}
}

/** What the connect process writes: every change at once, and a sign of life in between. */
export class ConnectionReport{
  private directory:string;
  private status:ConnectionStatus;
  private connectedBefore=false;
  private timer:NodeJS.Timeout;
  constructor(directory:string,c:Connection){
    const now=new Date().toISOString();
    this.directory=directory;
    this.status={...c,state:'connecting',since:now,startedAt:now,reconnects:0,lastProblem:null,updatedAt:now};
    this.write();
    this.timer=setInterval(()=>this.write(),heartbeat);this.timer.unref();
  }
  change(connected:boolean,reason?:string){
    const now=new Date().toISOString(),state=connected?'connected':'disconnected';
    if(state!==this.status.state)this.status.since=now;
    this.status.state=state;
    if(connected){if(this.connectedBefore)this.status.reconnects++;this.connectedBefore=true;}
    else this.status.lastProblem={reason:(reason??'').slice(0,400),at:now};
    this.write();
  }
  stop(){clearInterval(this.timer);this.status.state='stopped';this.status.since=new Date().toISOString();this.write();}
  private write(){
    this.status.updatedAt=new Date().toISOString();
    const path=join(this.directory,connectionFiles.status);
    // Replaced whole, so that nobody reads half of it. While the gateway reads it, Windows may refuse: the next write gets through.
    try{writeFileSync(path+'.new',JSON.stringify(this.status),{mode:0o600});renameSync(path+'.new',path);}catch{/* next time */}
  }
}
