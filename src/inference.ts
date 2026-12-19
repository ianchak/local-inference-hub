import { StringDecoder } from 'node:string_decoder';
import { validTokenCount, type UsageReport } from './usage.ts';
import { HttpError } from './errors.ts';

type Pricing={inputUsdPerMillion:number;outputUsdPerMillion:number};
const count=validTokenCount;
export function parseUsage(data:unknown):UsageReport|undefined{
  if(typeof data!=='object'||data===null)return;
  const u=(data as {usage?:{prompt_tokens?:unknown;completion_tokens?:unknown;prompt_tokens_details?:{cached_tokens?:unknown}}}).usage;
  if(!u||!count(u.prompt_tokens)||!count(u.completion_tokens))return;
  return {inputTokens:u.prompt_tokens,outputTokens:u.completion_tokens,...(count(u.prompt_tokens_details?.cached_tokens)?{cachedInputTokens:u.prompt_tokens_details.cached_tokens}:{})};
}
export function estimateCost(usage:UsageReport|undefined,pricing:Pricing|undefined):number|undefined{
  if(!pricing||!count(usage?.inputTokens)||!count(usage?.outputTokens))return;
  // No cache discounts by default: charge the configured full input rate.
  return (usage.inputTokens*pricing.inputUsdPerMillion+usage.outputTokens*pricing.outputUsdPerMillion)/1_000_000;
}
export function quote(body:Record<string,unknown>,limit:number,maxInputBytes:number,pricing:Pricing|undefined,floor:number,metered:boolean):number{
  const bytes=Buffer.byteLength(JSON.stringify(body));
  if(bytes>maxInputBytes)throw new HttpError(400,'Input exceeds configured model input-byte limit');
  if(!metered)return 0;
  if(!pricing)throw new HttpError(503,'Metered route has no tariff');
  const messages=body.messages as Record<string,unknown>[];
  // Conservative text-only metering: do not admit images/audio/file references
  // or non-function hosted tools through a token-priced route.
  const allowed=new Set(['role','content','name','tool_calls','tool_call_id','function_call','refusal']);
  for(const m of messages){
    if(Object.keys(m).some(k=>!allowed.has(k)))throw new HttpError(400,'Unsupported metered message field');
    const c=m.content;
    if(c!==undefined&&c!==null&&typeof c!=='string'&&!(Array.isArray(c)&&c.every(p=>p&&typeof p==='object'&&p.type==='text'&&typeof p.text==='string'&&Object.keys(p).every(k=>k==='type'||k==='text'))))throw new HttpError(400,'Metered routes accept text-only messages');
  }
  if(Array.isArray(body.tools)&&body.tools.some(t=>typeof t!=='object'||t===null||t.type!=='function'))throw new HttpError(400,'Metered routes accept function tools only');
  // UTF-8 bytes + explicit protocol/framing allowance is a conservative planning
  // proxy, not a provider tokenizer or guarantee. Add a configured reserve floor.
  const inputUpperEstimate=bytes+messages.length*64+512;
  const estimate=(inputUpperEstimate*pricing.inputUsdPerMillion+limit*pricing.outputUsdPerMillion)/1_000_000;
  return Math.max(floor,estimate,0.000001);
}
export class SseUsage {
  usage?:UsageReport;
  private terminal=false;
  private invalid=false;
  get done(){return this.terminal&&!this.invalid;}
  private decoder=new StringDecoder('utf8');
  private pending='';
  private data:string[]=[];
  private event='';
  feed(chunk:Buffer){
    this.pending+=this.decoder.write(chunk);
    const lines=this.pending.split('\n');this.pending=lines.pop()??'';
    for(const line of lines)this.line(line);
  }
  end(){
    this.pending+=this.decoder.end();
    if(this.pending)this.line(this.pending);
    this.pending='';this.dispatch();
  }
  private line(raw:string){
    const line=raw.endsWith('\r')?raw.slice(0,-1):raw;
    if(!line){this.dispatch();return;}
    if(line.startsWith('event:'))this.event=line.slice(6).trim();
    if(line.startsWith('data:'))this.data.push(line.slice(5).replace(/^ /,''));
  }
  private dispatch(){
    const payload=this.data.join('\n').trim(),event=this.event;
    this.data=[];this.event='';
    if(event==='error')this.invalid=true;
    if(!payload)return;
    if(this.terminal){this.invalid=true;return;}
    if(payload==='[DONE]'){this.terminal=true;return;}
    try{
      const parsed=JSON.parse(payload);
      if(parsed&&typeof parsed==='object'&&('error' in parsed||parsed.type==='error')){this.invalid=true;return;}
      const report=parseUsage(parsed);if(report)this.usage=report;
    }catch{/* Non-JSON extension event; do not use it as usage. */}
  }
}
