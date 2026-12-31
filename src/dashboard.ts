import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { budgetLimits, budgetPolicy } from './config.ts';
import { HttpError } from './errors.ts';

const digest=(value:string)=>createHash('sha256').update(value).digest();
const hash=(value:string)=>digest(value).toString('hex');
const matches=(a:string,b:string)=>timingSafeEqual(digest(a),digest(b));
const secret=()=>randomBytes(32).toString('hex');
type Session={csrf:string;expires:number;ip:string;rateStart:number;requests:number};
type LoginWindow={start:number;count:number};
const policyUpdate=z.object({expected:budgetPolicy,limits:budgetLimits.extend({paused:z.boolean()})}).strict();
const localHosts=new Set(['127.0.0.1','localhost','[::1]']);

export type DashboardClient={snapshot:()=>Promise<unknown>;update:(id:string,body:z.infer<typeof policyUpdate>)=>Promise<unknown>};
export function registerDashboard(app:FastifyInstance,config:{origin:string;sessionMinutes:number},client:DashboardClient,password?:string,assetRoot?:string){
  const root=resolve(assetRoot??fileURLToPath(new URL('../dist/dashboard/',import.meta.url)));
  if(!statSync(resolve(root,'index.html'),{throwIfNoEntry:false})?.isFile())throw new Error('Dashboard assets missing: run npm run build:dashboard');
  const publicOrigin=new URL(config.origin);
  const secure=publicOrigin.protocol==='https:';
  const name=secure?'__Host-hub-dashboard':'hub-dashboard-local';
  const sessions=new Map<string,Session>();
  const attempts=new Map<string,LoginWindow>();
  let totalAttempts:LoginWindow={start:0,count:0};
  // Without a password there is no sign-in: every browser on this machine shares one request limit.
  const shared:Session={csrf:'',expires:Infinity,ip:'',rateStart:0,requests:0};
  const ttl=config.sessionMinutes*60_000;
  const ip=(req:FastifyRequest)=>req.ip.replace(/^::ffff:/,'');
  const rawCookie=(req:FastifyRequest)=>{
    const value=req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1);
    return value&&/^[a-f0-9]{64}$/.test(value)?value:undefined;
  };
  function cookie(reply:FastifyReply,value:string,maxAge:number){
    reply.header('set-cookie',name+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+maxAge+(secure?'; Secure':''));
  }
  function prune(){
    const now=Date.now();
    for(const [id,s] of sessions)if(s.expires<=now)sessions.delete(id);
    for(const [id,w] of attempts)if(w.start+300_000<=now)attempts.delete(id);
  }
  async function headers(req:FastifyRequest,reply:FastifyReply){
    reply.header('content-security-policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'")
      .header('referrer-policy','no-referrer').header('x-frame-options','DENY')
      .header('cross-origin-resource-policy','same-origin')
      .header('permissions-policy','camera=(), microphone=(), geolocation=()');
    let host:URL;
    try{host=new URL((secure?'https:':'http:')+'//'+req.headers.host);}catch{throw new HttpError(403,'Invalid dashboard host');}
    if(host.host!==publicOrigin.host||host.username||host.password||host.pathname!=='/'||host.search||host.hash||req.headers.host?.includes('@'))throw new HttpError(403,'Invalid dashboard host');
    if(!secure&&!localHosts.has(publicOrigin.hostname))throw new HttpError(403,'Unencrypted dashboard is loopback-only');
    if(req.headers['sec-fetch-site']==='cross-site'&&req.routeOptions.url?.startsWith('/dashboard/api/'))throw new HttpError(403,'Cross-site dashboard API requests are blocked');
  }
  function origin(req:FastifyRequest){
    try{
      const expected=publicOrigin.origin;
      if(typeof req.headers.origin!=='string'||req.headers.origin!==expected)throw new Error();
    }catch{throw new HttpError(403,'Same-origin dashboard request required');}
  }
  function signedIn(req:FastifyRequest):Session{
    prune();const raw=rawCookie(req);const s=raw?sessions.get(hash(raw)):undefined;
    if(!s||s.expires<=Date.now()||s.ip!==ip(req))throw new HttpError(401,'Dashboard sign-in required');
    return s;
  }
  function session(req:FastifyRequest):Session{
    const s=password?signedIn(req):shared;
    const now=Date.now();
    if(now-s.rateStart>=60_000){s.rateStart=now;s.requests=0;}
    if(++s.requests>120)throw new HttpError(429,'Dashboard session request limit reached');
    return s;
  }
  function authorizeWrite(req:FastifyRequest){
    origin(req);const s=session(req);
    if(password&&(typeof req.headers['x-csrf-token']!=='string'||!matches(req.headers['x-csrf-token'],s.csrf)))throw new HttpError(403,'Invalid CSRF token');
  }
  const opts={preHandler:headers};
  app.get('/',opts,async(_,reply)=>reply.redirect('/dashboard/'));
  app.get('/dashboard',opts,async(_,reply)=>reply.redirect('/dashboard/'));
  app.get('/dashboard/',opts,async(_,reply)=>reply.type('text/html; charset=utf-8').send(await readFile(resolve(root,'index.html'))));
  app.get<{Params:{file:string}}>('/dashboard/assets/:file',opts,async(req,reply)=>{
    const file=req.params.file;
    if(!/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(file))throw new HttpError(404,'Asset not found');
    const mime:Record<string,string>={'.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png'};
    const type=mime[extname(file)];if(!type)throw new HttpError(404,'Asset not found');
    try{const data=await readFile(resolve(root,'assets',file));return reply.header('cache-control','public, max-age=31536000, immutable').type(type).send(data);}
    catch{throw new HttpError(404,'Asset not found');}
  });
  if(password)app.post('/dashboard/api/login',{...opts,bodyLimit:4096},async(req,reply)=>{
    origin(req);prune();
    const now=Date.now(),client=ip(req);
    if(now-totalAttempts.start>=300_000)totalAttempts={start:now,count:0};
    const w=attempts.get(client)??{start:now,count:0};
    if(w.count>=5||totalAttempts.count>=30||attempts.size>=256&&!attempts.has(client))throw new HttpError(429,'Too many sign-in attempts; try again in five minutes');
    const parsed=z.object({password:z.string().min(1).max(1024)}).strict().safeParse(req.body);
    if(!parsed.success||!matches(parsed.data.password,password)){
      w.count++;totalAttempts.count++;attempts.set(client,w);throw new HttpError(401,'Incorrect dashboard password');
    }
    attempts.delete(client);
    const previous=rawCookie(req);if(previous)sessions.delete(hash(previous));
    if(sessions.size>=32)sessions.delete(sessions.keys().next().value!);
    const raw=secret(),s={csrf:secret(),expires:now+ttl,ip:client,rateStart:now,requests:0};
    sessions.set(hash(raw),s);cookie(reply,raw,Math.floor(ttl/1000));
    return {csrf:s.csrf,expiresAt:new Date(s.expires).toISOString()};
  });
  app.get('/dashboard/api/session',opts,async req=>{const s=session(req);return password?{csrf:s.csrf,expiresAt:new Date(s.expires).toISOString()}:{csrf:null,expiresAt:null};});
  if(password)app.post('/dashboard/api/logout',opts,async(req,reply)=>{
    authorizeWrite(req);const raw=rawCookie(req);if(raw)sessions.delete(hash(raw));cookie(reply,'',0);return {ok:true};
  });
  app.get('/dashboard/api/snapshot',opts,async req=>{session(req);return client.snapshot();});
  app.put<{Params:{id:string}}>('/dashboard/api/budgets/:id',{...opts,bodyLimit:8192},async req=>{
    authorizeWrite(req);
    const parsed=policyUpdate.safeParse(req.body);if(!parsed.success)throw new HttpError(400,'Invalid budget limits');
    if(!/^[a-zA-Z0-9._-]{1,80}$/.test(req.params.id)||req.params.id==='.'||req.params.id==='..')throw new HttpError(400,'Invalid provider ID');
    return client.update(req.params.id,parsed.data);
  });
  app.addHook('onClose',async()=>{sessions.clear();attempts.clear();});
}
