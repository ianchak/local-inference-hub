export type Aggregate={requests:number;completed:number;failed:number;pending:number;inputTokens:number;outputTokens:number;cachedInputTokens:number;reportedCostUsd:number;chargedUsd:number;reservedUsd:number;unknown:number;rateLimited:number};
export type Policy={billing:'subscription'|'metered'|'local';paused:boolean;dailyRequests:number;monthlyRequests:number;dailyUsd?:number;monthlyUsd?:number};
export type Provider={id:string;policy:Policy;daily:Aggregate;monthly:Aggregate;overrun:{dailyUsd:number|null;monthlyUsd:number|null};remaining:{dailyRequests:number;monthlyRequests:number;dailyUsd:number|null;monthlyUsd:number|null}};
export type Route={id:string;route:'cli'|'api';budgetProvider:string;billing:Policy['billing'];status:string;available:boolean;routeDailyRequestsRemaining?:number;models?:string[];defaultModel?:string|null;plan?:Plan|null};
export type Plan={limits:{name:string;usedPercent:number;resetsAt:string|null;stopsJobs:boolean}[];stopsAt:number;paidBeyond:boolean;checkedAt:string};
export type Job={id:string;provider:string;project:string;model:string|null;mode:string;status:string;createdAt:string;startedAt:string|null;finishedAt:string|null;updatedAt:string};
export type HistoryRow={dayUtc:string;provider:string;requests:number;inputTokens:number;outputTokens:number;cachedInputTokens:number;chargedUsd:number;reportedCostUsd:number;reservedUsd:number;failed:number};
export type Connection={server:string;port:number;account:string;socket:string;state:'connecting'|'connected'|'disconnected'|'stopped';since:string|null;startedAt:string|null;reconnects:number;lastProblem:{reason:string;at:string}|null;updatedAt:string|null};
export type Snapshot={generatedAt:string;connection?:Connection|null;usage:{dayUtc:string;monthUtc:string;providers:Provider[];routes:{route:string;provider:string;daily:Aggregate;monthly:Aggregate}[];note:string};history:{days:number;rows:HistoryRow[]};providers:Route[];jobs:Job[];activeJobs:Job[];stats:{queued:number;running:number;inferenceRunning:number};healthy:boolean;closing:boolean};
// Both are null when the dashboard has no password: there is no sign-in then.
export type Session={csrf:string|null;expiresAt:string|null};
export type Period='daily'|'monthly';
