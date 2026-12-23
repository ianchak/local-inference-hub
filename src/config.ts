import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { isIP } from 'node:net';
import { z } from 'zod';

const money=z.number().finite().min(0).max(1_000_000);
const positiveMoney=money.refine(n=>n>0,'Must be positive');
const count=z.number().int().min(0).max(10_000_000);
export const budgetLimits=z.object({
  paused:z.boolean().default(false),
  dailyRequests:count,
  monthlyRequests:count,
  dailyUsd:money.optional(),
  monthlyUsd:money.optional()
}).strict();
export const budgetPolicy=budgetLimits.extend({billing:z.enum(['subscription','metered','local'])}).superRefine((p,ctx)=>{
  if(p.billing==='metered' && p.monthlyUsd===undefined)ctx.addIssue({code:'custom',message:'Metered providers require a monthly dollar budget'});
  if(p.billing!=='metered' && (p.dailyUsd!==undefined||p.monthlyUsd!==undefined))ctx.addIssue({code:'custom',message:'Subscription/local routes require request limits, not dollar ceilings'});
});
export type BudgetPolicy=z.infer<typeof budgetPolicy>;
export const pricingSchema=z.object({inputUsdPerMillion:money,outputUsdPerMillion:money}).strict();
const envName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/i);
const safeId = z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/).refine(id=>id!=='.'&&id!=='..','Path-reserved identifiers are not allowed');
const absolute = z.string().refine(isAbsolute, 'Use an absolute local path');
const modelId=safeId.refine(id=>!id.startsWith('-'),'CLI model identifiers cannot begin with a flag');
export function normalizeIp(address:string){
  if(isIP(address)===4)return address;
  if(isIP(address)!==6||address.includes('%'))return undefined;
  const ip=new URL('http://['+address+']/').hostname.slice(1,-1);
  const mapped=/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
  if(mapped){const hi=parseInt(mapped[1],16),lo=parseInt(mapped[2],16);return [hi>>8,hi&255,lo>>8,lo&255].join('.');}
  return ip;
}
const allowedIp=z.string().refine(address=>normalizeIp(address)!==undefined,'Use a literal IPv4/IPv6 address, not a DNS name or CIDR').transform(address=>normalizeIp(address)!);
const cli = z.object({
  enabled: z.boolean().default(false),
  budgetProvider:safeId.optional(),
  reservationUsd:positiveMoney.optional(),
  executable: absolute,
  prefixArgs: z.array(z.string()).max(10).default([]),
  authEnv: z.array(envName).max(5).default([]),
  models: z.array(modelId).default([]),
  defaultModel: modelId.optional(),
  allowWorkspaceWrite: z.boolean().default(false),
  // Codex without its file, command, web and app tools (Claude jobs never have any).
  answerOnly: z.boolean().default(false),
  dailyJobLimit: z.number().int().min(1).max(1000).default(20)
}).strict();
const model = z.object({
  budgetProvider:safeId.optional(),
  pricing:pricingSchema.optional(),
  reservationUsd:money.default(0),
  maxInputBytes:z.number().int().min(1024).max(1024*1024).default(100000),
  requestStreamUsage:z.boolean().default(true),
  baseUrl: z.url().refine(v => /^https?:\/\//i.test(v)),
  upstreamModel: z.string().min(1),
  apiKeyEnv: envName.optional(),
  tokenField: z.enum(['max_tokens', 'max_completion_tokens']).default('max_tokens'),
  maxOutputTokens: z.number().int().min(1).max(65536).default(4096),
  dailyRequestLimit: z.number().int().min(1).max(100000).default(200),
  enabled: z.boolean().default(false)
}).strict();
export const configSchema = z.object({
  host: z.string().default('127.0.0.1'),
  port: z.number().int().min(1).max(65535).default(8787),
  allowedIps: z.array(allowedIp).default([]),
  allowInsecureLanHttp: z.boolean().default(false),
  tls: z.object({ keyFile: absolute, certFile: absolute }).optional(),
  tokenEnv: envName.refine(n=>/^GATEWAY_/i.test(n)).default('GATEWAY_TOKEN'),
  adminTokenEnv: envName.refine(n=>/^GATEWAY_/i.test(n)).default('GATEWAY_ADMIN_TOKEN'),
  dashboardTokenEnv: envName.refine(n=>/^GATEWAY_/i.test(n)).default('GATEWAY_DASHBOARD_TOKEN'),
  databasePath:z.string().min(1).refine(p=>p!==':memory:', 'Production requires a durable SQLite database').default('data/gateway.sqlite'),
  requireIdempotencyForWrites:z.boolean().default(true),
  budgets:z.record(safeId,budgetPolicy).default({}),
  historyRetentionDays:z.number().int().min(62).max(3650).default(365),
  jobRetentionDays:z.number().int().min(1).max(365).default(14),
  maxQueueWaitSeconds:z.number().int().min(1).max(86400).default(1800),
  maxQueued: z.number().int().min(1).max(500).default(20),
  maxRetained: z.number().int().min(10).max(5000).default(200),
  maxInferenceConcurrent: z.number().int().min(1).max(50).default(4),
  requestsPerMinute: z.number().int().min(1).max(10000).default(120),
  maxJobSeconds: z.number().int().min(1).max(7200).default(900),
  inferenceTimeoutSeconds: z.number().int().min(1).max(900).default(120),
  workspaces: z.record(safeId, absolute).default({}),
  cli: z.object({ codex: cli.optional(), claude: cli.optional() }).default({}),
  models: z.record(safeId, model).default({})
}).strict().superRefine((c, ctx) => {
  const issue=(message:string)=>ctx.addIssue({code:'custom',message});
  if(c.adminTokenEnv.toUpperCase()===c.tokenEnv.toUpperCase())issue('Admin and worker token names must differ');
  const secretNames=[c.tokenEnv,c.adminTokenEnv,c.dashboardTokenEnv].map(s=>s.toUpperCase());
  if(new Set(secretNames).size!==3)issue('Dashboard, admin and worker token names must differ');
  const local = ['127.0.0.1', '::1', 'localhost'].includes(c.host);
  if (!local && (!c.allowedIps.length || (!c.tls && !c.allowInsecureLanHttp))) {
    ctx.addIssue({code:'custom', message:'Non-loopback listeners require allowedIps and TLS (or explicit allowInsecureLanHttp).'});
  }
  for (const [provider, p] of Object.entries(c.cli)) {
    if (p?.defaultModel && !p.models.includes(p.defaultModel)) ctx.addIssue({code:'custom', message: provider + ' defaultModel must be allowlisted'});
    if (p?.authEnv.some(n=>secretNames.includes(n.toUpperCase()))) ctx.addIssue({code:'custom', message:'Gateway token cannot be passed to CLI processes'});
    if(p?.enabled){
      const id=p.budgetProvider??provider;
      const b=Object.hasOwn(c.budgets,id)?c.budgets[id]:undefined;
      if(!b)issue(provider+' requires a configured budget provider');
      else if(b.billing==='metered' && (provider!=='claude'||p.reservationUsd===undefined))issue('Metered CLI requires Claude with a positive reservationUsd; use direct API for metered Codex');
      else if(b.billing==='local')issue('CLI routes require subscription or metered billing');
      if(b?.billing==='metered'&&!p.authEnv.includes('ANTHROPIC_API_KEY'))issue('Metered Claude requires explicitly configured ANTHROPIC_API_KEY');
      if(b?.billing==='subscription'&&p.authEnv.length)issue('Subscription CLI uses its own official login, not credential environment overrides');
      if(b?.billing==='metered'&&p.authEnv.some(n=>n!=='ANTHROPIC_API_KEY'))issue('Metered Claude only accepts ANTHROPIC_API_KEY in authEnv');
    }
    if (p?.answerOnly && p.allowWorkspaceWrite) ctx.addIssue({code:'custom', message: provider + ' cannot be answer-only and write to a workspace'});
    if (provider === 'claude' && p?.allowWorkspaceWrite) ctx.addIssue({code:'custom', message:'Claude workspace-write is not implemented'});
    if (p && /\.(cmd|bat|ps1)$/i.test(p.executable)) ctx.addIssue({code:'custom', message:'Use native executable or Node executable with a fixed JS entry; shell wrappers are not allowed'});
  }
  for (const m of Object.values(c.models)) {
    const u = new URL(m.baseUrl);
    if (u.username || u.password || u.search || u.hash) ctx.addIssue({code:'custom', message:'Model baseUrl must not include credentials, query or fragment'});
    if(m.enabled){
      const b=m.budgetProvider&&Object.hasOwn(c.budgets,m.budgetProvider)?c.budgets[m.budgetProvider]:undefined;
      if(!b)issue('Every enabled API model requires an explicit budgetProvider');
      else if(b.billing==='subscription')issue('API model cannot use a subscription budget');
      else if(b.billing==='metered' && (!m.pricing||m.pricing.inputUsdPerMillion+m.pricing.outputUsdPerMillion<=0||!m.apiKeyEnv||u.protocol!=='https:'))issue('Metered inference requires pricing, API key and HTTPS upstream');
      else if(b.billing==='local' && (m.apiKeyEnv||!(u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname))))issue('Local zero-cost models must use a loopback HTTP upstream');
    }
    if (m.apiKeyEnv && secretNames.includes(m.apiKeyEnv.toUpperCase())) ctx.addIssue({code:'custom', message:'Gateway token cannot be used as upstream key'});
  }
});
export type Config = z.infer<typeof configSchema>;
export type Provider = 'codex' | 'claude';
export type CliConfig = z.infer<typeof cli>;
export function loadConfig(path = process.env.GATEWAY_CONFIG ?? 'gateway.config.json'): Config {
  return configSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}
export const jobSchema = z.object({
  provider: z.enum(['codex', 'claude']),
  task: z.string().trim().min(1).max(100_000),
  project: safeId,
  mode: z.enum(['read-only', 'workspace-write']).default('read-only'),
  model: modelId.optional(),
  timeout: z.number().int().min(1).max(7200).optional()
}).strict();
export type JobRequest = z.infer<typeof jobSchema>;
