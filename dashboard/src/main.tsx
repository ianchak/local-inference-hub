import { createRoot } from 'react-dom/client';
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { FormEvent, CSSProperties } from 'react';
import { Activity, LayoutDashboard, Server, ListTodo, ChartNoAxesCombined, Settings2, RefreshCw, LogOut, CircleDollarSign, Cpu, Zap, Clock, AlertCircle, Search, X, Database, ShieldCheck, Menu, LockKeyhole, Terminal, Radio, Wallet, ChevronDown, ChevronUp, ArrowUpRight, Check, CircleHelp, Cable } from 'lucide-react';
import type { Snapshot, Session, Period, Provider, Policy, HistoryRow, Job, Connection, Plan } from './types';
import './style.css';

const money=(n:number|null|undefined)=>n==null?'—':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:n!==0&&Math.abs(n)<0.01?4:2,maximumFractionDigits:n!==0&&Math.abs(n)<0.01?6:2}).format(n);
const number=(n:number)=>new Intl.NumberFormat('en-US').format(n);
const compact=(n:number)=>new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1}).format(n);
const fmtDate=(date:string)=>new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(date));
const fmtTime=(date:string)=>new Intl.DateTimeFormat('en-US',{hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(new Date(date));
const elapsed=(from:string,to:string)=>{
  const sec=Math.max(0,Math.floor((Date.parse(to)-Date.parse(from))/1000));
  return sec<60?sec+'s':sec<3600?Math.floor(sec/60)+'m '+sec%60+'s':sec<86400?Math.floor(sec/3600)+'h '+Math.floor(sec%3600/60)+'m':Math.floor(sec/86400)+'d '+Math.floor(sec%86400/3600)+'h';
};
const titleCase=(s:string)=>s.replace(/[-_]/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
const providerName=(id:string)=>({'codex':'Codex','claude':'Claude Code','local':'Local inference','openai-api':'OpenAI API','anthropic-api':'Anthropic API'} as Record<string,string>)[id]??titleCase(id);
const COLORS=['#58cba7','#808cfb','#eebc78','#62adf7','#df92d7','#9ea9bf','#b8d869','#ec8b92'];
const colorFor=(id:string,providers:Provider[])=>COLORS[Math.max(0,providers.findIndex(p=>p.id===id))%COLORS.length];
const label=(s:string)=>({configured:'Configured',missing_configuration:'Setup needed',budget_exhausted:'Limit reached',ledger_unavailable:'Ledger unavailable',paused:'Paused',signed_out:'Signed out',plan_limit:'Plan limit reached'} as Record<string,string>)[s]??titleCase(s);
const statusTone=(s:string)=>['configured','succeeded'].includes(s)?'good':['running'].includes(s)?'blue':['failed','interrupted','timed_out','ledger_unavailable','budget_exhausted','signed_out','plan_limit'].includes(s)?'bad':['paused','queued','missing_configuration'].includes(s)?'warn':'muted';
class ApiError extends Error{status:number;constructor(status:number,message:string){super(message);this.status=status;}}
async function api<T>(path:string,init?:RequestInit):Promise<T>{
  const response=await fetch('/dashboard/api/'+path,{...init,signal:init?.signal??AbortSignal.timeout(15000),credentials:'same-origin',cache:'no-store',headers:{...(init?.body?{'content-type':'application/json'}:{}),...init?.headers}});
  const body=await response.json().catch(()=>({}));
  if(!response.ok)throw new ApiError(response.status,body.error?.message??'Request failed ('+response.status+')');
  return body as T;
}
function Logo(){return <div className="brand"><div className="brand-mark"><Activity size={25} strokeWidth={2.2}/></div><div><strong>Inference Hub</strong><span>Local inference gateway</span></div></div>;}
function Pill({status,text}:{status:string;text?:string}){return <span className={'pill '+statusTone(status)}><i/>{text??label(status)}</span>;}
function Login({onLogin}:{onLogin:(session:Session)=>void}){
  const [password,setPassword]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function submit(e:FormEvent){e.preventDefault();setError('');setBusy(true);try{const s=await api<Session>('login',{method:'POST',body:JSON.stringify({password})});setPassword('');onLogin(s);}catch(e){setError(e instanceof Error?e.message:'Sign-in failed');}finally{setBusy(false);}}
  return <main className="login-page"><div className="login-ambient"/><section className="login-card"><Logo/><div className="login-icon"><LockKeyhole size={28}/></div><h1>Sign in to your hub</h1><p>Monitor inference usage, manage provider budgets and inspect jobs using your dashboard password.</p><form onSubmit={submit}><label htmlFor="password">Dashboard password</label><input id="password" autoComplete="current-password" type="password" value={password} onChange={e=>setPassword(e.target.value)} required autoFocus placeholder="Enter dashboard password"/>{error&&<div className="alert error" role="alert"><AlertCircle size={16}/>{error}</div>}<button className="primary full" disabled={busy||!password}>{busy?'Signing in…':'Sign in'}<ArrowUpRight size={17}/></button></form><div className="login-footer"><ShieldCheck size={16}/> Private gateway · Secure session</div></section></main>;
}
function Loading(){return <main className="login-page"><div className="loading"><RefreshCw className="spin" size={23}/> Connecting to hub…</div></main>;}
function Metric({icon:Icon,label,value,detail,accent}:{icon:typeof Activity;label:string;value:string;detail:string;accent:string}){
  return <div className="metric"><div className="metric-top"><span>{label}</span><div className={'metric-icon '+accent}><Icon size={19}/></div></div><div className="metric-value">{value}</div><span className="metric-detail">{detail}</span></div>;
}
function Progress({value,max,kind='requests',stop=max,name=kind==='usd'?'Budget used':'Request allowance used'}:{value:number;max:number;kind?:string;stop?:number;name?:string}){
  const pct=max>0?Math.min(value/max*100,100):value>0?100:0;
  const tone=max>0&&value>=stop||max===0?'danger':pct>=80?'warning':kind==='usd'?'money':'normal';
  return <div className="progress" role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}><div className={tone} style={{width:pct+'%'}}/></div>;
}
/** How full the subscription is, for the limits that stop jobs. */
function PlanBars({plan}:{plan:Plan}){
  return <div className="plan-bars">{plan.limits.filter(l=>l.stopsJobs).slice(0,2).map(l=><div key={l.name} title={l.resetsAt?'Resets '+fmtDate(l.resetsAt):undefined}>
    <div className="plan-line"><span>{l.name}</span><strong>{Math.round(l.usedPercent)}% used</strong></div><Progress value={l.usedPercent} max={100} stop={plan.stopsAt} name={'Plan used: '+l.name}/>
    {l.resetsAt&&l.usedPercent>=plan.stopsAt&&<small>Resets {fmtDate(l.resetsAt)}</small>}</div>)}</div>;
}
function PlanDetails({plan,name,now}:{plan:Plan;name:string;now:string}){
  return <div className="plan-details"><div className="detail-grid">{plan.limits.map(l=><div key={l.name}><span>{l.name}</span><strong>{Math.round(l.usedPercent)}% used</strong>
    <small>{[l.resetsAt?'resets '+fmtDate(l.resetsAt):'',l.stopsJobs?'':'for one model only'].filter(Boolean).join(' · ')}</small></div>)}</div>
    <p>Plan usage as {name} reports it, {elapsed(plan.checkedAt,now)} ago. Jobs stop at {plan.stopsAt}%{plan.paidBeyond?', before this plan goes on with paid usage':''}.</p></div>;
}
function ProviderRows({snap,period,onEdit,readOnly}:{snap:Snapshot;period:Period;onEdit:(p:Provider)=>void;readOnly:boolean}){
  const [expanded,setExpanded]=useState<Set<string>>(new Set());
  const toggle=(id:string)=>setExpanded(old=>{const next=new Set(old);next.has(id)?next.delete(id):next.add(id);return next;});
  const pList=snap.usage.providers;
  return <section className="panel provider-panel" id="providers">
    <div className="panel-heading"><div><h2>Providers & budgets</h2><p>{pList.length} configured budget {pList.length===1?'group':'groups'} · {period==='daily'?'Today':'This month'} (UTC)</p></div><Wallet size={20} className="heading-icon"/></div>
    {pList.length===0?<div className="empty"><Server size={28}/><strong>No provider budgets configured</strong><p>Add budget groups to the gateway configuration.</p></div>:<div className="provider-list">
      <div className="provider-head"><span>Provider</span><span>Request allowance</span><span>Spend or plan usage</span><span/></div>
      {pList.map(p=>{
        const a=p[period],routes=snap.providers.filter(r=>r.budgetProvider===p.id);
        const status=p.policy.paused?'paused':routes.length===0?'disabled':routes.some(r=>r.available)?'configured':routes.some(r=>r.status==='budget_exhausted')?'budget_exhausted':routes[0].status;
        const max=period==='daily'?p.policy.dailyRequests:p.policy.monthlyRequests;
        const rest=period==='daily'?p.remaining.dailyRequests:p.remaining.monthlyRequests;
        const cap=period==='daily'?p.policy.dailyUsd:p.policy.monthlyUsd;
        const remaining=period==='daily'?p.remaining.dailyUsd:p.remaining.monthlyUsd;
        const spend=a.chargedUsd+a.reservedUsd;
        const open=expanded.has(p.id),plan=routes.find(r=>r.plan)?.plan;
        return <div key={p.id} className="provider-block">
          <div className="provider-row">
            <div className="provider-ident"><div className="provider-avatar" style={{'--provider-color':colorFor(p.id,pList)} as CSSProperties}>{p.policy.billing==='local'?<Cpu size={21}/>:p.policy.billing==='subscription'?<Terminal size={20}/>:<Zap size={21}/>}</div><div className="provider-name"><strong>{providerName(p.id)}</strong><Pill status={status} text={status==='disabled'?'No enabled routes':undefined}/></div></div>
            <div className="allowance"><div className="row-label"><strong>{number(rest)}</strong><span>of {number(max)} left</span></div><Progress value={a.requests} max={max}/><small>{number(a.requests)} admitted</small></div>
            <div className="allowance spend">{p.policy.billing==='metered'?<><div className="row-label"><strong>{remaining===null?money(spend):money(remaining)}</strong><span>{cap===undefined?'used · no cap':'of '+money(cap)+' left'}</span></div>{cap!==undefined&&<Progress value={spend} max={cap} kind="usd"/>}<small>{money(a.chargedUsd)} charged · {money(a.reservedUsd)} held</small></>:plan?<PlanBars plan={plan}/>:<><div className="billing-label">{p.policy.billing==='subscription'?'Subscription':'Local compute'}</div><small>{p.policy.billing==='subscription'?(a.reportedCostUsd>0?money(a.reportedCostUsd)+' nominal cost':'Plan usage unknown'):'No API charges'}</small></>}</div>
            <div className="provider-actions"><button className="edit-button" disabled={readOnly} title={readOnly?"Reconnect to a healthy hub before editing":undefined} onClick={()=>onEdit(p)} aria-label={'Edit '+providerName(p.id)+' budget'}><Settings2 size={16}/><span>Edit</span></button><button className="icon-button details-btn" onClick={()=>toggle(p.id)} aria-expanded={open} aria-label={(open?'Hide':'Show')+' '+providerName(p.id)+' details'}>{open?<ChevronUp size={18}/>:<ChevronDown size={18}/>}</button></div>
          </div>
          {open&&<div className="provider-expanded">{plan&&<PlanDetails plan={plan} name={providerName(p.id)} now={snap.generatedAt}/>}<div className="detail-grid"><div><span>Input tokens</span><strong>{number(a.inputTokens)}</strong></div><div><span>Output tokens</span><strong>{number(a.outputTokens)}</strong></div><div><span>Failed / throttled</span><strong>{number(a.failed)} / {number(a.rateLimited)}</strong></div><div><span>Unknown-cost runs</span><strong>{number(a.unknown)}</strong></div></div><div className="route-list">{routes.length?routes.map(r=><div key={r.route+':'+r.id}><span>{r.route==='cli'?'CLI':'API'} · {r.id}{r.routeDailyRequestsRemaining!==undefined?' · '+number(r.routeDailyRequestsRemaining)+' today left':''}{r.models?.length?' · jobs may ask for '+r.models.join(', '):''}</span><Pill status={r.status}/></div>):<span>No enabled routes mapped to this group.</span>}</div></div>}
        </div>;
      })}
    </div>}
    <div className="panel-footer"><CircleHelp size={15}/><span>Request limits are gateway allowances. Plan usage comes from the CLIs. Metered costs are estimated or reconciled, not live invoices.</span></div>
  </section>;
}
type ChartMetric='requests'|'tokens'|'cost';
function ActivityChart({snap}:{snap:Snapshot}){
  const [metric,setMetric]=useState<ChartMetric>('requests'),[selected,setSelected]=useState<string|null>(null);
  const pList=snap.usage.providers;
  const dates=useMemo(()=>Array.from({length:14},(_,i)=>new Date(Date.parse(snap.usage.dayUtc+'T00:00:00Z')-(13-i)*86400000).toISOString().slice(0,10)),[snap.usage.dayUtc]);
  const actual=(r:HistoryRow)=>metric==='requests'?r.requests:metric==='tokens'?r.inputTokens+r.outputTokens:r.chargedUsd;
  const group=dates.map(day=>({day,values:snap.history.rows.filter(r=>r.dayUtc===day).map(r=>({provider:r.provider,value:actual(r)}))}));
  const total=(v:typeof group[number])=>v.values.reduce((n,r)=>n+r.value,0);
  const max=Math.max(metric==='cost'?0.01:1,...group.map(total));
  const formatted=(v:number)=>metric==='cost'?money(v):compact(v);
  const details=group.find(v=>v.day===selected)??group[group.length-1];
  const legendIds=[...new Set([...pList.map(p=>p.id),...snap.history.rows.map(r=>r.provider)])];
  return <section className="panel activity-panel" id="activity">
    <div className="panel-heading"><div><h2>Usage activity</h2><p>Last 14 UTC days</p></div><ChartNoAxesCombined className="heading-icon" size={20}/></div>
    <div className="chart-tabs" role="group" aria-label="Activity metric">{(['requests','tokens','cost'] as const).map(x=><button key={x} className={metric===x?'selected':''} aria-pressed={metric===x} onClick={()=>setMetric(x)}>{x==='cost'?'Cost':titleCase(x)}</button>)}</div>
    <div className="chart-summary"><strong>{formatted(group.reduce((sum,g)=>sum+total(g),0))}</strong><span>{metric==='cost'?'estimated / reconciled charge':metric==='tokens'?'recorded tokens':'admitted requests'}</span></div>
    <div className="chart"><div className="y-axis">{[1,.5,0].map((n,i)=><span key={i}>{formatted(max*n)}</span>)}</div><div className="chart-body"><div className="grid-lines"><i/><i/><i/></div><div className="bars">
      {group.map(g=><button className={'bar-column '+(details.day===g.day?'active':'')} key={g.day} onClick={()=>setSelected(g.day)} title={g.day+': '+formatted(total(g))} aria-label={g.day+': '+formatted(total(g))} aria-pressed={details.day===g.day}>
        <span className="bar-stack" style={{height:Math.max(total(g)>0?total(g)/max*100:0,0)+'%'}}>{g.values.filter(v=>v.value>0).map(v=><i key={v.provider} style={{height:v.value/Math.max(total(g),1e-12)*100+'%',background:colorFor(v.provider,pList)}}/>)}</span>{total(g)===0&&<i className="zero-bar"/>}
      </button>)}</div></div></div>
    <div className="chart-x"><span>{dates[0].slice(5).replace('-','/')}</span><span>{dates[6].slice(5).replace('-','/')}</span><span>{dates[13].slice(5).replace('-','/')}</span></div>
    <div className="chart-detail"><span>{details.day} UTC</span><strong>{formatted(total(details))}</strong></div>
    {legendIds.length>0&&<div className="legend">{legendIds.map(id=><span key={id}><i style={{background:colorFor(id,pList)}}/>{providerName(id)}</span>)}</div>}
    <div className="panel-footer"><Clock size={15}/><span>Selected dates use UTC admission time.</span></div>
  </section>;
}
const duration=(job:Job,now:string)=>elapsed(job.startedAt??job.createdAt,job.finishedAt??now);
const CONNECTION:Record<Connection['state'],{text:string;tone:string}>={connected:{text:'Connected',tone:'configured'},connecting:{text:'Connecting',tone:'queued'},disconnected:{text:'Not connected',tone:'failed'},stopped:{text:'Not running',tone:'paused'}};
/** The connection that `local-inference-hub connect` keeps to a server. Hidden while none is set up. */
function ConnectionPanel({c,now}:{c:Connection;now:string}){
  const up=c.state==='connected',{text,tone}=CONNECTION[c.state];
  return <section className="panel" id="connection" aria-labelledby="connection-title">
    <div className="panel-heading"><div><h2 id="connection-title">Server connection</h2><p>{up?'Services on '+c.server+' can use this hub':'Services on '+c.server+' cannot use this hub now'}</p></div><Pill status={tone} text={text}/></div>
    <div className="connection-body"><div className="detail-grid connection-grid">
      <div><span>{up?'Connected for':'In this state for'}</span><strong>{c.since?elapsed(c.since,now):'—'}</strong>{c.since&&<small>since {fmtDate(c.since)}</small>}</div>
      <div><span>Server</span><strong>{c.server}{c.port===22?'':':'+c.port}</strong><small>as {c.account}</small></div>
      <div><span>Socket on the server</span><strong className="socket">{c.socket}</strong></div>
      <div><span>Reconnected</span><strong>{number(c.reconnects)} {c.reconnects===1?'time':'times'}</strong>{c.startedAt&&<small>since {fmtDate(c.startedAt)}</small>}</div>
    </div>
    {c.state==='stopped'?<div className="alert note"><CircleHelp size={16}/><span>Nothing keeps the connection open. Run <code>local-inference-hub connect</code> in the hub's state directory.</span></div>
      :c.lastProblem&&<div className={'alert '+(up?'note':'error')}><AlertCircle size={16}/><span>{up?'Last problem':'Problem'}, {fmtDate(c.lastProblem.at)}: {c.lastProblem.reason}.</span></div>}
    </div>
    <div className="panel-footer"><ShieldCheck size={15}/><span>This machine opens the connection. No port is open here, and requests still need the worker token.</span></div>
  </section>;
}
function JobsPanel({snap}:{snap:Snapshot}){
  const [filter,setFilter]=useState<'all'|'active'|'finished'>('all'),[query,setQuery]=useState('');
  const list=[...snap.activeJobs,...snap.jobs.filter(j=>!snap.activeJobs.some(a=>a.id===j.id))];
  const filtered=list.filter(j=>(filter==='all'||(filter==='active'?['running','queued'].includes(j.status):!['running','queued'].includes(j.status)))&&(!query||[j.id,j.provider,j.project,j.model,j.status].some(v=>v?.toLowerCase().includes(query.toLowerCase()))));
  return <section className="panel jobs-panel" id="jobs">
    <div className="panel-heading job-heading"><div><h2>Agent jobs</h2><p>Running and recently retained CLI jobs</p></div><div className="job-controls"><div className="search"><Search size={16}/><input aria-label="Search jobs" placeholder="Search jobs…" value={query} onChange={e=>setQuery(e.target.value)}/></div><div className="segmented" role="group" aria-label="Filter jobs">{(['all','active','finished'] as const).map(f=><button key={f} className={f===filter?'selected':''} onClick={()=>setFilter(f)} aria-pressed={f===filter}>{titleCase(f)}</button>)}</div></div></div>
    {filtered.length>0?<div className="table-scroll"><table><thead><tr><th>Job ID</th><th>Provider</th><th>Project</th><th>Status</th><th>Submitted</th><th>Elapsed</th></tr></thead><tbody>{filtered.map(j=><tr key={j.id}><td><code title={j.id}>{j.id.slice(0,8)}</code></td><td>{providerName(j.provider)}{j.model&&<small className="job-model">{j.model}</small>}</td><td>{j.project}</td><td><Pill status={j.status}/></td><td>{fmtDate(j.createdAt)}</td><td>{duration(j,snap.generatedAt)}</td></tr>)}</tbody></table></div>:<div className="empty jobs-empty"><div className="empty-icon"><ListTodo size={24}/></div><div><strong>{list.length?'No matching jobs':'No agent jobs yet'}</strong><p>{list.length?'Try changing the status filter or search.':'Queued and running Codex or Claude Code jobs will appear here as soon as the studio submits them.'}</p></div></div>}
    <div className="panel-footer"><Database size={15}/><span>Showing {number(filtered.length)} retained {filtered.length===1?'job':'jobs'} · job metadata only</span></div>
  </section>;
}
function BudgetModal({provider,onClose,onSave,busy,error,readOnly}:{provider:Provider;onClose:()=>void;onSave:(limits:Omit<Policy,'billing'>)=>Promise<void>;busy:boolean;error:string;readOnly:boolean}){
  const p=provider.policy;
  const [daily,setDaily]=useState(String(p.dailyRequests)),[monthly,setMonthly]=useState(String(p.monthlyRequests)),[dailyUsd,setDailyUsd]=useState(p.dailyUsd===undefined?'':String(p.dailyUsd)),[monthlyUsd,setMonthlyUsd]=useState(p.monthlyUsd===undefined?'':String(p.monthlyUsd)),[paused,setPaused]=useState(p.paused);
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{dialog.current?.showModal();return()=>dialog.current?.close();},[]);
  const validCount=(v:string)=>v.trim()!==''&&Number.isInteger(Number(v))&&Number(v)>=0&&Number(v)<=10_000_000;
  const validMoney=(v:string)=>v.trim()!==''&&Number.isFinite(Number(v))&&Number(v)>=0&&Number(v)<=1_000_000;
  const valid=validCount(daily)&&validCount(monthly)&&(p.billing!=='metered'||(validMoney(monthlyUsd)&&(dailyUsd===''||validMoney(dailyUsd))));
  async function save(e:FormEvent){e.preventDefault();if(!valid||busy||readOnly)return;await onSave({dailyRequests:Number(daily),monthlyRequests:Number(monthly),paused,...(p.billing==='metered'?{monthlyUsd:Number(monthlyUsd),...(dailyUsd===''?{}:{dailyUsd:Number(dailyUsd)})}:{})});}
  return <dialog ref={dialog} onCancel={e=>{e.preventDefault();if(!busy)onClose();}} className="budget-dialog">
    <div className="modal-header"><div><span className="eyebrow">{titleCase(p.billing)} budget</span><h2>Edit {providerName(provider.id)} limits</h2></div><button className="icon-button" disabled={busy} onClick={onClose} aria-label="Close dialog"><X size={21}/></button></div>
    <div className="modal-current"><div><span>Today's requests</span><strong>{number(provider.daily.requests)}</strong></div><div><span>Monthly requests</span><strong>{number(provider.monthly.requests)}</strong></div>{p.billing==='metered'&&<div><span>Monthly held + charged</span><strong>{money(provider.monthly.chargedUsd+provider.monthly.reservedUsd)}</strong></div>}</div>
    <form onSubmit={save}><div className="form-grid"><div><label htmlFor="daily-requests">Daily request limit</label><input id="daily-requests" type="number" min={0} max={10_000_000} step={1} required value={daily} onChange={e=>setDaily(e.target.value)}/></div><div><label htmlFor="monthly-requests">Monthly request limit</label><input id="monthly-requests" type="number" min={0} max={10_000_000} step={1} required value={monthly} onChange={e=>setMonthly(e.target.value)}/></div>{p.billing==='metered'&&<><div><label htmlFor="daily-usd">Daily USD limit (optional)</label><div className="currency-input"><span>$</span><input id="daily-usd" type="number" min={0} max={1_000_000} step="any" placeholder="No daily cap" value={dailyUsd} onChange={e=>setDailyUsd(e.target.value)}/></div></div><div><label htmlFor="monthly-usd">Monthly USD limit</label><div className="currency-input"><span>$</span><input id="monthly-usd" type="number" min={0} max={1_000_000} step="any" required value={monthlyUsd} onChange={e=>setMonthlyUsd(e.target.value)}/></div></div></>}</div>
    <label className="pause-row"><div><strong>Pause provider</strong><span>Cancel queued jobs and block new admissions. Running work may finish.</span></div><input type="checkbox" checked={paused} onChange={e=>setPaused(e.target.checked)} className="switch"/></label>
    <div className="alert note"><CircleHelp size={17}/>{p.billing==='metered'?'Limits control gateway estimates and reservations, not the exact vendor invoice. In-flight requests may complete after a limit is lowered.':'These limits govern gateway requests, not the vendor’s subscription balance. Zero blocks new requests.'}</div>
    {readOnly&&<div className="alert error" role="alert"><AlertCircle size={16}/>Hub unavailable. Reconnect before saving changes.</div>}
    {error&&<div className="alert error" role="alert"><AlertCircle size={16}/>{error}</div>}
    <div className="modal-actions"><button type="button" className="secondary" disabled={busy} onClick={onClose}>Cancel</button><button className="primary" disabled={!valid||busy||readOnly}>{busy?'Saving…':'Save limits'}<Check size={17}/></button></div></form>
  </dialog>;
}
function Dashboard({session,onLogout}:{session:Session;onLogout:()=>void}){
  const [snap,setSnap]=useState<Snapshot|null>(null),[period,setPeriod]=useState<Period>('monthly'),[error,setError]=useState(''),[loading,setLoading]=useState(false),[editing,setEditing]=useState<Provider|null>(null),[saveError,setSaveError]=useState(''),[saving,setSaving]=useState(false),[toast,setToast]=useState(''),[mobile,setMobile]=useState(false),[nav,setNav]=useState('overview');
  const inFlight=useRef<Promise<void>|null>(null);
  const refresh=useCallback(()=>{
    if(inFlight.current)return inFlight.current;
    setLoading(true);
    const request=(async()=>{try{const data=await api<Snapshot>('snapshot');setSnap(data);setError('');}catch(e){if(e instanceof ApiError&&e.status===401){onLogout();return;}setError(e instanceof Error?e.message:'Could not refresh data');}finally{inFlight.current=null;setLoading(false);}})();
    inFlight.current=request;return request;
  },[onLogout]);
  useEffect(()=>{void refresh();const timer=setInterval(()=>{if(!document.hidden)void refresh();},5000);return()=>clearInterval(timer);},[refresh]);
  useEffect(()=>{if(!toast)return;const t=setTimeout(()=>setToast(''),4000);return()=>clearTimeout(t);},[toast]);
  const csrf:Record<string,string>=session.csrf===null?{}:{'x-csrf-token':session.csrf};
  const logout=async()=>{try{await api('logout',{method:'POST',headers:csrf});onLogout();}catch(e){if(e instanceof ApiError&&e.status===401)onLogout();else setError('Sign-out failed. Try again.');}};
  const readOnly=!!error||!snap?.healthy||!!snap?.closing;
  // The corner speaks up only when something is wrong.
  const trouble=error?'Updates paused':snap?.closing?'Hub stopping':snap&&!snap.healthy?'Degraded':'';
  const save=async(limits:Omit<Policy,'billing'>)=>{if(!editing||readOnly)return;setSaving(true);setSaveError('');try{await api('budgets/'+encodeURIComponent(editing.id),{method:'PUT',headers:csrf,body:JSON.stringify({expected:editing.policy,limits})});setToast(providerName(editing.id)+' budget updated');setEditing(null);await inFlight.current;await refresh();}catch(e){if(e instanceof ApiError&&e.status===401)onLogout();else setSaveError(e instanceof Error?e.message:'Could not update budget');}finally{setSaving(false);}};
  const pList=snap?.usage.providers??[],totals=pList.reduce((t,p)=>{const a=p[period];return {requests:t.requests+a.requests,tokens:t.tokens+a.inputTokens+a.outputTokens,spent:t.spent+a.chargedUsd,held:t.held+a.reservedUsd,failed:t.failed+a.failed};},{requests:0,tokens:0,spent:0,held:0,failed:0});
  const active=snap?(snap.stats.running+snap.stats.inferenceRunning):0;
  const navItems=[{id:'overview',name:'Overview',icon:LayoutDashboard},{id:'providers',name:'Providers & budgets',icon:Server},{id:'activity',name:'Usage activity',icon:ChartNoAxesCombined},{id:'jobs',name:'Agent jobs',icon:ListTodo},...(snap?.connection?[{id:'connection',name:'Server connection',icon:Cable}]:[])];
  return <div className="app-shell">
    <aside className={'sidebar '+(mobile?'mobile-open':'')}><div><Logo/><div className="nav-caption">Workspace</div><nav>{navItems.map(({id,name,icon:Icon})=><a href={'#'+id} key={id} onClick={()=>{setNav(id);setMobile(false);}} className={nav===id?'active':''} aria-current={nav===id?'location':undefined}><Icon size={19}/>{name}{id==='jobs'&&snap&&snap.stats.running+snap.stats.queued>0&&<span className="nav-count">{snap.stats.running+snap.stats.queued}</span>}</a>)}</nav></div><div className="sidebar-bottom"><div className="worker-card"><div className="worker-icon"><Server size={19}/></div><div><strong>Hub server</strong><span><i className={'live-dot '+(error||!snap?.healthy?'offline':'')}/>{error?'Disconnected':snap?.closing?'Stopping':snap&&!snap.healthy?'Degraded':snap?'Connected':'Connecting'}</span></div></div>{session.csrf!==null&&<button className="signout" onClick={logout}><LogOut size={18}/> Sign out</button>}<div className="version">Local Inference Hub</div></div></aside>
    {mobile&&<button className="mobile-backdrop" aria-label="Close navigation" onClick={()=>setMobile(false)}/>}
    <main className="main" id="overview">
      <header className="topbar"><div className="breadcrumb"><button className="icon-button mobile-menu" onClick={()=>setMobile(!mobile)} aria-label="Open navigation"><Menu size={23}/></button><span>Workspace</span><span className="crumb-slash">/</span><strong>Control center</strong></div><div className="top-actions">{trouble&&<span className="connection disconnected"><i className="live-dot"/>{trouble}</span>}<button className="secondary refresh-btn" onClick={()=>void refresh()} disabled={loading}><RefreshCw size={17} className={loading?'spin':''}/><span>Refresh</span></button></div></header>
      <div className="content"><div className="page-title"><div><h1>Inference overview</h1><p>Monitor your AI providers, budget utilization and agent workloads.</p></div><div className="period-control"><span>Reporting period</span><div className="segmented" role="group" aria-label="Reporting period"><button className={period==='daily'?'selected':''} aria-pressed={period==='daily'} onClick={()=>setPeriod('daily')}>Today</button><button className={period==='monthly'?'selected':''} aria-pressed={period==='monthly'} onClick={()=>setPeriod('monthly')}>This month</button></div></div></div>
      {error&&<div className="alert error stale" role="alert"><AlertCircle size={18}/><span>{error}. {snap?'Showing last successful snapshot.':''}</span><button className="text-button" onClick={()=>void refresh()}>Retry</button></div>}
      {!snap?<div className="panel initial-loading"><RefreshCw className="spin" size={22}/> {error?'Waiting for the hub to reconnect…':'Loading live data…'}</div>:<>
        <div className="metrics"><Metric icon={Activity} label="Requests admitted" value={number(totals.requests)} detail={number(totals.failed)+' failed · '+pList.length+' budget groups'} accent="green"/><Metric icon={CircleDollarSign} label="Metered cost" value={money(totals.spent)} detail={money(totals.held)+' currently reserved'} accent="purple"/><Metric icon={Zap} label="Recorded tokens" value={compact(totals.tokens)} detail="Input + output · reported usage" accent="blue"/><Metric icon={Radio} label="Active workloads" value={number(active)} detail={snap.stats.running+' CLI · '+snap.stats.inferenceRunning+' inference · '+snap.stats.queued+' queued'} accent="amber"/></div>
        <div className="main-grid"><ProviderRows snap={snap} period={period} readOnly={readOnly} onEdit={p=>{setEditing(p);setSaveError('');}}/><ActivityChart snap={snap}/></div>
        <div className="queue-strip"><div className="queue-item"><div className="queue-icon qi-running"><Activity size={20}/></div><div><span>Running CLI</span><strong>{snap.stats.running}</strong></div></div><div className="queue-item"><div className="queue-icon qi-queued"><Clock size={20}/></div><div><span>Queued jobs</span><strong>{snap.stats.queued}</strong></div></div><div className="queue-item"><div className="queue-icon qi-api"><Zap size={20}/></div><div><span>Inference in flight</span><strong>{snap.stats.inferenceRunning}</strong></div></div><div className="queue-item"><div className="queue-icon qi-db"><ShieldCheck size={20}/></div><div><span>Usage ledger</span><strong className={snap.healthy?'healthy':'unhealthy'}>{snap.healthy?'Healthy':'Degraded'}</strong></div></div></div>
        <JobsPanel snap={snap}/>
        {snap.connection&&<ConnectionPanel c={snap.connection} now={snap.generatedAt}/>}
        <footer className="page-footer"><span><Clock size={14}/> Last updated {fmtTime(snap.generatedAt)} · refreshes every 5 seconds</span><span>UTC budget windows · Local single-operator gateway</span></footer>
      </>}
      </div>
    </main>
    {editing&&<BudgetModal key={editing.id} provider={editing} onClose={()=>setEditing(null)} onSave={save} busy={saving} error={saveError} readOnly={readOnly}/>}
    {toast&&<div className="toast" role="status"><Check size={19}/>{toast}</div>}
  </div>;
}
function App(){
  const [session,setSession]=useState<Session|null>(null),[boot,setBoot]=useState(true);
  useEffect(()=>{let mounted=true;api<Session>('session').then(s=>{if(mounted)setSession(s);}).catch(()=>{}).finally(()=>{if(mounted)setBoot(false);});return()=>{mounted=false;};},[]);
  const logout=useCallback(()=>setSession(null),[]);
  if(boot)return <Loading/>;
  return session?<Dashboard session={session} onLogout={logout}/>:<Login onLogin={setSession}/>;
}
createRoot(document.getElementById('root')!).render(<App/>);
