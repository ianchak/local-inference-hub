import { spawn } from 'node:child_process';
import { childEnv, type CliReason } from './cli.ts';
import type { CliConfig, Config, Provider } from './config.ts';

// Whether a subscription CLI can take work now: its official status command says
// if it is signed in (local, quick, no plan usage), and a job that was refused
// for its sign-in or its plan limit counts for a while.
export type SignInProbe=(provider:Provider,config:CliConfig)=>Promise<boolean|undefined>;
const fresh=15_000, wait=5_000;
const hold:Record<CliReason,number>={signed_out:5*60_000,plan_limit:15*60_000};

export const probeSignIn:SignInProbe=(provider,config)=>new Promise(resolve=>{
  const args=[...config.prefixArgs,...(provider==='codex'?['login','status']:['auth','status'])];
  try{
    const child=spawn(config.executable,args,{env:childEnv(config),shell:false,windowsHide:true,stdio:'ignore',timeout:wait});
    child.once('error',()=>resolve(undefined));
    // Exit codes only: the output names the account.
    child.once('close',code=>resolve(code===0?true:code===1?false:undefined));
  }catch{resolve(undefined);}
});

export class CliStatus{
  private signedIn=new Map<Provider,boolean|undefined>();
  private refusals=new Map<Provider,{reason:CliReason;until:number}>();
  private checkedAt=0;
  private checking?:Promise<void>;
  private providers:[Provider,CliConfig][];
  private probe:SignInProbe;
  constructor(config:Config,probe:SignInProbe=probeSignIn){
    this.probe=probe;
    // Metered routes bring their own key; there is no sign-in to look at.
    this.providers=(Object.entries(config.cli) as [Provider,CliConfig|undefined][]).filter((e):e is [Provider,CliConfig]=>!!e[1]?.enabled&&e[1].authEnv.length===0);
  }
  // Asks the CLIs again when the last answer is old. Concurrent callers share one check.
  async refresh(now=Date.now()){
    if(!this.providers.length||now-this.checkedAt<fresh)return;
    this.checking??=Promise.all(this.providers.map(async([id,p])=>{
      const before=this.signedIn.get(id),after=await this.probe(id,p).catch(()=>undefined);
      this.signedIn.set(id,after);
      // Signed in again: an earlier refusal for the sign-in no longer counts.
      if(before===false&&after&&this.refusals.get(id)?.reason==='signed_out')this.refusals.delete(id);
    }))
      .then(()=>{this.checkedAt=now;}).finally(()=>{this.checking=undefined;});
    await this.checking;
  }
  // The outcome of a job: a refusal is held for a while, a success clears it.
  record(provider:Provider,reason:CliReason|undefined,succeeded:boolean){
    if(reason)this.refusals.set(provider,{reason,until:Date.now()+hold[reason]});
    else if(succeeded)this.refusals.delete(provider);
  }
  state(provider:Provider):CliReason|undefined{
    if(this.signedIn.get(provider)===false)return 'signed_out';
    const refusal=this.refusals.get(provider);
    return refusal&&refusal.until>Date.now()?refusal.reason:undefined;
  }
}
