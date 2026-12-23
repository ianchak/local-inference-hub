import Fastify, {LogController,type FastifyInstance} from 'fastify';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { z } from 'zod';
import { type Config, type BudgetPolicy, type Provider, jobSchema, budgetLimits, budgetPolicy, normalizeIp } from './config.ts';
import { readConnection, type ConnectionStatus } from './connection-status.ts';
import { type Runner } from './cli.ts';
import { Jobs } from './jobs.ts';
import { CliStatus, type SignInProbe } from './cli-status.ts';
import { type UsageProbe } from './plan-usage.ts';
import { HttpError } from './errors.ts';
import { Usage, type UsageReport } from './usage.ts';
import { parseUsage, estimateCost, quote, SseUsage } from './inference.ts';

const digest=(s:string)=>createHash('sha256').update(s).digest();
const chatSchema=z.object({
  model:z.string().min(1),messages:z.array(z.object({role:z.string()}).passthrough()).min(1).max(2000),
  stream:z.boolean().default(false),max_tokens:z.number().int().positive().optional(),max_completion_tokens:z.number().int().positive().optional(),
  temperature:z.number().min(0).max(2).optional(),top_p:z.number().min(0).max(1).optional(),
  tools:z.array(z.unknown()).optional(),tool_choice:z.unknown().optional(),parallel_tool_calls:z.boolean().optional(),
  response_format:z.unknown().optional(),stream_options:z.unknown().optional(),stop:z.union([z.string(),z.array(z.string())]).optional(),
  reasoning_effort:z.string().optional(),seed:z.number().int().optional(),frequency_penalty:z.number().optional(),presence_penalty:z.number().optional()
}).strict();
const err=(status:number,message:string)=>new HttpError(status,message);
function take<T>(parsed:z.ZodSafeParseResult<T>):T {if(!parsed.success)throw err(400,'Invalid request: '+parsed.error.issues.map(i=>i.path.join('.')+': '+i.message).join('; '));return parsed.data;}
export async function makeServer(config:Config,opts:{token?:string;runner?:Runner;fetcher?:typeof fetch;logger?:boolean;adminToken?:string;databasePath?:string;dashboardToken?:string;connection?:()=>ConnectionStatus|null;signIn?:SignInProbe;planUsage?:UsageProbe}={}):Promise<FastifyInstance>{
  const token=opts.token??process.env[config.tokenEnv];
  if(!token || token.length<32)throw new Error('Provide a gateway bearer token of at least 32 characters');
  const adminToken=opts.adminToken??process.env[config.adminTokenEnv];
  if(adminToken&&(adminToken.length<32||adminToken===token))throw new Error('Admin token must be distinct and at least 32 characters');
  const dashboardToken=opts.dashboardToken??process.env[config.dashboardTokenEnv];
  if(dashboardToken&&(dashboardToken.length<32||dashboardToken===token||dashboardToken===adminToken))throw new Error('Dashboard token must be distinct and at least 32 characters');
  const dashboardExpected=dashboardToken?digest('Bearer '+dashboardToken):undefined;
  const connection=opts.connection??(()=>readConnection(process.cwd()));
  const app=Fastify({logger:opts.logger===false?false:{redact:['req.headers.authorization','headers.authorization','authorization']},logController:new LogController({disableRequestLogging:true}),bodyLimit:1024*1024,requestTimeout:30000,
    ...(config.tls?{https:{key:readFileSync(config.tls.keyFile),cert:readFileSync(config.tls.certFile)}}:{})});
  // Bound unauthenticated slow headers and idle connection pressure without
  // imposing a socket idle timeout on legitimate long-running SSE responses.
  app.server.headersTimeout=10_000;
  app.server.maxConnections=256;
  // A replaced runner has no CLI whose sign-in could be asked.
  const cliStatus=new CliStatus(config,opts.signIn??(opts.runner?async()=>undefined:undefined),opts.planUsage??(opts.runner?async()=>undefined:undefined));
  const usage=new Usage(config,opts.databasePath),jobs=new Jobs(config,usage,opts.runner,cliStatus);
  const maintain=()=>{try{usage.maintain();}catch{app.log.error('Ledger maintenance failed; new work is disabled');}};
  const maintenanceTimer=setInterval(maintain,60*60*1000);maintenanceTimer.unref();
  const expected=digest('Bearer '+token);
  const adminExpected=adminToken?digest('Bearer '+adminToken):undefined;
  const isAdmin=(auth:string|undefined)=>!!adminExpected&&timingSafeEqual(digest(auth??''),adminExpected);
  const controllers=new Set<AbortController>();
  let closing=false;
  let minute=0,requestCount=0,adminMinute=0,adminRequests=0,activeInference=0,dashboardMinute=0,dashboardRequests=0;
  app.addHook('onRequest',async(req,reply)=>{
    reply.header('cache-control','no-store').header('x-content-type-options','nosniff');
    const ip=normalizeIp(req.ip);
    if(config.allowedIps.length&&(!ip||!config.allowedIps.includes(ip)))throw err(403,'Client IP is not allowed');
    const dashboardRoute=req.routeOptions.url==='/v1/dashboard/snapshot'||req.routeOptions.url==='/v1/dashboard/budgets/:id';
    if(dashboardRoute){
      if(!dashboardExpected||!timingSafeEqual(digest(req.headers.authorization??''),dashboardExpected))throw err(401,'Dashboard token required');
      const window=Math.floor(Date.now()/60000);
      if(window!==dashboardMinute){dashboardMinute=window;dashboardRequests=0;}
      if(++dashboardRequests>120)throw err(429,'Dashboard request limit reached');
      maintain();return;
    }
    const admin=isAdmin(req.headers.authorization);
    if(!timingSafeEqual(digest(req.headers.authorization??''),expected)&&!admin)throw err(401,'Unauthorized');
    const window=Math.floor(Date.now()/60000);
    // Keep an independent emergency operator allowance when workers exhaust
    // their request limit. Dashboard has a separate scoped counter as well.
    if(admin){
      if(window!==adminMinute){adminMinute=window;adminRequests=0;}
      if(++adminRequests>120)throw err(429,'Admin request limit reached');
    }else{
      if(window!==minute){minute=window;requestCount=0;}
      if(++requestCount>config.requestsPerMinute)throw err(429,'Gateway request limit reached');
    }
    maintain();
  });
  app.setErrorHandler((e,req,reply)=>{
    const code = typeof e==='object' && e!==null && 'statusCode' in e ? e.statusCode : undefined;
    const status=e instanceof HttpError?e.status:typeof code==='number'&&code>=400&&code<500?code:500;
    if(status===500)req.log.error({requestId:req.id},'Internal gateway failure');
    return reply.code(status).send({error:{message:e instanceof HttpError?e.message:status===500?'Internal gateway failure':'Invalid request',type:e instanceof HttpError?e.code:'gateway_error'}});
  });
  app.get('/health',async(_,reply)=>reply.code(usage.healthy&&!closing?200:503).send({status:usage.healthy&&!closing?'ok':'degraded',providers:Object.entries(config.cli).filter(([,p])=>p.enabled).map(([id])=>id),...jobs.stats()}));
  app.get('/v1/models',async()=>({object:'list',data:Object.entries(config.models).filter(([,m])=>m.enabled).map(([id])=>({id,object:'model',owned_by:'studio-gateway'}))}));
  app.get('/v1/usage',async()=>usage.snapshot());
  app.get('/v1/usage/history',async()=>usage.history());
  app.get('/v1/usage/transactions',async req=>{
    if(!isAdmin(req.headers.authorization))throw err(403,'Admin token required');
    const query=take(z.object({provider:z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/).optional(),limit:z.coerce.number().int().min(1).max(200).default(50)}).strict().safeParse(req.query));
    return usage.transactions(query.provider,query.limit);
  });
  app.post<{Params:{id:string}}>('/v1/usage/transactions/:id/reconcile',async req=>{
    if(!isAdmin(req.headers.authorization))throw err(403,'Admin token required');
    if(!usage.healthy||closing)throw err(503,'Usage ledger unavailable or gateway closing');
    const body=take(z.object({actualUsd:z.number().min(0).max(1_000_000),reason:z.string().trim().min(1).max(500)}).strict().safeParse(req.body));
    return usage.reconcile(req.params.id,body.actualUsd,body.reason);
  });
  app.get('/v1/budgets/audit',async req=>{if(!isAdmin(req.headers.authorization))throw err(403,'Admin token required');return usage.audit();});
  app.get('/v1/budgets',async()=>({providers:usage.snapshot().providers}));
  const updateBudget=(id:string,limits:Omit<BudgetPolicy,'billing'>)=>{
    if(!usage.healthy||closing)throw err(503,'Usage ledger unavailable or gateway closing');
    const next=usage.updatePolicy(id,limits);
    if(next.paused)jobs.cancelQueuedForProvider(id);
    return next;
  };
  app.put<{Params:{id:string}}>('/v1/budgets/:id',async(req)=>{
    if(!isAdmin(req.headers.authorization))throw err(403,'Admin token required');
    const previous=usage.policy(req.params.id);
    const limits=take(budgetLimits.extend({paused:z.boolean()}).safeParse(req.body));
    take(budgetPolicy.safeParse({...limits,billing:previous.billing}));
    return updateBudget(req.params.id,limits);
  });
  app.get('/metrics',async(_,reply)=>{
    const snapshot=usage.snapshot(),lines=['# TYPE hub_provider_requests gauge','# TYPE hub_provider_charged_usd gauge','# TYPE hub_provider_reserved_usd gauge','# TYPE hub_provider_remaining_requests gauge','# TYPE hub_provider_remaining_usd gauge','# TYPE hub_provider_pending gauge','# TYPE hub_provider_reported_cost_usd gauge','# TYPE hub_provider_input_tokens gauge','# TYPE hub_provider_output_tokens gauge','# TYPE hub_provider_failed gauge','# TYPE hub_provider_unknown_cost gauge','# TYPE hub_provider_rate_limited gauge','# TYPE hub_provider_cached_input_tokens gauge','# TYPE hub_provider_paused gauge'];
    for(const p of snapshot.providers)for(const period of ['daily','monthly'] as const){
      const a=p[period],labels='{provider="'+p.id+'",period="'+period+'"}';
      const remainingRequests=period==='daily'?p.remaining.dailyRequests:p.remaining.monthlyRequests;
      const remainingUsd=period==='daily'?p.remaining.dailyUsd:p.remaining.monthlyUsd;
      for(const [name,value] of Object.entries({requests:a.requests,charged_usd:a.chargedUsd,reserved_usd:a.reservedUsd,remaining_requests:remainingRequests,remaining_usd:remainingUsd,pending:a.pending,reported_cost_usd:a.reportedCostUsd,input_tokens:a.inputTokens,output_tokens:a.outputTokens,failed:a.failed,unknown_cost:a.unknown,rate_limited:a.rateLimited,cached_input_tokens:a.cachedInputTokens}))if(value!==null)lines.push('hub_provider_'+name+labels+' '+value);
    }
    for(const p of snapshot.providers)lines.push('hub_provider_paused{provider="'+p.id+'"} '+Number(p.policy.paused));
    const stats=jobs.stats();lines.push('hub_jobs_queued '+stats.queued,'hub_jobs_running '+stats.running,'hub_inference_running '+activeInference,'');
    return reply.type('text/plain; version=0.0.4').send(lines.join('\n'));
  });
  const available=(path:string)=>{try{return statSync(path).isFile();}catch{return false;}};
  const providers=(budgets=usage.snapshot().providers)=>{
    const describe=(id:string,route:'cli'|'api',budgetId:string,configured:boolean,routeLimit:number,reserveFloor:number)=>{
      const b=budgets.find(p=>p.id===budgetId)!;
      const routeRemaining=Math.max(0,routeLimit-usage.routeRequestsToday(route+':'+id));
      const minReserve=b.policy.billing==='metered'?Math.max(0.000001,Math.ceil(reserveFloor*1_000_000-1e-8)/1_000_000):0;
      const exhausted=b.remaining.dailyRequests===0||b.remaining.monthlyRequests===0||routeRemaining===0||
        (b.policy.billing==='metered'&&((b.remaining.dailyUsd!==null&&b.remaining.dailyUsd<minReserve)||(b.remaining.monthlyUsd!==null&&b.remaining.monthlyUsd<minReserve)||usage.hasUnsettledPriorDay(budgetId)));
      const refused=route==='cli'?cliStatus.state(id as Provider):undefined;
      const status=!usage.healthy?'ledger_unavailable':b.policy.paused?'paused':exhausted?'budget_exhausted':!configured?'missing_configuration':refused??'configured';
      return {id,route,budgetProvider:budgetId,billing:b.policy.billing,status,routeDailyRequestsRemaining:routeRemaining,available:status==='configured',...(route==='cli'?{plan:cliStatus.plan(id as Provider)??null,models:config.cli[id as Provider]!.models,defaultModel:config.cli[id as Provider]!.defaultModel??null}:{})};
    };
    return [
      ...Object.entries(config.cli).filter(([,p])=>p.enabled).map(([id,p])=>describe(id,'cli',p.budgetProvider??id,available(p.executable)&&p.authEnv.every(n=>!!process.env[n]),p.dailyJobLimit,p.reservationUsd??0)),
      ...Object.entries(config.models).filter(([,m])=>m.enabled).map(([id,m])=>describe(id,'api',m.budgetProvider!,!m.apiKeyEnv||!!process.env[m.apiKeyEnv],m.dailyRequestLimit,m.reservationUsd))
    ];
  };
  app.get('/v1/providers',async()=>{await cliStatus.refresh();return {providers:providers(),note:'Configuration, local budgets, CLI sign-in and plan usage as the CLIs report it. API routes are not probed'};});
  app.get('/health/ready',async(_,reply)=>{
    await cliStatus.refresh();
    const routes=providers(),ready=!closing&&usage.healthy&&routes.some(p=>p.available);
    return reply.code(ready?200:503).send({status:ready?'ready':'not_ready',providers:routes});
  });
  app.get('/v1/jobs',async req=>{
    const query=take(z.object({status:z.enum(['all','active','queued','running','succeeded','failed','cancelled','timed_out','interrupted']).default('all'),limit:z.coerce.number().int().min(1).max(200).default(100)}).strict().safeParse(req.query));
    return {jobs:usage.listJobs(query.status,query.limit)};
  });
  app.post('/v1/jobs',async(req,reply)=>{
    if(closing||!usage.healthy)throw err(503,'Gateway is shutting down or ledger unavailable');
    const key=req.headers['idempotency-key'];
    if(Array.isArray(key))throw err(400,'Invalid Idempotency-Key');
    await cliStatus.refresh();
    const submitted=jobs.submit(take(jobSchema.safeParse(req.body)),key);
    return reply.code(submitted.replayed?200:202).send(submitted.job);
  });
  app.get<{Params:{id:string}}>('/v1/jobs/:id',async req=>jobs.get(req.params.id));
  app.delete<{Params:{id:string}}>('/v1/jobs/:id',async req=>jobs.cancel(req.params.id));
  const subscriberClosers=new Set<()=>void>();
  app.get<{Params:{id:string}}>('/v1/jobs/:id/events',{exposeHeadRoute:false},async(req,reply)=>{
    const initial=jobs.get(req.params.id);
    if(closing)throw err(503,'Gateway is shutting down');
    if(subscriberClosers.size>=20)throw err(429,'Event connection limit reached');
    reply.hijack();
    const res=reply.raw;res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store','x-content-type-options':'nosniff','connection':'keep-alive'});
    let cleaned=false;
    const cleanup=()=>{if(cleaned)return;cleaned=true;subscriberClosers.delete(close);clearInterval(timer);jobs.events.off(req.params.id,send);};
    const send=(state:ReturnType<Jobs['get']>)=>{
      if(!res.write('event: status\ndata: '+JSON.stringify(state)+'\n\n')){cleanup();res.end();return;}
      if(!['queued','running'].includes(state.status)){cleanup();res.end();}
    };
    const close=()=>{cleanup();res.end();};
    const timer=setInterval(()=>{if(!res.write(': heartbeat\n\n'))close();},15000);
    subscriberClosers.add(close);res.on('close',cleanup);res.on('error',cleanup);jobs.events.on(req.params.id,send);send(initial);
  });
  app.post('/v1/chat/completions',async(req,reply)=>{
    if(closing||!usage.healthy)throw err(503,'Gateway is shutting down or ledger unavailable');
    const body=take(chatSchema.safeParse(req.body));
    const model=Object.hasOwn(config.models,body.model)?config.models[body.model]:undefined;
    if(!model?.enabled)throw err(404,'Inference model not available');
    if(activeInference>=config.maxInferenceConcurrent)throw err(429,'Inference concurrency limit reached');
    if(body.max_tokens&&body.max_completion_tokens)throw err(400,'Specify only one token limit');
    const limit=body.max_tokens??body.max_completion_tokens??model.maxOutputTokens;
    if(limit>model.maxOutputTokens)throw err(400,'Output token limit exceeds configured maximum');
    const key=model.apiKeyEnv&&process.env[model.apiKeyEnv];
    if(model.apiKeyEnv&&!key)throw err(503,'Upstream credentials not configured');
    const policy=usage.policy(model.budgetProvider!);
    const upstreamBody:Record<string,unknown>={...body,model:model.upstreamModel};
    delete upstreamBody.max_tokens;delete upstreamBody.max_completion_tokens;upstreamBody[model.tokenField]=limit;
    if(body.stream&&model.requestStreamUsage)upstreamBody.stream_options={include_usage:true};
    const reservationUsd=quote(upstreamBody,limit,model.maxInputBytes,model.pricing,model.reservationUsd,policy.billing==='metered');
    const reservation=usage.transaction(()=>{
      const id=usage.reserve({provider:model.budgetProvider!,route:'api:'+body.model,routeDailyLimit:model.dailyRequestLimit,reservationUsd});
      usage.markRunning(id);return id;
    });
    reply.header('x-hub-reservation-id',reservation);
    const controller=new AbortController();controllers.add(controller);
    const timeout=setTimeout(()=>controller.abort(),configurationTimeout(config));
    let finished=false;
    activeInference++;
    const abort=()=>controller.abort();
    reply.raw.on('close',abort);
    const finish=(ok:boolean,u?:UsageReport,outcome=ok?'succeeded':'failed',uncertain=false)=>{
      if(finished)return;
      // Preserve the reservation until a successful durable settlement. Failure to
      // settle must not release budget capacity or allow more work silently.
      try{usage.transaction(()=>usage.settle(reservation,{outcome,usage:u,chargeUsd:estimateCost(u,model.pricing),kind:'estimated',uncertain}));}
      catch(e){closing=true;req.log.error({requestId:req.id},'Ledger settlement failed; stop accepting inference');throw e;}
      finally{finished=true;activeInference--;controllers.delete(controller);clearTimeout(timeout);reply.raw.off('close',abort);}
    };
    try {
      const response=await (opts.fetcher??fetch)(model.baseUrl.replace(/\/+$/,'')+'/chat/completions',{
        method:'POST',headers:{'content-type':'application/json',...(key?{authorization:'Bearer '+key}:{})},body:JSON.stringify(upstreamBody),signal:controller.signal,redirect:'error'
      });
      controller.signal.throwIfAborted();
      if(!response.ok){await response.body?.cancel();throw err(response.status===429?429:502,'Upstream inference failed (HTTP '+response.status+')');}
      if(!response.body)throw err(502,'Upstream returned no response');
      if(body.stream){
        if(!response.headers.get('content-type')?.includes('text/event-stream')){await response.body.cancel();throw err(502,'Upstream did not return SSE');}
        let bytes=0;
        const source=Readable.fromWeb(response.body);
        const counter=new SseUsage();
        const bounded=new Transform({transform(chunk,_,cb){bytes+=chunk.length;if(bytes>8*1024*1024)cb(new Error('Stream too large'));else{counter.feed(chunk);cb(null,chunk);}}});
        const stopStream=()=>{source.destroy(new Error('Stream cancelled'));bounded.destroy(new Error('Stream cancelled'));};
        controller.signal.addEventListener('abort',stopStream,{once:true});
        const settleStream=(ok:boolean)=>{controller.signal.removeEventListener('abort',stopStream);try{finish(ok,counter.usage,ok?'succeeded':'failed',!counter.finalUsage);}catch{controller.abort();}};


        source.on('error',e=>bounded.destroy(e));
        bounded.on('error',()=>{settleStream(false);controller.abort();source.destroy();});
        bounded.on('end',()=>{counter.end();settleStream(counter.done);});
        reply.raw.once('close',()=>{controller.abort();source.destroy();bounded.destroy();settleStream(false);});
        return reply.type('text/event-stream').send(source.pipe(bounded));
      }
      const chunks:Buffer[]=[];let bytes=0;
      for await(const chunk of Readable.fromWeb(response.body)){bytes+=chunk.length;if(bytes>8*1024*1024){controller.abort();throw err(502,'Upstream response too large');}chunks.push(Buffer.from(chunk));}
      const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      controller.signal.throwIfAborted();
      if(!data||data.error||!Array.isArray(data.choices)||data.choices.length===0||data.choices.some((choice:unknown)=>!choice||typeof choice!=='object'||!('message' in choice)||!choice.message||typeof choice.message!=='object'||Array.isArray(choice.message))){finish(false,parseUsage(data));throw err(502,'Invalid upstream completion');}
      finish(true,parseUsage(data));
      return reply.send(data);
    }catch(e){if(!usage.healthy)throw err(503,'Usage ledger unavailable');finish(false,undefined,e instanceof HttpError&&e.status===429?'upstream_rate_limited':controller.signal.aborted?'interrupted':'failed');if(e instanceof HttpError)throw e;throw err(controller.signal.aborted?504:502,controller.signal.aborted?'Upstream request timed out or disconnected':'Upstream inference unavailable');}
  });
  app.get('/v1/dashboard/snapshot',async()=>{
    await cliStatus.refresh();
    const snapshot=usage.snapshot();
    return {generatedAt:new Date().toISOString(),usage:snapshot,history:usage.history(),providers:providers(snapshot.providers),jobs:usage.listJobs('all',Math.min(config.maxRetained,200)),activeJobs:usage.listJobs('active',config.maxQueued+config.maxRetained),stats:{...jobs.stats(),inferenceRunning:activeInference},connection:connection(),healthy:usage.healthy,closing};
  });
  app.put<{Params:{id:string}}>('/v1/dashboard/budgets/:id',async req=>{
    const body=take(z.object({expected:budgetPolicy,limits:budgetLimits.extend({paused:z.boolean()})}).strict().safeParse(req.body));
    const current=budgetPolicy.parse(usage.policy(req.params.id));
    if(JSON.stringify(body.expected)!==JSON.stringify(current))throw err(409,'Budget changed in another session. Reload the latest settings before editing.');
    take(budgetPolicy.safeParse({...body.limits,billing:current.billing}));
    return updateBudget(req.params.id,body.limits);
  });
  app.addHook('preClose',async()=>{closing=true;clearInterval(maintenanceTimer);for(const close of subscriberClosers)close();for(const c of controllers)c.abort();await jobs.close();});
  app.addHook('onClose',async()=>{usage.close();});
  return app;
}
const configurationTimeout=(config:Config)=>config.inferenceTimeoutSeconds*1000;
