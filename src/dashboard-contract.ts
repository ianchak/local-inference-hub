import { z } from 'zod';
import { budgetPolicy } from './config.ts';
import { connectionStatus } from './connection-status.ts';
import { planUsage } from './plan-limits.ts';

const nonnegative=z.number().finite().nonnegative();
const count=nonnegative.int();
const id=z.string().min(1).max(80);
const date=z.iso.date();
const time=z.iso.datetime();
const aggregate=z.object({
  requests:count,completed:count,failed:count,pending:count,inputTokens:count,outputTokens:count,cachedInputTokens:count,
  reportedCostUsd:nonnegative,chargedUsd:nonnegative,reservedUsd:nonnegative,unknown:count,rateLimited:count
});
const amounts=z.object({dailyUsd:nonnegative.nullable(),monthlyUsd:nonnegative.nullable()});
const provider=z.object({id,policy:budgetPolicy,daily:aggregate,monthly:aggregate,overrun:amounts,
  remaining:amounts.extend({dailyRequests:count,monthlyRequests:count})});
const route=z.object({id,route:z.enum(['cli','api']),budgetProvider:id,billing:z.enum(['local','metered','subscription']),
  status:z.string(),available:z.boolean(),routeDailyRequestsRemaining:count.optional(),
  // The models a job may ask a CLI for; absent from an older worker.
  models:z.array(z.string()).optional(),defaultModel:z.string().nullable().optional(),
  // How full the plan of a subscription CLI is; null while unknown, absent from an older worker.
  plan:planUsage.nullable().optional()});
const job=z.object({id:z.string().min(1).max(128),provider:z.string(),project:z.string(),model:z.string().nullable(),mode:z.string(),
  status:z.enum(['queued','running','succeeded','failed','cancelled','timed_out','interrupted']),createdAt:time,startedAt:time.nullable(),finishedAt:time.nullable(),updatedAt:time});
const history=z.object({dayUtc:date,provider:id,requests:count,inputTokens:count,outputTokens:count,cachedInputTokens:count,chargedUsd:nonnegative,reportedCostUsd:nonnegative,reservedUsd:nonnegative,failed:count});
export const dashboardSnapshot=z.object({
  generatedAt:time,usage:z.object({dayUtc:date,monthUtc:z.string().regex(/^\d{4}-\d{2}$/),providers:z.array(provider),routes:z.array(z.object({route:z.string(),provider:id,daily:aggregate,monthly:aggregate})),note:z.string()}),
  history:z.object({days:count,rows:z.array(history)}),providers:z.array(route),jobs:z.array(job),activeJobs:z.array(job),
  stats:z.object({queued:count,running:count,inferenceRunning:count}),
  // Null when no server is set up, and absent from a worker that does not know the connection yet.
  connection:connectionStatus.nullable().optional(),healthy:z.boolean(),closing:z.boolean()
});
