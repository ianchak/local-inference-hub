// Example data for the dashboard's picture on the documentation site (dashboard.screenshot.spec.ts). Everything here is
// made up: no real server, project, usage or price.
import type { z } from 'zod';
import type { dashboardSnapshot } from '../src/dashboard-contract.ts';

export const MOCK_NOW='2026-03-18T14:20:00.000Z';
const now=Date.parse(MOCK_NOW),MINUTE=60_000,DAY=86_400_000;
const ago=(minutes:number)=>new Date(now-minutes*MINUTE).toISOString();
type Snapshot=z.input<typeof dashboardSnapshot>;
type Aggregate=Snapshot['usage']['providers'][number]['daily'];
const aggregate=(requests:number,inputTokens:number,outputTokens:number,more:Partial<Aggregate>={}):Aggregate=>({requests,completed:requests-(more.failed??0)-(more.pending??0),failed:0,pending:0,inputTokens,outputTokens,
  cachedInputTokens:Math.round(inputTokens*0.6),reportedCostUsd:more.chargedUsd??0,chargedUsd:0,reservedUsd:0,unknown:0,rateLimited:0,...more});
type Policy=Snapshot['usage']['providers'][number]['policy'];
function provider(id:string,policy:Omit<Policy,'paused'>,daily:Aggregate,monthly:Aggregate):Snapshot['usage']['providers'][number]{
  const left=(limit:number|undefined,a:Aggregate)=>limit===undefined?null:Math.max(0,limit-a.chargedUsd-a.reservedUsd);
  return {id,policy:{...policy,paused:false},daily,monthly,overrun:{dailyUsd:null,monthlyUsd:null},
    remaining:{dailyRequests:policy.dailyRequests-daily.requests,monthlyRequests:policy.monthlyRequests-monthly.requests,dailyUsd:left(policy.dailyUsd,daily),monthlyUsd:left(policy.monthlyUsd,monthly)}};
}
const providers=[
  provider('codex',{billing:'subscription',dailyRequests:40,monthlyRequests:600},aggregate(14,182_400,21_300,{pending:1}),aggregate(231,3_120_000,402_000,{failed:3})),
  provider('claude',{billing:'subscription',dailyRequests:30,monthlyRequests:450},aggregate(9,96_100,18_700,{pending:1}),aggregate(164,1_940_000,377_000,{failed:2})),
  provider('local',{billing:'local',dailyRequests:1000,monthlyRequests:20_000},aggregate(212,418_000,96_500),aggregate(3841,7_630_000,1_720_000,{failed:6})),
  provider('openai-api',{billing:'metered',dailyRequests:100,monthlyRequests:1500,dailyUsd:3,monthlyUsd:40},aggregate(27,64_200,15_900,{chargedUsd:0.42,reservedUsd:0.05,pending:1}),aggregate(418,1_020_000,246_000,{chargedUsd:11.86,reservedUsd:0.05,failed:4}))
];
const perDay:Record<string,number[]>={codex:[9,14,11,0,3,17,21,15,12,18,2,4,19,14],claude:[7,8,12,1,0,11,14,10,9,13,3,1,12,9],local:[160,214,188,41,37,232,251,203,197,226,58,44,241,212],'openai-api':[21,30,26,4,6,33,38,29,24,35,7,5,31,27]};
const perRequest:Record<string,[number,number,number]>={codex:[13_000,1500,0],claude:[11_200,2100,0],local:[1970,455,0],'openai-api':[2400,590,0.0284]};
const rows:Snapshot['history']['rows']=Object.entries(perDay).flatMap(([id,days])=>days.map((requests,i)=>{
  const [input,output,cost]=perRequest[id]!;
  return {dayUtc:new Date(now-(13-i)*DAY).toISOString().slice(0,10),provider:id,requests,inputTokens:requests*input,outputTokens:requests*output,cachedInputTokens:0,chargedUsd:requests*cost,reportedCostUsd:requests*cost,reservedUsd:0,failed:0};
}));
const job=(n:number,providerId:string,project:string,status:Snapshot['jobs'][number]['status'],created:number,took?:number):Snapshot['jobs'][number]=>({
  id:['7c1e09b2','b84f3d61','2e97a5c0','f05b8e14','91d3c7aa','4ab6f290','c6e2187d','0d7f94e3'][n]+'-0000-4000-8000-00000000000'+n,provider:providerId,project,model:null,mode:'read-only',status,
  createdAt:ago(created),startedAt:status==='queued'?null:ago(created-0.05),finishedAt:took===undefined?null:ago(created-0.05-took),updatedAt:ago(took===undefined?0:created-0.05-took)});
const active=[job(0,'codex','backend','running',1.4),job(1,'claude','handbook','running',0.6),job(2,'codex','backend','queued',0.3)];
export const mockSnapshot:Snapshot={
  generatedAt:MOCK_NOW,
  usage:{dayUtc:MOCK_NOW.slice(0,10),monthUtc:MOCK_NOW.slice(0,7),providers,routes:[],note:'example data'},
  history:{days:31,rows},
  providers:[{id:'codex',route:'cli',budgetProvider:'codex',billing:'subscription',status:'configured',available:true,routeDailyRequestsRemaining:26,
      plan:{limits:[{name:'5 hours',usedPercent:22,resetsAt:ago(-134),stopsJobs:true},{name:'Week',usedPercent:41,resetsAt:ago(-3*24*60),stopsJobs:true}],stopsAt:100,paidBeyond:false,checkedAt:ago(3)}},
    {id:'claude',route:'cli',budgetProvider:'claude',billing:'subscription',status:'configured',available:true,routeDailyRequestsRemaining:21,models:['sonnet','opus'],defaultModel:null,
      plan:{limits:[{name:'Session',usedPercent:36,resetsAt:ago(-100),stopsJobs:true},{name:'Week',usedPercent:83,resetsAt:ago(-2*24*60-400),stopsJobs:true}],stopsAt:100,paidBeyond:false,checkedAt:ago(1)}},
    {id:'local-llm',route:'api',budgetProvider:'local',billing:'local',status:'configured',available:true,routeDailyRequestsRemaining:788},
    {id:'openai-api',route:'api',budgetProvider:'openai-api',billing:'metered',status:'configured',available:true,routeDailyRequestsRemaining:73}],
  activeJobs:active,
  jobs:[...active,job(3,'claude','handbook','succeeded',12,0.4),job(4,'codex','website','succeeded',26,1.8),job(5,'codex','backend','succeeded',41,2.6),job(6,'claude','website','failed',58,0.2),job(7,'codex','handbook','succeeded',73,1.1)],
  stats:{queued:1,running:2,inferenceRunning:1},
  connection:{server:'studio.example.test',port:22,account:'hub-worker',socket:'/var/lib/local-inference-hub/hub.sock',state:'connected',since:ago(2*24*60+252),startedAt:ago(6*24*60+31),reconnects:1,
    lastProblem:{reason:'the connection to the server was lost',at:ago(2*24*60+253)},updatedAt:ago(0.1)},
  healthy:true,closing:false
};
