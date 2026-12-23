import { z } from 'zod';

// How full a subscription's plan is. The dashboard reads this too, so it needs nothing else of the worker.
export const planUsage=z.object({
  limits:z.array(z.object({
    name:z.string().min(1).max(60),usedPercent:z.number().min(0).max(1000),resetsAt:z.iso.datetime().nullable(),
    // A limit of one model only does not stop jobs, which use the CLI's default model.
    stopsJobs:z.boolean()
  })).max(20),
  // Jobs stop at this share of a limit. It is below 100 where the provider would go on and charge for it (paidBeyond):
  // the numbers are rounded and a little old.
  stopsAt:z.number().min(1).max(100),paidBeyond:z.boolean(),checkedAt:z.iso.datetime()
});
export type PlanUsage=z.infer<typeof planUsage>;

export const stop=(paidBeyond:boolean)=>({stopsAt:paidBeyond?95:100,paidBeyond});
export const isReached=(u:PlanUsage,now=Date.now())=>u.limits.some(l=>l.stopsJobs&&l.usedPercent>=u.stopsAt&&(l.resetsAt===null||Date.parse(l.resetsAt)>now));
