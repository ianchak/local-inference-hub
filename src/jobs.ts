import { randomUUID, createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { realpathSync, statSync } from 'node:fs';
import { relative, isAbsolute, sep } from 'node:path';
import type { Config, JobRequest, Provider } from './config.ts';
import { runCli, refusal, type Result, type Runner, CliFailure, CliTerminationUncertain } from './cli.ts';
import { CliStatus } from './cli-status.ts';
import { Usage } from './usage.ts';
import { HttpError } from './errors.ts';

type Status = 'queued'|'running'|'succeeded'|'failed'|'cancelled'|'timed_out'|'interrupted';
type Job = { id:string; request:JobRequest; cwd:string; workspaceIdentity:string; status:Status; createdAt:string; startedAt?:string; finishedAt?:string; result?:Result; error?:string; controller?:AbortController; cancellation?:'cancelled'|'timed_out'; queueTimer?:NodeJS.Timeout };
export type JobView={id:string;provider:Provider;project:string;mode:string;model?:string;status:Status;createdAt:string;startedAt?:string;finishedAt?:string;result?:Result;error?:string};
export class Jobs {
  readonly events = new EventEmitter();
  private items = new Map<string, Job>();
  private active = new Set<Provider>();
  private workspaces = new Set<string>();
  private executing=new Set<Promise<void>>();
  private config: Config;
  private runner: Runner;
  private usage: Usage;
  private closing = false;
  private status:CliStatus;
  constructor(config:Config,usage:Usage,runner:Runner=runCli,status=new CliStatus(config)) {this.status=status;this.config=config;this.usage=usage;this.runner=runner;this.events.setMaxListeners(0);}
  private view(j:Job):JobView {
    return { id:j.id, provider:j.request.provider, project:j.request.project, mode:j.request.mode, model:j.request.model, status:j.status, createdAt:j.createdAt, startedAt:j.startedAt, finishedAt:j.finishedAt, result:j.result, error:j.error };
  }
  get(id:string):JobView {
    const j=this.usage.job(id); if(!j) throw new HttpError(404,'Job not found'); return JSON.parse(j.view);
  }
  private emit(j:Job) {this.events.emit(j.id,this.view(j));}
  submit(request:JobRequest,key?:string) {
    if(this.closing)throw new HttpError(503,'Gateway is shutting down');
    if(key!==undefined&&!/^[a-zA-Z0-9._:-]{1,128}$/.test(key))throw new HttpError(400,'Invalid Idempotency-Key');
    const hash=createHash('sha256').update(JSON.stringify(request)).digest('hex');
    const existing=key?this.usage.byKey(key):undefined;
    if(existing){if(existing.request_hash!==hash)throw new HttpError(409,'Idempotency-Key was already used for a different request');if(existing.view===null)throw new HttpError(409,'Previous job result expired; operation will not be executed again','job_result_expired');return {replayed:true,job:JSON.parse(existing.view) as JobView};}
    const provider=this.config.cli[request.provider];
    if(!provider?.enabled)throw new HttpError(503,'CLI provider is disabled');
    // Refuse before anything is reserved: the job could only fail.
    const state=this.status.state(request.provider);
    if(state==='signed_out')throw new HttpError(503,'CLI provider is not signed in on this worker','cli_signed_out');
    if(state==='plan_limit')throw new HttpError(429,'CLI provider has reached its plan limit; try again later','cli_plan_limit');
    if(request.model && !provider.models.includes(request.model))throw new HttpError(400,'Model is not allowlisted');
    if(request.mode==='workspace-write' && (request.provider!=='codex' || !provider.allowWorkspaceWrite))throw new HttpError(403,'Workspace writes are disabled');
    if(request.mode==='workspace-write'&&this.config.requireIdempotencyForWrites&&!key)throw new HttpError(400,'Workspace writes require Idempotency-Key');
    if(provider.authEnv.some(n=>!process.env[n]))throw new HttpError(503,'Configured CLI auth environment variable is missing');
    if(request.timeout && request.timeout>this.config.maxJobSeconds)throw new HttpError(400,'Timeout exceeds configured maximum');
    const configured=this.config.workspaces[request.project];
    if(!configured || !Object.hasOwn(this.config.workspaces,request.project))throw new HttpError(400,'Project is not allowlisted');
    let cwd:string,workspaceIdentity:string;
    try{({cwd,identity:workspaceIdentity}=this.inspectWorkspace(configured));}catch{throw new HttpError(503,'Configured workspace is unavailable');}
    if([...this.items.values()].filter(j=>j.status==='queued').length>=this.config.maxQueued)throw new HttpError(429,'Job queue is full');
    if(this.items.size>=this.config.maxRetained)throw new HttpError(429,'Active job capacity reached');
    const j:Job={id:randomUUID(),request,cwd,workspaceIdentity,status:'queued',createdAt:new Date().toISOString()};
    this.usage.transaction(()=>{
      this.usage.reserve({id:j.id,provider:provider.budgetProvider??request.provider,route:'cli:'+request.provider,routeDailyLimit:provider.dailyJobLimit,reservationUsd:provider.reservationUsd??0});
      this.usage.pruneJobs(this.config.maxRetained);
      this.usage.insertJob(j.id,this.view(j),key?hash:null,key??null);
    });
    this.items.set(j.id,j);
    j.queueTimer=setTimeout(()=>{if(j.status==='queued'){try{this.finish(j,'timed_out',undefined,'Queue wait deadline exceeded');this.pump();}catch{this.quarantine();}}},this.config.maxQueueWaitSeconds*1000);
    j.queueTimer.unref();
    queueMicrotask(()=>this.pump()); return {replayed:false,job:this.view(j)};
  }
  cancel(id:string) {
    const job=this.items.get(id); if(!job)return this.get(id);
    if(job.status==='queued'){this.finish(job,'cancelled');this.pump();}
    else if(job.status==='running'){job.cancellation??='cancelled';job.controller?.abort();}
    return this.view(job);
  }
  cancelQueuedForProvider(budgetProvider:string){
    // Cancel even when a running job holds the provider/workspace lock.
    // A rapid resume must never resurrect work that was queued at pause time.
    for(const j of this.items.values()){
      const provider=this.config.cli[j.request.provider]!;
      if(j.status==='queued'&&(provider.budgetProvider??j.request.provider)===budgetProvider)this.finish(j,'cancelled',undefined,'Provider paused');
    }
    this.pump();
  }
  private finish(j:Job,status:Status,result?:Result,error?:string,failedUsage?:Result['usage']) {
    clearTimeout(j.queueTimer);
    const provider=this.config.cli[j.request.provider]!,policy=this.usage.policy(provider.budgetProvider??j.request.provider);
    const report=result?.usage??failedUsage;
    const terminal={...j,status,result,error,finishedAt:new Date().toISOString()};
    this.usage.transaction(()=>{
      this.usage.settle(j.id,{outcome:status,usage:report,chargeUsd:policy.billing==='metered'?report?.costUsd:undefined,kind:'reported'});
      this.usage.saveJob(j.id,this.view(terminal));
    });
    Object.assign(j,terminal);
    this.items.delete(j.id);
    this.emit(j);
  }
  private workspaceKey(cwd:string){return process.platform==='win32'?cwd.toLowerCase():cwd;}
  private inspectWorkspace(configured:string){
    const cwd=realpathSync.native(configured),stat=statSync(cwd,{bigint:true});
    if(!stat.isDirectory())throw new Error('Workspace unavailable');
    return {cwd,identity:stat.dev+':'+stat.ino+':'+stat.birthtimeNs};
  }
  private conflicts(cwd:string){
    const key=this.workspaceKey(cwd);
    const contains=(parent:string,child:string)=>{const r=relative(parent,child);return r===''||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep));};
    return [...this.workspaces].some(active=>contains(active,key)||contains(key,active));
  }
  private quarantine(){this.closing=true;this.usage.healthy=false;process.exitCode=1;}
  private pump() {
    if(this.closing||!this.usage.healthy)return;
    try{for(const j of this.items.values()){
      if(j.status!=='queued'||this.active.has(j.request.provider)||this.conflicts(j.cwd))continue;
      // Pausing prevents previously admitted but not started work from firing.
      const provider=this.config.cli[j.request.provider]!;
      if(this.usage.policy(provider.budgetProvider??j.request.provider).paused){this.finish(j,'cancelled',undefined,'Provider paused');continue;}
      // Reject a replacement directory or retargeted symlink/junction while
      // queued. This is a pre-dispatch check, not an OS filesystem boundary.
      try{
        const current=this.inspectWorkspace(this.config.workspaces[j.request.project]);
        if(this.workspaceKey(current.cwd)!==this.workspaceKey(j.cwd)||current.identity!==j.workspaceIdentity)throw new Error();
      }catch{this.finish(j,'cancelled',undefined,'Workspace changed while queued; submit a new reviewed job');continue;}
      clearTimeout(j.queueTimer);
      this.active.add(j.request.provider);this.workspaces.add(this.workspaceKey(j.cwd));j.status='running';j.startedAt=new Date().toISOString();
      j.controller=new AbortController();
      this.usage.transaction(()=>{this.usage.markRunning(j.id);this.usage.saveJob(j.id,this.view(j));});
      this.emit(j);
      const run=this.run(j);
      this.executing.add(run);
      void run.then(()=>this.executing.delete(run),()=>{this.executing.delete(run);this.quarantine();});
    }}catch{this.quarantine();}
  }
  private async run(j:Job) {
    const timeout=setTimeout(()=>{if(!j.cancellation){j.cancellation='timed_out';j.controller?.abort();}},1000*(j.request.timeout??this.config.maxJobSeconds));
    try{
      const signal=j.controller!.signal;
      // The CLI may have reached its limit since this job was accepted. Whoever cancels does not wait for the answer.
      await Promise.race([this.status.beforeJob(j.request.provider),new Promise<void>(done=>signal.addEventListener('abort',()=>done(),{once:true}))]);
      const refused=this.status.state(j.request.provider);
      if(j.cancellation||refused){this.finish(j,j.cancellation??'failed',undefined,j.cancellation?undefined:refusal(j.request.provider,refused!).message);return;}
      let result:Result;
      try{
        result=await this.runner(j.request,this.config.cli[j.request.provider]!,j.cwd,signal);
        if(Buffer.byteLength(result.text)>512*1024)throw new CliFailure('Final answer exceeds retained result limit',result.usage);
       }catch(error){
        this.status.record(j.request.provider,error instanceof CliFailure?error.reason:undefined,false);
        if(error instanceof CliTerminationUncertain){
          this.closing=true;
          // An orphan could mutate an overlapping workspace after a restart.
          // Persistently pause every enabled CLI budget, not only this route.
          for(const [id,p] of Object.entries(this.config.cli)){
            if(!p.enabled)continue;
            const budget=p.budgetProvider??id,policy=this.usage.policy(budget);
            if(!policy.paused){const {billing:_,...limits}=policy;this.usage.updatePolicy(budget,{...limits,paused:true});}
          }
          this.finish(j,'interrupted',undefined,'CLI termination could not be confirmed; inspect processes and workspaces before restarting');
          this.quarantine();return;
        }
        this.finish(j,j.cancellation??'failed',undefined,j.cancellation?undefined:error instanceof CliFailure?error.message:'CLI execution failed',error instanceof CliFailure?error.usage:undefined);return;
      }
      this.status.record(j.request.provider,undefined,true);
      if(j.cancellation)this.finish(j,j.cancellation,undefined,undefined,result.usage);else this.finish(j,'succeeded',result);
    }finally{clearTimeout(timeout);this.active.delete(j.request.provider);this.workspaces.delete(this.workspaceKey(j.cwd));this.pump();}
  }
  stats(){return {queued:[...this.items.values()].filter(j=>j.status==='queued').length,running:this.active.size};}
  async close(){this.closing=true;for(const j of this.items.values()){clearTimeout(j.queueTimer);if(j.status==='running'){j.cancellation??='cancelled';j.controller?.abort();}else if(this.usage.healthy){try{this.cancel(j.id);}catch{this.quarantine();}}}await Promise.allSettled([...this.executing]);}
}
