import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { realpathSync, statSync } from 'node:fs';
import type { Config, JobRequest, Provider } from './config.ts';
import { runCli, type Result, type Runner } from './cli.ts';
import { Usage } from './usage.ts';

type Status = 'queued'|'running'|'succeeded'|'failed'|'cancelled'|'timed_out';
type Job = { id:string; request:JobRequest; cwd:string; status:Status; createdAt:string; startedAt?:string; finishedAt?:string; result?:Result; error?:string; controller?:AbortController; cancellation?:'cancelled'|'timed_out' };
export class HttpError extends Error { readonly status:number; constructor(status:number,message:string) {super(message);this.status=status;} }
const terminal = (s:Status) => !['queued','running'].includes(s);
export class Jobs {
  readonly events = new EventEmitter();
  private items = new Map<string, Job>();
  private active = new Set<Provider>();
  private workspaces = new Set<string>();
  private config: Config;
  private runner: Runner;
  private usage: Usage;
  private closing = false;
  constructor(config:Config,usage:Usage,runner:Runner=runCli) {this.config=config;this.usage=usage;this.runner=runner;this.events.setMaxListeners(0);}
  public view(j:Job) {
    return { id:j.id, provider:j.request.provider, project:j.request.project, mode:j.request.mode, model:j.request.model, status:j.status, createdAt:j.createdAt, startedAt:j.startedAt, finishedAt:j.finishedAt, result:j.result, error:j.error };
  }
  get(id:string) {
    const j=this.items.get(id); if(!j) throw new HttpError(404,'Job not found'); return this.view(j);
  }
  private emit(j:Job) {this.events.emit(j.id,this.view(j));}
  private prune() {
    for (const [id,j] of this.items) {
      if (this.items.size < this.config.maxRetained) break;
      if (terminal(j.status)) this.items.delete(id);
    }
  }
  submit(request:JobRequest) {
    if(this.closing)throw new HttpError(503,'Gateway is shutting down');
    const provider=this.config.cli[request.provider];
    if(!provider?.enabled)throw new HttpError(503,'CLI provider is disabled');
    if(request.model && !provider.models.includes(request.model))throw new HttpError(400,'Model is not allowlisted');
    if(request.mode==='workspace-write' && (request.provider!=='codex' || !provider.allowWorkspaceWrite))throw new HttpError(403,'Workspace writes are disabled');
    if(request.timeout && request.timeout>this.config.maxJobSeconds)throw new HttpError(400,'Timeout exceeds configured maximum');
    const configured=this.config.workspaces[request.project];
    if(!configured || !Object.hasOwn(this.config.workspaces,request.project))throw new HttpError(400,'Project is not allowlisted');
    let cwd:string;
    try{cwd=realpathSync(configured);if(!statSync(cwd).isDirectory())throw new Error();}catch{throw new HttpError(503,'Configured workspace is unavailable');}
    if([...this.items.values()].filter(j=>j.status==='queued').length>=this.config.maxQueued)throw new HttpError(429,'Job queue is full');
    this.prune();
    if(this.items.size>=this.config.maxRetained)throw new HttpError(429,'Active job capacity reached');
    if(!this.usage.reserve('cli:'+request.provider,provider.dailyJobLimit))throw new HttpError(429,'Local daily CLI job limit reached');
    const j:Job={id:randomUUID(),request,cwd,status:'queued',createdAt:new Date().toISOString()};
    this.items.set(j.id,j); queueMicrotask(()=>this.pump()); return this.view(j);
  }
  cancel(id:string) {
    const job=this.items.get(id); if(!job)throw new HttpError(404,'Job not found');
    if(job.status==='queued'){this.finish(job,'cancelled');this.pump();}
    else if(job.status==='running'){job.cancellation='cancelled';job.controller?.abort();}
    return this.view(job);
  }
  private finish(j:Job,status:Status,result?:Result,error?:string) {
    j.status=status;j.result=result;j.error=error;j.finishedAt=new Date().toISOString();
    this.usage.finish('cli:'+j.request.provider,status==='succeeded',result?.usage);
    this.emit(j);
  }
  private pump() {
    if(this.closing)return;
    for(const j of this.items.values()){
      if(j.status!=='queued'||this.active.has(j.request.provider)||this.workspaces.has(j.cwd))continue;
      this.active.add(j.request.provider);this.workspaces.add(j.cwd);j.status='running';j.startedAt=new Date().toISOString();
      j.controller=new AbortController();this.emit(j);void this.run(j);
    }
  }
  private async run(j:Job) {
    const timeout=setTimeout(()=>{if(!j.cancellation){j.cancellation='timed_out';j.controller?.abort();}},1000*(j.request.timeout??this.config.maxJobSeconds));
    try{
      const result=await this.runner(j.request,this.config.cli[j.request.provider]!,j.cwd,j.controller!.signal);
      if(j.cancellation)this.finish(j,j.cancellation);else this.finish(j,'succeeded',result);
    }catch(error){this.finish(j,j.cancellation??'failed',undefined,j.cancellation?undefined:error instanceof Error?error.message:'CLI execution failed');}
    finally{clearTimeout(timeout);this.active.delete(j.request.provider);this.workspaces.delete(j.cwd);this.pump();}
  }
  stats(){return {queued:[...this.items.values()].filter(j=>j.status==='queued').length,running:this.active.size};}
  close(){this.closing=true;for(const j of this.items.values())if(!terminal(j.status))this.cancel(j.id);}
}
