import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync, lstatSync, realpathSync, openSync, closeSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { budgetPolicy, type BudgetPolicy, type Config } from './config.ts';
import { HttpError } from './errors.ts';

export type UsageReport={inputTokens?:number;outputTokens?:number;cachedInputTokens?:number;costUsd?:number};
export type Charge={usage?:UsageReport;chargeUsd?:number;outcome:string;kind?:'estimated'|'reported'|'reserved'|'none';uncertain?:boolean};
type Reservation={id:string;provider:string;route:string;billing:BudgetPolicy['billing'];reserved_micros:number;state:string};
type Aggregate={requests:number;completed:number;failed:number;pending:number;inputTokens:number;outputTokens:number;cachedInputTokens:number;reportedCostMicros:number;rateLimited:number;chargedMicros:number;reservedMicros:number;unknown:number};
type JobRecord={id:string;view:string;request_hash:string|null;idempotency_key:string|null};
const MICRO=1_000_000;
const toMicros=(n:number)=>Math.ceil(n*MICRO-1e-8);
const capMicros=(n:number)=>Math.floor(n*MICRO+1e-8);
const USD=(n:number)=>n/MICRO;
// A report exceeding 100M tokens for one invocation is not credible for this
// gateway's input/output/deadline limits. Reject it instead of poisoning counters.
export const validTokenCount=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n<=100_000_000;
const token=(n:unknown)=>validTokenCount(n)?n:0;
const validMoney=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1_000_000_000;
const iso=()=>new Date().toISOString();

// SQLite uses filenames for its sidecars and our exclusive owner lock. Reject
// alternate file names for the same inode and canonicalize directory aliases.
function regularPrivateFile(path:string,create=false){
  if(create){
    try{closeSync(openSync(path,'wx',0o600));}
    catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  }
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(!stat)return;
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)throw new Error('Ledger files must be regular files without symbolic or hard links');
  if(process.platform!=='win32')chmodSync(path,0o600);
}
function ledgerPath(path:string){
  const absolute=resolve(path);
  mkdirSync(dirname(absolute),{recursive:true,mode:0o700});
  const canonical=join(realpathSync.native(dirname(absolute)),basename(absolute));
  for(const name of [canonical,canonical+'-wal',canonical+'-shm',canonical+'-journal',canonical+'.lock.sqlite',canonical+'.lock.sqlite-journal'])regularPrivateFile(name);
  return canonical;
}

