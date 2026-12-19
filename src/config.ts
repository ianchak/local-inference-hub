import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { z } from 'zod';

const envName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/i);
const safeId = z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/);
const absolute = z.string().refine(isAbsolute, 'Use an absolute local path');
const cli = z.object({
  enabled: z.boolean().default(false),
  executable: absolute,
  prefixArgs: z.array(z.string()).max(10).default([]),
  authEnv: z.array(envName).max(5).default([]),
  models: z.array(safeId).default([]),
  defaultModel: safeId.optional(),
  allowWorkspaceWrite: z.boolean().default(false),
  dailyJobLimit: z.number().int().min(1).max(1000).default(20)
}).strict();
const model = z.object({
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
  allowedIps: z.array(z.string()).default([]),
  allowInsecureLanHttp: z.boolean().default(false),
  tls: z.object({ keyFile: absolute, certFile: absolute }).optional(),
  tokenEnv: envName.default('GATEWAY_TOKEN'),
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
  const local = ['127.0.0.1', '::1', 'localhost'].includes(c.host);
  if (!local && (!c.allowedIps.length || (!c.tls && !c.allowInsecureLanHttp))) {
    ctx.addIssue({code:'custom', message:'Non-loopback listeners require allowedIps and TLS (or explicit allowInsecureLanHttp).'});
  }
  for (const [provider, p] of Object.entries(c.cli)) {
    if (p?.defaultModel && !p.models.includes(p.defaultModel)) ctx.addIssue({code:'custom', message: provider + ' defaultModel must be allowlisted'});
    if (p?.authEnv.includes(c.tokenEnv)) ctx.addIssue({code:'custom', message:'Gateway token cannot be passed to CLI processes'});
    if (provider === 'claude' && p?.allowWorkspaceWrite) ctx.addIssue({code:'custom', message:'Claude workspace-write is not implemented'});
    if (p && /\.(cmd|bat|ps1)$/i.test(p.executable)) ctx.addIssue({code:'custom', message:'Use native executable or Node executable with a fixed JS entry; shell wrappers are not allowed'});
  }
  for (const m of Object.values(c.models)) {
    const u = new URL(m.baseUrl);
    if (u.username || u.password || u.search || u.hash) ctx.addIssue({code:'custom', message:'Model baseUrl must not include credentials, query or fragment'});
    if (m.apiKeyEnv === c.tokenEnv) ctx.addIssue({code:'custom', message:'Gateway token cannot be used as upstream key'});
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
  model: safeId.optional(),
  timeout: z.number().int().min(1).max(7200).optional()
}).strict();
export type JobRequest = z.infer<typeof jobSchema>;
