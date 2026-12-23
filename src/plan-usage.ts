import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import type { Writable } from 'node:stream';
import { z } from 'zod';
import { childEnv, terminate } from './cli.ts';
import type { CliConfig, Provider } from './config.ts';
import { isReached, planUsage, stop, type PlanUsage } from './plan-limits.ts';

// How much of a plan is used, as the provider's own CLI reports it: Claude Code with its /usage command, Codex
// through its app server. No model runs for this, and it does not count against the plan. The answers also name the
// account and describe the sessions on this computer: only the limits leave this file.
export type UsageProbe=(provider:Provider,config:CliConfig)=>Promise<PlanUsage|undefined>;

const scope=z.object({display_name:z.string()}).nullish();
const claudeReport=z.object({rate_limits:z.object({
  limits:z.array(z.object({kind:z.string(),percent:z.number(),resets_at:z.string().nullable(),scope:z.object({model:scope,surface:scope}).nullish()})).nullable(),
  extra_usage:z.object({is_enabled:z.boolean()}).nullish()
}).nullable()});
const iso=(at:string|number|null|undefined)=>{const time=at==null?NaN:new Date(at).getTime();return Number.isNaN(time)?null:new Date(time).toISOString();};
const named=(kind:string)=>{const words=kind.replaceAll('_',' ');return (words.charAt(0).toUpperCase()+words.slice(1)).slice(0,60);};
/** One line of Claude Code's stream; undefined unless it carries the report. */
export function claudeUsage(line:string,now=Date.now()):PlanUsage|undefined{
  if(!line.includes('"usage_report"'))return;
  const limits=claudeReport.parse(JSON.parse(line).usage_report).rate_limits;
  if(!limits?.limits)return;
  return planUsage.parse({...stop(limits.extra_usage?.is_enabled??false),checkedAt:iso(now),limits:limits.limits.map(l=>{
    const only=l.scope?.model?.display_name??l.scope?.surface?.display_name;
    return {name:(l.kind==='session'?'Session':l.kind==='weekly_all'?'Week':only?'Week ('+only.slice(0,40)+')':named(l.kind)),usedPercent:l.percent,resetsAt:iso(l.resets_at),stopsJobs:!only};
  })});
}

const window=z.object({usedPercent:z.number(),windowDurationMins:z.number().nullish(),resetsAt:z.number().nullish()}).nullish();
const codexAnswer=z.object({ordinaryUsageAllowed:z.boolean().nullish(),rateLimits:z.object({primary:window,secondary:window,
  credits:z.object({hasCredits:z.boolean(),unlimited:z.boolean().nullish()}).nullish(),rateLimitReachedType:z.string().nullish()})});
const count=(n:number,unit:string)=>n+' '+unit+(n===1?'':'s');
const span=(minutes:number|null|undefined)=>!minutes?'Plan':minutes===10_080?'Week':minutes%1440===0?count(minutes/1440,'day'):count(Math.round(minutes/60),'hour');
/** The result of account/rateLimits/read. */
export function codexUsage(result:unknown,now=Date.now()):PlanUsage{
  const {ordinaryUsageAllowed,rateLimits:r}=codexAnswer.parse(result);
  const usage:PlanUsage={...stop(!!(r.credits?.hasCredits||r.credits?.unlimited)),checkedAt:iso(now)!,limits:[r.primary,r.secondary].flatMap(w=>w?[{
    // Seconds since 1970, or milliseconds as its documentation says.
    name:span(w.windowDurationMins),usedPercent:w.usedPercent,resetsAt:iso(w.resetsAt==null?null:w.resetsAt>1e12?w.resetsAt:w.resetsAt*1000),stopsJobs:true}]:[])};
  // Codex can also say no without a window that is full.
  if((ordinaryUsageAllowed===false||r.rateLimitReachedType)&&!isReached(usage,now))usage.limits.push({name:'Plan',usedPercent:100,resetsAt:null,stopsJobs:true});
  return planUsage.parse(usage);
}

/** Runs a CLI until one of its lines is the answer. Undefined when it gives none in time. */
function ask<T>(config:CliConfig,args:string[],timeout:number,first:string,answer:(line:string,stdin:Writable)=>T|undefined,close:boolean){
  return new Promise<T|undefined>(done=>{
    let found:T|undefined;
    try{
      const child=spawn(config.executable,[...config.prefixArgs,...args],{cwd:tmpdir(),env:childEnv(config),shell:false,windowsHide:true,detached:process.platform!=='win32',stdio:['pipe','pipe','ignore']});
      const timer=setTimeout(()=>void terminate(child),timeout);
      child.stdin.on('error',()=>{});
      child.once('error',()=>{clearTimeout(timer);done(undefined);});
      child.once('close',()=>{clearTimeout(timer);done(found);});
      createInterface({input:child.stdout}).on('line',line=>{
        if(found!==undefined)return;
        try{found=answer(line,child.stdin);}catch{/* not a line for us */}
        if(found!==undefined)child.stdin.end();
      });
      if(close)child.stdin.end(first);else child.stdin.write(first);
    }catch{done(undefined);}
  });
}
const message=(m:object)=>JSON.stringify(m)+'\n';
export const probeUsage:UsageProbe=(provider,config)=>provider==='claude'
  // The same locked-down start as for a job, with a command that Claude Code answers itself.
  ?ask(config,['--safe-mode','--restricted','--settings','{"disableAllHooks":true}','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--no-session-persistence','--tools','','--disallowedTools','mcp__*','--max-turns','1','--verbose','--output-format','stream-json','-p'],30_000,'/usage',line=>claudeUsage(line),true)
  :ask(config,['app-server'],15_000,message({id:1,method:'initialize',params:{clientInfo:{name:'local-inference-hub',title:'Local Inference Hub',version:'1'}}}),(line,stdin)=>{
    const m=JSON.parse(line);
    if(m.error)stdin.end(); // signed out, or a Codex that does not know this
    else if(m.id===1)stdin.write(message({method:'initialized'})+message({id:2,method:'account/rateLimits/read',params:null}));
    else if(m.id===2)return codexUsage(m.result);
  },false);
