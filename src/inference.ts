import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import { validTokenCount, type UsageReport } from './usage.ts';
import { HttpError } from './errors.ts';

type Pricing={inputUsdPerMillion:number;outputUsdPerMillion:number};
const count=validTokenCount;
export function parseUsage(data:unknown):UsageReport|undefined{
  if(typeof data!=='object'||data===null)return;
  const u=(data as {usage?:{prompt_tokens?:unknown;completion_tokens?:unknown;prompt_tokens_details?:{cached_tokens?:unknown}}}).usage;
  if(!u||!count(u.prompt_tokens)||u.prompt_tokens===0||!count(u.completion_tokens))return;
  return {inputTokens:u.prompt_tokens,outputTokens:u.completion_tokens,...(count(u.prompt_tokens_details?.cached_tokens)&&u.prompt_tokens_details.cached_tokens<=u.prompt_tokens?{cachedInputTokens:u.prompt_tokens_details.cached_tokens}:{})};
}
export function estimateCost(usage:UsageReport|undefined,pricing:Pricing|undefined):number|undefined{
  if(!pricing||!count(usage?.inputTokens)||!count(usage?.outputTokens))return;
  // No cache discounts by default: charge the configured full input rate.
  return (usage.inputTokens*pricing.inputUsdPerMillion+usage.outputTokens*pricing.outputUsdPerMillion)/1_000_000;
}
const toolName=z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const functionCall=z.object({name:toolName,arguments:z.string()}).strict();
const functionTool=z.object({type:z.literal('function'),function:z.object({name:toolName,description:z.string().optional(),parameters:z.record(z.string(),z.unknown()).optional(),strict:z.boolean().nullable().optional()}).strict()}).strict();
const textContent=z.union([z.string(),z.array(z.object({type:z.literal('text'),text:z.string()}).strict()),z.null()]);
const meteredMessage=z.object({
  role:z.enum(['system','developer','user','assistant','tool','function']),content:textContent.optional(),
  name:toolName.optional(),tool_call_id:z.string().optional(),refusal:z.string().nullable().optional(),
  tool_calls:z.array(z.object({id:z.string(),type:z.literal('function'),function:functionCall}).strict()).optional(),
  function_call:functionCall.nullable().optional()
}).strict();
const toolChoice=z.union([z.enum(['none','auto','required']),z.object({type:z.literal('function'),function:z.object({name:toolName}).strict()}).strict()]);
const responseFormat=z.discriminatedUnion('type',[
  z.object({type:z.literal('text')}).strict(),
  z.object({type:z.literal('json_object')}).strict(),
  z.object({type:z.literal('json_schema'),json_schema:z.object({name:toolName,description:z.string().optional(),schema:z.record(z.string(),z.unknown()),strict:z.boolean().nullable().optional()}).strict()}).strict()
]);
export function quote(body:Record<string,unknown>,limit:number,maxInputBytes:number,pricing:Pricing|undefined,floor:number,metered:boolean):number{
  const bytes=Buffer.byteLength(JSON.stringify(body));
  if(bytes>maxInputBytes)throw new HttpError(400,'Input exceeds configured model input-byte limit');
  if(!metered)return 0;
  if(!pricing)throw new HttpError(503,'Metered route has no tariff');
  const messages=body.messages as Record<string,unknown>[];
  // Conservative text-only metering: do not admit images/audio/file references
  // or non-function hosted tools through a token-priced route.
  for(const m of messages){
    if(!meteredMessage.safeParse(m).success)throw new HttpError(400,'Metered routes accept text-only messages and standard function calls');
  }
  if(body.tools!==undefined&&!z.array(functionTool).safeParse(body.tools).success)throw new HttpError(400,'Metered routes accept function tools only');
  if(body.tool_choice!==undefined&&!toolChoice.safeParse(body.tool_choice).success)throw new HttpError(400,'Unsupported metered tool choice');
  if(body.response_format!==undefined&&!responseFormat.safeParse(body.response_format).success)throw new HttpError(400,'Unsupported metered response format');
  if(body.stream_options!==undefined&&!z.object({include_usage:z.boolean().optional(),include_obfuscation:z.boolean().optional()}).strict().safeParse(body.stream_options).success)throw new HttpError(400,'Unsupported metered stream options');
  // UTF-8 bytes + explicit protocol/framing allowance is a conservative planning
  // proxy, not a provider tokenizer or guarantee. Add a configured reserve floor.
  const inputUpperEstimate=bytes+messages.length*64+512;
  const estimate=(inputUpperEstimate*pricing.inputUsdPerMillion+limit*pricing.outputUsdPerMillion)/1_000_000;
  return Math.max(floor,estimate,0.000001);
}
export class SseUsage {
  usage?:UsageReport;
  private terminal=false;
  private lastFrameHadUsage=false;
  private usageRegressed=false;
  get finalUsage(){return this.done&&this.lastFrameHadUsage&&!this.usageRegressed;}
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
    this.lastFrameHadUsage=false;
    try{
      const parsed=JSON.parse(payload);
      if(parsed&&typeof parsed==='object'&&('error' in parsed||parsed.type==='error')){this.invalid=true;return;}
      const report=parseUsage(parsed);
      if(report){
        this.lastFrameHadUsage=true;
        if(this.usage&&(report.inputTokens! < this.usage.inputTokens! || report.outputTokens! < this.usage.outputTokens!)){
          this.usageRegressed=true;
          // Keep the largest observed components for conservative settlement.
          this.usage={inputTokens:Math.max(this.usage.inputTokens!,report.inputTokens!),outputTokens:Math.max(this.usage.outputTokens!,report.outputTokens!),cachedInputTokens:Math.max(this.usage.cachedInputTokens??0,report.cachedInputTokens??0)};
        }else this.usage=report;
      }
    }catch{this.invalid=true;}
  }
}
