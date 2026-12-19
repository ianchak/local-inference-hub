import Fastify, {type FastifyInstance} from 'fastify';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { z } from 'zod';
import { type Config, jobSchema } from './config.ts';
import { type Runner } from './cli.ts';
import { Jobs, HttpError } from './jobs.ts';
import { Usage } from './usage.ts';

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
export async function makeServer(config:Config,opts:{token?:string;runner?:Runner;fetcher?:typeof fetch;logger?:boolean}={}):Promise<FastifyInstance>{
  const token=opts.token??process.env[config.tokenEnv];
  if(!token || token.length<32)throw new Error('Provide a gateway bearer token of at least 32 characters');
  const app=Fastify({logger:opts.logger??true,disableRequestLogging:true,bodyLimit:1024*1024,requestTimeout:30000,
    ...(config.tls?{https:{key:readFileSync(config.tls.keyFile),cert:readFileSync(config.tls.certFile)}}:{})});
  const usage=new Usage(),jobs=new Jobs(config,usage,opts.runner);
  const expected=digest('Bearer '+token);
  let minute=0,requestCount=0,activeInference=0;
  app.addHook('onRequest',async(req,reply)=>{
    reply.header('cache-control','no-store').header('x-content-type-options','nosniff');
    const ip=req.ip.replace(/^::ffff:/,'');
    if(config.allowedIps.length&&!config.allowedIps.includes(ip))throw err(403,'Client IP is not allowed');
    if(!timingSafeEqual(digest(req.headers.authorization??''),expected))throw err(401,'Unauthorized');
    const window=Math.floor(Date.now()/60000);
    if(window!==minute){minute=window;requestCount=0;}
    if(++requestCount>config.requestsPerMinute)throw err(429,'Gateway request limit reached');
  });
  app.setErrorHandler((e,req,reply)=>{
    const code = typeof e==='object' && e!==null && 'statusCode' in e ? e.statusCode : undefined;
    const status=e instanceof HttpError?e.status:typeof code==='number'&&code>=400&&code<500?code:500;
    if(status===500)req.log.error({requestId:req.id},'Internal gateway failure');
    return reply.code(status).send({error:{message:e instanceof HttpError?e.message:status===500?'Internal gateway failure':'Invalid request',type:'gateway_error'}});
  });
  app.get('/health',async()=>({status:'ok',providers:Object.entries(config.cli).filter(([,p])=>p.enabled).map(([id])=>id),...jobs.stats()}));
  app.get('/v1/models',async()=>({object:'list',data:Object.entries(config.models).filter(([,m])=>m.enabled).map(([id])=>({id,object:'model',owned_by:'studio-gateway'}))}));
  app.get('/v1/usage',async()=>usage.snapshot());
  app.post('/v1/jobs',async(req,reply)=>reply.code(202).send(jobs.submit(take(jobSchema.safeParse(req.body)))));
  app.get<{Params:{id:string}}>('/v1/jobs/:id',async req=>jobs.get(req.params.id));
  app.delete<{Params:{id:string}}>('/v1/jobs/:id',async req=>jobs.cancel(req.params.id));
  let subscribers=0;
  app.get<{Params:{id:string}}>('/v1/jobs/:id/events',async(req,reply)=>{
    const initial=jobs.get(req.params.id);
    if(subscribers>=20)throw err(429,'Event connection limit reached');
    subscribers++;
    reply.hijack();
    const res=reply.raw;res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store','x-content-type-options':'nosniff','connection':'keep-alive'});
    let cleaned=false;
    const cleanup=()=>{if(cleaned)return;cleaned=true;subscribers--;clearInterval(timer);jobs.events.off(req.params.id,send);};
    const send=(state:ReturnType<Jobs['get']>)=>{
      if(!res.write('event: status\ndata: '+JSON.stringify(state)+'\n\n')){cleanup();res.end();return;}
      if(!['queued','running'].includes(state.status)){cleanup();res.end();}
    };
    const timer=setInterval(()=>{if(!res.write(': heartbeat\n\n')){cleanup();res.end();}},15000);
    res.on('close',cleanup);jobs.events.on(req.params.id,send);send(initial);
  });
  app.post('/v1/chat/completions',async(req,reply)=>{
    const body=take(chatSchema.safeParse(req.body));
    const model=Object.hasOwn(config.models,body.model)?config.models[body.model]:undefined;
    if(!model?.enabled)throw err(404,'Inference model not available');
    if(activeInference>=config.maxInferenceConcurrent)throw err(429,'Inference concurrency limit reached');
    if(body.max_tokens&&body.max_completion_tokens)throw err(400,'Specify only one token limit');
    const limit=body.max_tokens??body.max_completion_tokens??model.maxOutputTokens;
    if(limit>model.maxOutputTokens)throw err(400,'Output token limit exceeds configured maximum');
    const key=model.apiKeyEnv&&process.env[model.apiKeyEnv];
    if(model.apiKeyEnv&&!key)throw err(503,'Upstream credentials not configured');
    const usageKey='api:'+body.model;
    if(!usage.reserve(usageKey,model.dailyRequestLimit))throw err(429,'Local daily inference request limit reached');
    const upstreamBody:Record<string,unknown>={...body,model:model.upstreamModel};
    delete upstreamBody.max_tokens;delete upstreamBody.max_completion_tokens;upstreamBody[model.tokenField]=limit;
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),configurationTimeout(config));
    let finished=false;
    activeInference++;
    const abort=()=>controller.abort();
    reply.raw.on('close',abort);
    const finish=(ok:boolean,u?:{inputTokens?:number;outputTokens?:number})=>{if(finished)return;finished=true;activeInference--;clearTimeout(timeout);reply.raw.off('close',abort);usage.finish(usageKey,ok,u);};
    try {
      const response=await (opts.fetcher??fetch)(model.baseUrl.replace(/\/+$/,'')+'/chat/completions',{
        method:'POST',headers:{'content-type':'application/json',...(key?{authorization:'Bearer '+key}:{})},body:JSON.stringify(upstreamBody),signal:controller.signal,redirect:'error'
      });
      if(!response.ok){await response.body?.cancel();throw err(response.status===429?429:502,'Upstream inference failed (HTTP '+response.status+')');}
      if(!response.body)throw err(502,'Upstream returned no response');
      if(body.stream){
        if(!response.headers.get('content-type')?.includes('text/event-stream')){await response.body.cancel();throw err(502,'Upstream did not return SSE');}
        let bytes=0;
        const source=Readable.fromWeb(response.body);
        const bounded=new Transform({transform(chunk,_,cb){bytes+=chunk.length;if(bytes>8*1024*1024)cb(new Error('Stream too large'));else cb(null,chunk);}});
        source.on('error',e=>bounded.destroy(e));
        bounded.on('error',()=>{controller.abort();finish(false);});
        bounded.on('end',()=>finish(true));
        reply.raw.once('close',()=>{controller.abort();source.destroy();bounded.destroy();finish(false);});
        return reply.type('text/event-stream').send(source.pipe(bounded));
      }
      const chunks:Buffer[]=[];let bytes=0;
      for await(const chunk of Readable.fromWeb(response.body)){bytes+=chunk.length;if(bytes>8*1024*1024){controller.abort();throw err(502,'Upstream response too large');}chunks.push(Buffer.from(chunk));}
      const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      finish(true,{inputTokens:data.usage?.prompt_tokens,outputTokens:data.usage?.completion_tokens});
      return reply.send(data);
    }catch(e){finish(false);if(e instanceof HttpError)throw e;throw err(controller.signal.aborted?504:502,controller.signal.aborted?'Upstream request timed out or disconnected':'Upstream inference unavailable');}
  });
  app.addHook('preClose',async()=>{jobs.close();});
  return app;
}
const configurationTimeout=(config:Config)=>config.inferenceTimeoutSeconds*1000;
