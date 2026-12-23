import { spawn } from 'node:child_process';
import { childEnv, type CliReason } from './cli.ts';
import type { CliConfig, Config, Provider } from './config.ts';
import { isReached, type PlanUsage } from './plan-limits.ts';
import { probeUsage, type UsageProbe } from './plan-usage.ts';

// Whether a subscription CLI can take work now: its official status command says
// if it is signed in (local, quick, no plan usage), its usage report says how full
// the plan is, and a job that was refused for either counts for a while.
export type SignInProbe=(provider:Provider,config:CliConfig)=>Promise<boolean|undefined>;
const fresh=15_000, wait=5_000;
const hold:Record<CliReason,number>={signed_out:5*60_000,plan_limit:15*60_000};
// How old the usage report may be: for somebody who looks, and before a job. A usage report takes the CLI some
// seconds, so nobody who only looks waits for it. The fuller the plan, the newer it has to be for a job.
const lookAge=10*60_000,maxAge=60*60_000;
const jobAge=(u:PlanUsage)=>{const used=Math.max(0,...u.limits.filter(l=>l.stopsJobs).map(l=>l.usedPercent));return used>=80?60_000:used>=50?5*60_000:lookAge;};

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
  private usageProbe:UsageProbe;
  private plans=new Map<Provider,PlanUsage>();
  private answeredAt=new Map<Provider,number>();
  private outdated=new Set<Provider>();
  private asking=new Map<Provider,Promise<void>>();
  constructor(config:Config,probe:SignInProbe=probeSignIn,usageProbe:UsageProbe=probeUsage){
    this.probe=probe;this.usageProbe=usageProbe;
    // Metered routes bring their own key; there is no sign-in to look at.
    this.providers=(Object.entries(config.cli) as [Provider,CliConfig|undefined][]).filter((e):e is [Provider,CliConfig]=>!!e[1]?.enabled&&e[1].authEnv.length===0);
  }
  // Asks the CLIs again when the last answer is old. Concurrent callers share one check.
  async refresh(now=Date.now()){
    if(!this.providers.length)return;
    if(now-this.checkedAt<fresh){this.lookAtPlans(now);return;}
    this.checking??=Promise.all(this.providers.map(async([id,p])=>{
      const before=this.signedIn.get(id),after=await this.probe(id,p).catch(()=>undefined);
      this.signedIn.set(id,after);
      // Signed in again, maybe with another account: what was known before no longer counts.
      if(before===false&&after){this.refusals.delete(id);this.plans.delete(id);this.outdated.add(id);}
    }))
      .then(()=>{this.checkedAt=now;}).finally(()=>{this.checking=undefined;});
    await this.checking;
    this.lookAtPlans(now);
  }
  private lookAtPlans(now:number){
    for(const [id,p] of this.providers)if(this.signedIn.get(id)!==false&&(this.outdated.has(id)||now-(this.answeredAt.get(id)??0)>=lookAge))void this.askPlan(id,p);
  }
  // Shared by all who ask at the same time. Without an answer the last report stays, which knows when its limits reset.
  private askPlan(id:Provider,p:CliConfig){
    let asking=this.asking.get(id);
    if(!asking){
      this.outdated.delete(id);
      asking=this.usageProbe(id,p).catch(()=>undefined).then(u=>{if(u)this.plans.set(id,u);this.answeredAt.set(id,Date.now());this.asking.delete(id);});
      this.asking.set(id,asking);
    }
    return asking;
  }
  /** What to show. After an hour without a new answer only a limit that is still reached counts. */
  plan(provider:Provider){
    const plan=this.plans.get(provider);
    return plan&&(Date.now()-Date.parse(plan.checkedAt)<maxAge||isReached(plan))?plan:undefined;
  }
  /** Right before a job starts. Waits for a new usage report when the last one is too old for how full the plan is. */
  async beforeJob(provider:Provider){
    const p=this.providers.find(([id])=>id===provider)?.[1];
    if(!p)return;
    const known=this.plans.get(provider);
    if(Date.now()-(this.answeredAt.get(provider)??0)>=(known?jobAge(known):lookAge))await this.askPlan(provider,p);
  }
  // The outcome of a job: a refusal is held for a while, a success clears it.
  record(provider:Provider,reason:CliReason|undefined,succeeded:boolean){
    const plan=this.plans.get(provider);
    // The usage report knows better than a fixed time when a limit ends.
    if(reason&&!(reason==='plan_limit'&&plan&&isReached(plan)))this.refusals.set(provider,{reason,until:Date.now()+hold[reason]});
    else if(succeeded)this.refusals.delete(provider);
    // The job has used some of the plan: whoever looks next has it asked again.
    this.outdated.add(provider);
  }
  state(provider:Provider):CliReason|undefined{
    if(this.signedIn.get(provider)===false)return 'signed_out';
    const plan=this.plans.get(provider);
    if(plan&&isReached(plan))return 'plan_limit';
    const refusal=this.refusals.get(provider);
    return refusal&&refusal.until>Date.now()?refusal.reason:undefined;
  }
}
