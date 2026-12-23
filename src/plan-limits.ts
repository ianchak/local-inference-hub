import { z } from 'zod';

// How full a subscription's plan is. The dashboard reads this too, so it needs nothing else of the worker.
export const planUsage=z.object({
  limits:z.array(z.object({
    name:z.string().min(1).max(60),usedPercent:z.number().min(0).max(1000),resetsAt:z.iso.datetime().nullable(),
    // A limit of one model only does not stop jobs, which use the CLI's default model.
    stopsJobs:z.boolean()
  })).max(20),
  // The provider would go on after the limit and charge for it.
  paidBeyond:z.boolean(),checkedAt:z.iso.datetime()
});
export type PlanUsage=z.infer<typeof planUsage>;

/** The share at which jobs stop. It is lower where going on costs money: the numbers are rounded and a little old. */
export const stopsAt=(u:PlanUsage)=>u.paidBeyond?95:100;
export const isReached=(u:PlanUsage,now=Date.now())=>u.limits.some(l=>l.stopsJobs&&l.usedPercent>=stopsAt(u)&&(l.resetsAt===null||Date.parse(l.resetsAt)>now));
