import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { CliConfig, JobRequest } from './config.ts';

export type Result = { text: string; usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number } };
export type Runner = (request: JobRequest, config: CliConfig, cwd: string, signal: AbortSignal) => Promise<Result>;

export function invocation(req: JobRequest, config: CliConfig) {
  const model = req.model ?? config.defaultModel;
  const args = req.provider === 'codex'
    ? ['--ignore-user-config', 'exec', '--json', '--ephemeral', '--sandbox', req.mode, '--skip-git-repo-check', ...(model ? ['--model', model] : []), '-']
    : ['--bare', '--restricted', '--tools', '', '--disallowedTools', 'mcp__*', '--output-format', 'json', '-p', ...(model ? ['--model', model] : [])];
  return { executable: config.executable, args: [...config.prefixArgs, ...args] };
}

function childEnv(config: CliConfig) {
  const standard = ['PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','USERPROFILE','HOME','HOMEDRIVE','HOMEPATH','APPDATA','LOCALAPPDATA','TEMP','TMP','LANG','LC_ALL','PROGRAMDATA','PROGRAMFILES','PROGRAMFILES(X86)','NUMBER_OF_PROCESSORS','OS','USERNAME','USER','SHELL','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','CODEX_HOME','CLAUDE_CONFIG_DIR'];
  const allowed = new Set([...standard, ...config.authEnv].map(s=>s.toUpperCase()));
  return Object.fromEntries(Object.entries(process.env).filter(([k,v])=>allowed.has(k.toUpperCase()) && v !== undefined));
}

function terminate(child: ChildProcess) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    // Use fixed executable/arguments; never interpolate prompts into a shell.
    const killer = spawn(join(process.env.SystemRoot ?? 'C:\\Windows','System32','taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {windowsHide:true, stdio:'ignore', shell:false});
    killer.on('error', () => child.kill());
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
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
      usage = {inputTokens:event.usage?.input_tokens, outputTokens:event.usage?.output_tokens};
    }
  }
  if (!completed || !text) throw new Error('Codex did not return a completed answer');
  return {text, usage};
}
export function parseClaude(stdout: string): Result {
  const event = JSON.parse(stdout);
  if (event.is_error || event.subtype !== 'success' || typeof event.result !== 'string') throw new Error('Claude did not return a successful answer');
  return {text:event.result, usage:{inputTokens:event.usage?.input_tokens, outputTokens:event.usage?.output_tokens, costUsd:event.total_cost_usd}};
}

export const runCli: Runner = (req, config, cwd, signal) => new Promise((resolve,reject) => {
  if (signal.aborted) { reject(new Error('Cancelled')); return; }
  const {executable,args} = invocation(req,config);
  let stdout = '', bytes = 0, problem: Error | undefined;
  const decode = new StringDecoder('utf8');
  const child = spawn(executable, args, {cwd, env:childEnv(config), shell:false, windowsHide:true, detached:process.platform !== 'win32', stdio:['pipe','pipe','pipe']});
  const abort = () => { problem = new Error('Cancelled or timed out'); terminate(child); };
  signal.addEventListener('abort',abort,{once:true});
  if (signal.aborted) abort();
  child.stdout.on('data',(buf:Buffer)=>{
    bytes += buf.length;
    if (bytes > 8*1024*1024) { problem = new Error('CLI output exceeded limit'); terminate(child); return; }
    stdout += decode.write(buf);
  });
  // Drain stderr, but do not expose potentially sensitive diagnostics to clients.
  child.stderr.resume();
  child.stdin.on('error',()=>{});
  child.once('error',()=>{signal.removeEventListener('abort',abort);reject(new Error('CLI launch failed; check executable and worker account'));});
  child.once('close',(code)=>{
    signal.removeEventListener('abort',abort);
    if (problem) {reject(problem);return;}
    if (code !== 0) {reject(new Error('CLI returned a nonzero exit status; check authentication and quota'));return;}
    try { resolve((req.provider==='codex'?parseCodex:parseClaude)(stdout+decode.end())); }
    catch { reject(new Error('CLI response could not be parsed or provider reported failure')); }
  });
  child.stdin.end(req.task,'utf8');
});
