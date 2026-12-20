import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { UsageReport } from './usage.ts';
import type { CliConfig, JobRequest } from './config.ts';

export type Result = { text: string; usage?: UsageReport };
export class CliFailure extends Error {
  readonly usage?:UsageReport;
  constructor(message:string,usage?:UsageReport){super(message);this.usage=usage;}
}
export class CliTerminationUncertain extends Error {
  constructor(){super('CLI termination could not be confirmed');}
}
export type Runner = (request: JobRequest, config: CliConfig, cwd: string, signal: AbortSignal) => Promise<Result>;

export function invocation(req: JobRequest, config: CliConfig) {
  const model = req.model ?? config.defaultModel;
  // Bare mode deliberately ignores subscription sign-in. Safe mode retains authentication.
  const apiBilled = config.authEnv.includes('ANTHROPIC_API_KEY');
  const args = req.provider === 'codex'
    ? ['--ignore-user-config', 'exec', '--json', '--ephemeral', '--sandbox', req.mode, '--skip-git-repo-check', ...(model ? ['--model', model] : []), '-']
    : [apiBilled ? '--bare' : '--safe-mode', '--restricted', '--settings', '{"disableAllHooks":true}', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--no-session-persistence', '--tools', '', '--disallowedTools', 'mcp__*', '--max-turns', '1', ...(apiBilled&&config.reservationUsd?['--max-budget-usd', String(config.reservationUsd)]:[]), '--output-format', 'json', '-p', ...(model ? ['--model', model] : [])];
  return { executable: config.executable, args: [...config.prefixArgs, ...args] };
}

function childEnv(config: CliConfig) {
  const standard = ['PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','USERPROFILE','HOME','HOMEDRIVE','HOMEPATH','APPDATA','LOCALAPPDATA','TEMP','TMP','LANG','LC_ALL','PROGRAMDATA','PROGRAMFILES','PROGRAMFILES(X86)','NUMBER_OF_PROCESSORS','OS','USERNAME','USER','SHELL','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','CODEX_HOME','CLAUDE_CONFIG_DIR'];
  const allowed = new Set([...standard, ...config.authEnv].map(s=>s.toUpperCase()));
  return Object.fromEntries(Object.entries(process.env).filter(([k,v])=>allowed.has(k.toUpperCase()) && v !== undefined));
}

async function terminate(child: ChildProcess):Promise<boolean> {
  if (!child.pid) return false;
  const fallback=()=>{try{child.kill('SIGKILL');}catch{/* uncertain termination */}};
  if (process.platform === 'win32') {
    // A taskkill failure may leave descendants even when a root-only kill
    // succeeds. Report uncertainty rather than releasing the workspace lock.
    return new Promise<boolean>(resolve=>{
      try{
        const killer = spawn(join(process.env.SystemRoot ?? 'C:\\Windows','System32','taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {windowsHide:true, stdio:'ignore', shell:false});
        killer.unref();
        killer.once('error',()=>{fallback();resolve(false);});
        killer.once('exit',code=>{if(code!==0)fallback();resolve(code===0);});
      }catch{fallback();resolve(false);}
    });
  }
  try{process.kill(-child.pid,'SIGKILL');return true;}
  catch{fallback();return false;}
}

export function parseCodex(stdout: string): Result {
  let text = '', usage: Result['usage'], completed = false;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const event = JSON.parse(line);
    if (event.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') text = event.item.text;
    if (event.type === 'turn.failed' || event.type === 'error') throw new Error('Codex reported an unsuccessful turn');
    if (event.type === 'turn.completed') {
      completed = true;
      usage = {inputTokens:event.usage?.input_tokens, outputTokens:event.usage?.output_tokens, ...(typeof event.usage?.cached_input_tokens==='number'?{cachedInputTokens:event.usage.cached_input_tokens}:{})};
    }
  }
  if (!completed || !text) throw new Error('Codex did not return a completed answer');
  return {text, usage};
}
export function parseClaude(stdout: string): Result {
  const event = JSON.parse(stdout);
  const u=event.usage;
  const usage:UsageReport={inputTokens:typeof u?.input_tokens==='number'?u.input_tokens+(u.cache_creation_input_tokens??0)+(u.cache_read_input_tokens??0):undefined,cachedInputTokens:u?.cache_read_input_tokens,outputTokens:u?.output_tokens,costUsd:event.total_cost_usd};
  if (event.is_error || event.subtype !== 'success' || typeof event.result !== 'string') throw new CliFailure('Claude did not return a successful answer',usage);
  return {text:event.result, usage};
}

export const runCli: Runner = (req, config, cwd, signal) => new Promise((resolve,reject) => {
  if (signal.aborted) { reject(new Error('Cancelled')); return; }
  const {executable,args} = invocation(req,config);
  let stdout = '', bytes = 0, problem: Error | undefined;
  let terminating=false,killDeadline:NodeJS.Timeout|undefined,killConfirmation:Promise<boolean>|undefined;
  const stop=()=>{
    if(terminating)return;
    terminating=true;
    // A descendant can inherit the pipes, or the OS may refuse a tree kill.
    // Do not wait forever, and never treat an unconfirmed termination as safe.
    killDeadline=setTimeout(()=>{
      signal.removeEventListener('abort',abort);
      reject(new CliTerminationUncertain());
      child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();child.unref();
    },8000);
    killConfirmation=terminate(child).catch(()=>false);
  };
  const decode = new StringDecoder('utf8');
  const child = spawn(executable, args, {cwd, env:childEnv(config), shell:false, windowsHide:true, detached:process.platform !== 'win32', stdio:['pipe','pipe','pipe']});
  const abort = () => { problem = new Error('Cancelled or timed out'); stop(); };
  signal.addEventListener('abort',abort,{once:true});
  if (signal.aborted) abort();
  child.stdout.on('data',(buf:Buffer)=>{
    bytes += buf.length;
    if (bytes > 8*1024*1024) { problem = new Error('CLI output exceeded limit'); stop(); return; }
    stdout += decode.write(buf);
  });
  // Drain stderr, but do not expose potentially sensitive diagnostics to clients.
  child.stderr.resume();
  child.stdin.on('error',()=>{});
  child.once('error',()=>{clearTimeout(killDeadline);signal.removeEventListener('abort',abort);reject(new Error('CLI launch failed; check executable and worker account'));});
  child.once('close',async(code)=>{
    signal.removeEventListener('abort',abort);
    if(terminating){const confirmed=await killConfirmation;clearTimeout(killDeadline);reject(confirmed?problem??new Error('CLI stopped'):new CliTerminationUncertain());return;}
    clearTimeout(killDeadline);
    if (problem) {reject(problem);return;}
    try {
      const result=(req.provider==='codex'?parseCodex:parseClaude)(stdout+decode.end());
      if(code!==0)throw new CliFailure('CLI returned a nonzero exit status',result.usage);
      resolve(result);
    } catch(e) { reject(e instanceof CliFailure?e:new CliFailure('CLI response could not be parsed or provider reported failure')); }
  });
  child.stdin.end(req.task,'utf8');
});