export class Usage {
  readonly db!:DatabaseSync;
  private lock?:DatabaseSync;
  private config:Config;
  private closed=false;
  healthy=true;
  private maintainedDay='';
  constructor(config:Config,path=config.databasePath){
    this.config=config;
    if(path!==':memory:'){
      path=ledgerPath(path);
      regularPrivateFile(path+'.lock.sqlite',true);
      this.lock=new DatabaseSync(path+'.lock.sqlite');
      try{this.lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE;');}
      catch{this.lock.close();throw new Error('Another gateway instance owns this database');}
    }
    try{
      if(path!==':memory:')regularPrivateFile(path,true);
      this.db=new DatabaseSync(path);
      const version=Number(this.db.prepare('PRAGMA user_version').get()?.user_version??0);
      if(version>2)throw new Error('Database schema is newer than this gateway');
      this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS reservations(
          id TEXT PRIMARY KEY, provider TEXT NOT NULL, route TEXT NOT NULL, billing TEXT NOT NULL,
          admitted_at TEXT NOT NULL, state TEXT NOT NULL, reserved_micros INTEGER NOT NULL,
          charged_micros INTEGER NOT NULL DEFAULT 0, cost_kind TEXT NOT NULL DEFAULT 'none',
          outcome TEXT, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
          cached_tokens INTEGER NOT NULL DEFAULT 0, reported_micros INTEGER NOT NULL DEFAULT 0, settled_at TEXT
        );
        CREATE INDEX IF NOT EXISTS reservation_provider_period ON reservations(provider,admitted_at);
        CREATE INDEX IF NOT EXISTS reservation_route_period ON reservations(route,admitted_at);
        CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY REFERENCES reservations(id), view TEXT NOT NULL, updated_at TEXT NOT NULL, request_hash TEXT, idempotency_key TEXT UNIQUE);
        CREATE TABLE IF NOT EXISTS job_idempotency(
          key TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE REFERENCES reservations(id) ON DELETE CASCADE,
          request_hash TEXT NOT NULL
        );
        INSERT OR IGNORE INTO job_idempotency(key,id,request_hash)
          SELECT idempotency_key,id,request_hash FROM jobs WHERE idempotency_key IS NOT NULL AND request_hash IS NOT NULL;
        CREATE TABLE IF NOT EXISTS budget_overrides(provider TEXT PRIMARY KEY, policy TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS cost_audit(id INTEGER PRIMARY KEY,reservation_id TEXT NOT NULL,old_micros INTEGER NOT NULL,new_micros INTEGER NOT NULL,reason TEXT NOT NULL,changed_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS budget_audit(id INTEGER PRIMARY KEY,provider TEXT NOT NULL,old_policy TEXT NOT NULL,new_policy TEXT NOT NULL,changed_at TEXT NOT NULL);
        PRAGMA user_version=2; COMMIT;`);
      for(const [id,p] of Object.entries(config.budgets)){
        if(this.db.prepare('SELECT 1 FROM reservations WHERE provider=? AND billing<>? LIMIT 1').get(id,p.billing))throw new Error('A budget provider billing type cannot change; configure a new ID');
        this.policy(id);
      }
      this.recover();
      this.maintain();
    }catch(error){try{this.db?.close();}catch{}this.lock?.close();throw error;}
  }
  transaction<T>(fn:()=>T):T {
    const maintainedBefore=this.maintainedDay;
    try{this.db.exec('BEGIN IMMEDIATE');}
    catch(e){this.healthy=false;throw e;}
    try{const result=fn();this.db.exec('COMMIT');return result;}
    catch(e){this.maintainedDay=maintainedBefore;try{this.db.exec('ROLLBACK');}catch{this.healthy=false;}if(!(e instanceof HttpError))this.healthy=false;throw e;}
  }
  policy(provider:string):BudgetPolicy{
    if(!Object.hasOwn(this.config.budgets,provider))throw new HttpError(404,'Unknown budget provider');
    const base=this.config.budgets[provider];
    const row=this.db.prepare('SELECT policy FROM budget_overrides WHERE provider=?').get(provider) as {policy:string}|undefined;
    if(!row)return base;
    const updated=budgetPolicy.parse(JSON.parse(row.policy));
    if(updated.billing!==base.billing)throw new Error('Configured billing type changed; remove obsolete override only after reviewing usage');
    return updated;
  }
  updatePolicy(provider:string,limits:Omit<BudgetPolicy,'billing'>):BudgetPolicy{
    const previous=this.policy(provider),next=budgetPolicy.parse({...limits,billing:previous.billing});
    this.transaction(()=>{
      this.db.prepare('INSERT INTO budget_overrides VALUES(?,?,?) ON CONFLICT(provider) DO UPDATE SET policy=excluded.policy,updated_at=excluded.updated_at').run(provider,JSON.stringify(next),iso());
      this.db.prepare('INSERT INTO budget_audit(provider,old_policy,new_policy,changed_at) VALUES(?,?,?,?)').run(provider,JSON.stringify(previous),JSON.stringify(next),iso());
    });
    return next;
  }
  // Aggregate by admission time, not completion time, to avoid reset races.
  private aggregate(field:'provider'|'route',key:string,since:string,provider?:string):Aggregate{
    const statement=this.db.prepare(`SELECT count(*) requests,
      coalesce(sum(CASE WHEN state='settled' AND outcome='succeeded' THEN 1 ELSE 0 END),0) completed,
      coalesce(sum(CASE WHEN state='settled' AND outcome<>'succeeded' THEN 1 ELSE 0 END),0) failed,
      coalesce(sum(state<>'settled'),0) pending, coalesce(sum(outcome='upstream_rate_limited'),0) rateLimited,
      coalesce(sum(input_tokens),0) inputTokens, coalesce(sum(output_tokens),0) outputTokens,
      coalesce(sum(cached_tokens),0) cachedInputTokens, total(reported_micros) reportedCostMicros,
      total(charged_micros) chargedMicros,
      coalesce(sum(CASE WHEN state<>'settled' THEN reserved_micros ELSE 0 END),0) reservedMicros,
      coalesce(sum(cost_kind='reserved'),0) unknown
      FROM reservations WHERE ${field}=? AND admitted_at>=?${provider?' AND provider=?':''}`);
    statement.setReadBigInts(true);
    const row=statement.get(key,since,...(provider?[provider]:[]))!;
    // All admission caps are well below JS safe micro-dollar precision. An
    // unexpectedly larger total remains over-budget; never fail a read.
    return Object.fromEntries(Object.entries(row).map(([k,v])=>[k,Number(v)])) as Aggregate;
  }
  routeRequestsToday(route:string){return this.aggregate('route',route,iso().slice(0,10)).requests;}
  hasUnsettledPriorDay(provider:string,day=iso().slice(0,10)){
    return !!this.db.prepare("SELECT 1 FROM reservations WHERE provider=? AND state<>'settled' AND admitted_at<? LIMIT 1").get(provider,day);
  }
  reserve(opts:{id?:string;provider:string;route:string;routeDailyLimit:number;reservationUsd:number}):string{
    // Caller wraps this and any associated job insert in a single transaction.
    if(!this.healthy)throw new HttpError(503,'Usage ledger is unhealthy; restart and inspect database');
    this.maintenance();
    const p=this.policy(opts.provider), now=iso(), day=now.slice(0,10), month=now.slice(0,7);
    if(p.paused)throw new HttpError(429,'Provider is paused','budget_exceeded');
    const d=this.aggregate('provider',opts.provider,day),m=this.aggregate('provider',opts.provider,month);
    const reject=(reason:string)=>{throw new HttpError(429,reason,'budget_exceeded');};
    if(d.requests>=p.dailyRequests||m.requests>=p.monthlyRequests)reject('Provider request budget exhausted');
    if(this.aggregate('route',opts.route,day).requests>=opts.routeDailyLimit)reject('Route daily request limit exhausted');
    const micros=p.billing==='metered'?toMicros(opts.reservationUsd):0;
    if(p.billing==='metered'&&(!validMoney(opts.reservationUsd)||micros<=0))throw new HttpError(503,'Metered route has no positive cost reservation');
    for(const [a,cap] of [[d,p.dailyUsd],[m,p.monthlyUsd]] as const){
      if(cap!==undefined && a.chargedMicros+a.reservedMicros+micros>capMicros(cap))reject('Provider dollar budget exhausted');
    }
    // A prior-period request still running must settle before new-period metered admission,
    // so rollover cannot hide outstanding spend.
    if(p.billing==='metered'&&this.hasUnsettledPriorDay(opts.provider,day))reject('Provider has unsettled prior-day reservations');
    const id=opts.id??randomUUID();
    this.db.prepare('INSERT INTO reservations(id,provider,route,billing,admitted_at,state,reserved_micros) VALUES(?,?,?,?,?,?,?)').run(id,opts.provider,opts.route,p.billing,now,'reserved',micros);
    return id;
  }
  markRunning(id:string){this.db.prepare("UPDATE reservations SET state='running' WHERE id=? AND state='reserved'").run(id);}
  settle(id:string,charge:Charge){
    const row=this.db.prepare('SELECT * FROM reservations WHERE id=?').get(id) as unknown as Reservation|undefined;
    if(!row||row.state==='settled')return;
    const started=row.state==='running';
    const reported=validMoney(charge.usage?.costUsd)?toMicros(charge.usage.costUsd):0;
    const known=validMoney(charge.chargeUsd);
    const knownMicros=known?toMicros(charge.chargeUsd!):0;
    const complete=charge.outcome==='succeeded'&&known&&knownMicros>0&&!charge.uncertain;
    const chargeMicros=row.billing==='metered'&&started?(complete?knownMicros:Math.max(knownMicros,row.reserved_micros)):0;
    const kind=row.billing==='metered'&&started?(complete||knownMicros>row.reserved_micros?charge.kind??'estimated':'reserved'):'none';
    this.db.prepare(`UPDATE reservations SET state='settled',outcome=?,charged_micros=?,cost_kind=?,input_tokens=?,
      output_tokens=?,cached_tokens=?,reported_micros=?,settled_at=? WHERE id=?`).run(charge.outcome,chargeMicros,kind,token(charge.usage?.inputTokens),token(charge.usage?.outputTokens),token(charge.usage?.cachedInputTokens),reported,iso(),id);
  }
  insertJob(id:string,view:object,hash:string|null,key:string|null){
    this.db.prepare('INSERT INTO jobs(id,view,updated_at,request_hash,idempotency_key) VALUES(?,?,?,?,?)').run(id,JSON.stringify(view),iso(),hash,key);
    if(key!==null&&hash!==null)this.db.prepare('INSERT INTO job_idempotency(key,id,request_hash) VALUES(?,?,?)').run(key,id,hash);
  }
  saveJob(id:string,view:object){this.db.prepare('UPDATE jobs SET view=?,updated_at=? WHERE id=?').run(JSON.stringify(view),iso(),id);}
  listJobs(status:'all'|'active'|'queued'|'running'|'succeeded'|'failed'|'cancelled'|'timed_out'|'interrupted'='all',limit=100){
    // Select metadata only; avoid materializing retained result text in listings.
    const where=status==='all'?'':status==='active'?"WHERE json_extract(view,'$.status') IN ('queued','running')":"WHERE json_extract(view,'$.status')=?";
    const sql=`SELECT id,json_extract(view,'$.provider') provider,json_extract(view,'$.project') project,
      json_extract(view,'$.model') model,json_extract(view,'$.mode') mode,json_extract(view,'$.status') status,
      json_extract(view,'$.createdAt') createdAt,json_extract(view,'$.startedAt') startedAt,
      json_extract(view,'$.finishedAt') finishedAt,updated_at updatedAt
      FROM jobs ${where}
      ORDER BY CASE json_extract(view,'$.status') WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END,updated_at DESC,id DESC LIMIT ?`;
    return this.db.prepare(sql).all(...(status==='all'||status==='active'?[]:[status]),limit).map(r=>({...r}));
  }
  job(id:string):JobRecord|undefined{return this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id) as unknown as JobRecord|undefined;}
  byKey(key:string):{id:string;request_hash:string;view:string|null}|undefined{return this.db.prepare('SELECT k.id,k.request_hash,j.view FROM job_idempotency k LEFT JOIN jobs j ON j.id=k.id WHERE k.key=?').get(key) as unknown as {id:string;request_hash:string;view:string|null}|undefined;}
  maintain(){if(this.healthy&&!this.closed&&this.maintainedDay!==iso().slice(0,10))this.transaction(()=>this.maintenance());}
  private maintenance(){
    const day=iso().slice(0,10);
    if(day===this.maintainedDay)return;
    const jobCutoff=new Date(Date.now()-this.config.jobRetentionDays*86400000).toISOString();
    const ledgerCutoff=new Date(Date.now()-this.config.historyRetentionDays*86400000).toISOString();
    this.db.prepare("DELETE FROM jobs WHERE updated_at<? AND json_extract(view,'$.status') NOT IN ('queued','running')").run(jobCutoff);
    this.db.prepare("DELETE FROM reservations WHERE state='settled' AND admitted_at<? AND id NOT IN (SELECT id FROM jobs)").run(ledgerCutoff);
    this.maintainedDay=day;
  }
  pruneJobs(max:number){
    const count=Number(this.db.prepare('SELECT count(*) n FROM jobs').get()?.n??0);
    const excess=count-max+1;
    if(excess>0)this.db.prepare("DELETE FROM jobs WHERE id IN (SELECT id FROM jobs WHERE json_extract(view,'$.status') NOT IN ('queued','running') ORDER BY updated_at ASC LIMIT ?)").run(excess);
  }
  private recover(){
    this.transaction(()=>{
      const outstanding=this.db.prepare("SELECT id,state,provider,route FROM reservations WHERE state<>'settled'").all() as unknown as {id:string;state:string;provider:string;route:string}[];
      for(const row of outstanding){
        if(row.state==='running'&&row.route.startsWith('cli:')&&Object.hasOwn(this.config.budgets,row.provider)){
          const previous=this.policy(row.provider), next={...previous,paused:true};
          if(!previous.paused){
            this.db.prepare('INSERT INTO budget_overrides VALUES(?,?,?) ON CONFLICT(provider) DO UPDATE SET policy=excluded.policy,updated_at=excluded.updated_at').run(row.provider,JSON.stringify(next),iso());
            this.db.prepare('INSERT INTO budget_audit(provider,old_policy,new_policy,changed_at) VALUES(?,?,?,?)').run(row.provider,JSON.stringify(previous),JSON.stringify(next),iso());
          }
        }
        this.settle(row.id,{outcome:'interrupted'});
        const job=this.job(row.id);
        if(job){const view=JSON.parse(job.view);this.saveJob(row.id,{...view,status:'interrupted',finishedAt:iso(),error:'Worker stopped before completing the job; verify workspace state before retrying'});}
      }
    });
  }
  private publicAggregate(a:Aggregate){
    const {chargedMicros,reservedMicros,reportedCostMicros,...rest}=a;
    return {...rest,chargedUsd:USD(chargedMicros),reservedUsd:USD(reservedMicros),reportedCostUsd:USD(reportedCostMicros)};
  }
  snapshot(){
    const now=iso(),day=now.slice(0,10),month=now.slice(0,7);
    const providers=Object.keys(this.config.budgets).map(id=>{
      const policy=this.policy(id),d=this.aggregate('provider',id,day),m=this.aggregate('provider',id,month);
      const daily=this.publicAggregate(d),monthly=this.publicAggregate(m);
      const remaining=(a:Aggregate,cap?:number)=>cap===undefined?null:Math.max(0,USD(capMicros(cap)-a.chargedMicros-a.reservedMicros));
      const overrun=(a:Aggregate,cap?:number)=>cap===undefined?null:Math.max(0,USD(a.chargedMicros+a.reservedMicros-capMicros(cap)));
      return {id,policy,daily,monthly,overrun:{dailyUsd:overrun(d,policy.dailyUsd),monthlyUsd:overrun(m,policy.monthlyUsd)},remaining:{dailyRequests:Math.max(0,policy.dailyRequests-daily.requests),monthlyRequests:Math.max(0,policy.monthlyRequests-monthly.requests),dailyUsd:remaining(d,policy.dailyUsd),monthlyUsd:remaining(m,policy.monthlyUsd)}};
    });
    const routes=this.db.prepare('SELECT DISTINCT route,provider FROM reservations WHERE admitted_at>=?').all(month) as unknown as {route:string;provider:string}[];
    return {dayUtc:day,monthUtc:month,providers,routes:routes.map(r=>({...r,daily:this.publicAggregate(this.aggregate('route',r.route,day,r.provider)),monthly:this.publicAggregate(this.aggregate('route',r.route,month,r.provider))})),note:'Costs are estimated, provider-reported nominal, or conservatively reserved, not invoices. Subscription balances are not available. Unknown metered runs retain reserved cost.'};
  }
  transactions(provider?:string,limit=50){
    const rows=this.db.prepare(`SELECT id,provider,route,billing,admitted_at,state,reserved_micros,charged_micros,cost_kind,outcome,input_tokens,output_tokens,cached_tokens,reported_micros,settled_at
      FROM reservations ${provider?'WHERE provider=?':''} ORDER BY admitted_at DESC,id DESC LIMIT ?`).all(...(provider?[provider]:[]),limit);
    return {transactions:rows.map(({reserved_micros,charged_micros,reported_micros,...rest})=>({...rest,reservedUsd:USD(Number(reserved_micros)),chargedUsd:USD(Number(charged_micros)),reportedCostUsd:USD(Number(reported_micros))}))};
  }
  reconcile(id:string,amount:number,reason:string){
    return this.transaction(()=>{
      const row=this.db.prepare('SELECT * FROM reservations WHERE id=?').get(id) as unknown as (Reservation&{charged_micros:number})|undefined;
      if(!row)throw new HttpError(404,'Unknown reservation');
      if(row.billing!=='metered'||row.state!=='settled')throw new HttpError(409,'Only settled metered transactions can be reconciled');
      const value=toMicros(amount);
      this.db.prepare("UPDATE reservations SET charged_micros=?,cost_kind='reconciled' WHERE id=?").run(value,id);
      this.db.prepare('INSERT INTO cost_audit(reservation_id,old_micros,new_micros,reason,changed_at) VALUES(?,?,?,?,?)').run(id,row.charged_micros,value,reason,iso());
      return {id,oldChargedUsd:USD(row.charged_micros),chargedUsd:USD(value),kind:'reconciled'};
    });
  }
  audit(){return {changes:this.db.prepare('SELECT provider,old_policy,new_policy,changed_at FROM budget_audit ORDER BY id DESC LIMIT 100').all().map(row=>({provider:row.provider,previous:JSON.parse(String(row.old_policy)),next:JSON.parse(String(row.new_policy)),changedAt:row.changed_at})),reconciliations:this.db.prepare('SELECT reservation_id,old_micros,new_micros,reason,changed_at FROM cost_audit ORDER BY id DESC LIMIT 100').all().map(row=>({id:row.reservation_id,previousUsd:USD(Number(row.old_micros)),nextUsd:USD(Number(row.new_micros)),reason:row.reason,changedAt:row.changed_at}))};}
  history(){
    const since=new Date(Date.now()-30*86400000).toISOString().slice(0,10);
    const rows=this.db.prepare(`SELECT substr(admitted_at,1,10) dayUtc,provider,count(*) requests,
      sum(input_tokens) inputTokens,sum(output_tokens) outputTokens,sum(cached_tokens) cachedInputTokens,
      total(charged_micros) chargedMicros,total(reported_micros) reportedMicros,
      sum(CASE WHEN state<>'settled' THEN reserved_micros ELSE 0 END) reservedMicros,
      sum(state='settled' AND outcome<>'succeeded') failed
      FROM reservations WHERE admitted_at>=? GROUP BY dayUtc,provider ORDER BY dayUtc,provider`).all(since) as unknown as {dayUtc:string;provider:string;requests:number;inputTokens:number;outputTokens:number;cachedInputTokens:number;chargedMicros:number;reportedMicros:number;reservedMicros:number;failed:number}[];
    return {days:31,rows:rows.map(({chargedMicros,reportedMicros,reservedMicros,...rest})=>({...rest,chargedUsd:USD(chargedMicros),reportedCostUsd:USD(reportedMicros),reservedUsd:USD(reservedMicros)}))};
  }
  close(){if(this.closed)return;this.closed=true;this.db.close();this.lock?.close();}
}
