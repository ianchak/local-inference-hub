import Fastify, { LogController } from 'fastify';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { HttpError } from './errors.ts';
import { dashboardSnapshot } from './dashboard-contract.ts';
import { budgetPolicy } from './config.ts';
import { registerDashboard, type DashboardClient } from './dashboard.ts';

const loopback=new Set(['127.0.0.1','localhost','::1','[::1]']);
const settings=z.object({
  hubUrl:z.url(),
  origin:z.url(),
  password:z.string().min(32).max(1024).optional(),
  // The addresses at which the dashboard can be reached. They matter only without a password.
  listen:z.array(z.string()).optional(),
  token:z.string().min(32).max(1024),
  sessionMinutes:z.number().int().min(5).max(1440).default(480)
}).superRefine((s,ctx)=>{
  const hub=new URL(s.hubUrl),origin=new URL(s.origin);
  const local=(u:URL)=>u.protocol==='http:'&&loopback.has(u.hostname);
  // Plain HTTP stays on this machine: it is how the gateway listens by default.
  if(!(hub.protocol==='https:'||local(hub))||hub.username||hub.password||hub.pathname!=='/'||hub.search||hub.hash)ctx.addIssue({code:'custom',message:'HUB_URL must be an HTTPS origin without credentials or path (HTTP only for a hub on this machine)'});
  if(origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash||!(origin.protocol==='https:'||local(origin)))ctx.addIssue({code:'custom',message:'DASHBOARD_ORIGIN must be an HTTPS origin (HTTP only for localhost)'});
  // A reverse proxy or an open port lets others in, and the hub has no other sign-in.
  if(s.password===undefined&&!(local(origin)&&s.listen?.length&&s.listen.every(address=>loopback.has(address))))ctx.addIssue({code:'custom',message:'Set DASHBOARD_PASSWORD: only a dashboard at http://localhost that listens on this machine alone works without one'});
  if(s.password===s.token)ctx.addIssue({code:'custom',message:'Dashboard password and hub token must differ'});
});
export type DashboardSettings=z.infer<typeof settings>;

export function hubClient(config:DashboardSettings,fetcher:typeof fetch=fetch):DashboardClient{
  const request=async(path:string,body?:unknown)=>{
    try{
      const response=await fetcher(new URL(path,config.hubUrl),{
        method:body===undefined?'GET':'PUT',headers:{authorization:'Bearer '+config.token,...(body===undefined?{}:{'content-type':'application/json'})},
        ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(10_000),redirect:'error'
      });
      if(!response.ok){
        await response.body?.cancel();
        if(response.status===409)throw new HttpError(409,'Budget changed in another session. Reload and retry.');
        if(response.status===400||response.status===404)throw new HttpError(response.status,'Invalid budget or provider');
        if(response.status===429)throw new HttpError(503,'Hub monitoring is rate limited; try again shortly');
        throw new HttpError(502,'Hub rejected the dashboard request; check credentials and IP allowlist');
      }
      const reader=response.body?.getReader();
      if(!reader)throw new Error('Missing response');
      const chunks:Buffer[]=[];let size=0;
      try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>8*1024*1024){await reader.cancel();throw new Error('Response too large');}chunks.push(Buffer.from(value));}}
      finally{reader.releaseLock();}
      let decoded:unknown;
      try{decoded=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new HttpError(502,'Hub returned an incompatible response; check worker version');}
      const parsed=(body===undefined?dashboardSnapshot:budgetPolicy).safeParse(decoded);
      if(!parsed.success)throw new HttpError(502,'Hub returned an incompatible response; check worker version');
      return parsed.data;
    }catch(error){if(error instanceof HttpError)throw error;throw new HttpError(502,'Hub unreachable; check connectivity and TLS trust');}
  };
  return {snapshot:()=>request('/v1/dashboard/snapshot'),update:(id,body)=>request('/v1/dashboard/budgets/'+encodeURIComponent(id),body)};
}

export function makeDashboard(input:DashboardSettings,opts:{fetcher?:typeof fetch;assets?:string;logger?:boolean}={}){
  const config=settings.parse(input);
  const app=Fastify({logger:opts.logger===false?false:{redact:['req.headers.authorization','req.headers.cookie','res.headers["set-cookie"]']},logController:new LogController({disableRequestLogging:true}),bodyLimit:8192,requestTimeout:20_000});
  app.server.headersTimeout=10_000;
  app.server.maxConnections=128;
  app.addHook('onRequest',async(_,reply)=>{reply.header('cache-control','no-store').header('x-content-type-options','nosniff');});
  app.setErrorHandler((e,req,reply)=>{
    const code=typeof e==='object'&&e!==null&&'statusCode' in e?e.statusCode:undefined;
    const status=e instanceof HttpError?e.status:typeof code==='number'&&code>=400&&code<500?code:500;
    if(status===500)req.log.error({requestId:req.id},'Internal dashboard failure');
    return reply.code(status).send({error:{message:e instanceof HttpError?e.message:status===500?'Internal dashboard failure':'Invalid request'}});
  });
  app.get('/healthz',async()=>({status:'ok'})); // process health only; the UI reports upstream availability
  registerDashboard(app,config,hubClient(config,opts.fetcher),config.password,opts.assets);
  return app;
}

export function settingsFromEnv(env:NodeJS.ProcessEnv):DashboardSettings{
  const secret=(name:string)=>env[name+'_FILE']?readFileSync(env[name+'_FILE']!,'utf8').trim():env[name]??'';
  return {hubUrl:env.HUB_URL??'',origin:env.DASHBOARD_ORIGIN??'http://localhost:8788',password:secret('DASHBOARD_PASSWORD')||undefined,token:secret('DASHBOARD_HUB_TOKEN'),
    // Inside a container the host is 0.0.0.0; compose.dashboard.yaml says where the port is published.
    listen:[env.DASHBOARD_PUBLISHED_IP??env.DASHBOARD_HOST??'127.0.0.1'],sessionMinutes:Number(env.DASHBOARD_SESSION_MINUTES??480)};
}

export async function startDashboard(assets?:string){
  const config=settingsFromEnv(process.env),app=makeDashboard(config,{assets});
  if(!config.password)app.log.info('No DASHBOARD_PASSWORD is set: everyone who uses this machine can open the dashboard and change budgets');
  for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{void app.close().then(()=>process.exit(0)).catch(()=>process.exit(1));});
  await app.listen({host:process.env.DASHBOARD_HOST??'127.0.0.1',port:Number(process.env.DASHBOARD_PORT??8788)});
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)await startDashboard();
