// Stand-in for the official CLIs that is as strict about its arguments as they are, so that a call the
// real programs would reject fails here too. Never contacts a provider. argv: <state> <CLI arguments>
const [state,...args]=process.argv.slice(2);
const refuse=message=>{console.error('error: '+message);process.exit(2);};
const status=args[0]==='login'&&args[1]==='status'||args[0]==='auth'&&args[1]==='status';
if(status){console.log('someone@example.test');process.exit(state==='signed-out'?1:0);}
const used=state==='limited'?100:24,later=Math.floor(Date.now()/1000)+3600;
if(args[0]==='app-server'){
  // Codex's app server: JSON-RPC, one message a line, and nothing before `initialize`.
  let ready=false;
  const {createInterface}=await import('node:readline');
  for await(const text of createInterface({input:process.stdin})){
    const {id,method}=JSON.parse(text),reply=result=>console.log(JSON.stringify({id,result}));
    if(method==='initialize'){ready=true;console.log(JSON.stringify({method:'remoteControl/status/changed',params:{}}));reply({userAgent:'stand-in'});}
    else if(!ready)console.log(JSON.stringify({id,error:{code:-32600,message:'Not initialized'}}));
    else if(state==='signed-out')console.log(JSON.stringify({id,error:{code:-32600,message:'account authentication required to read rate limits'}}));
    else if(method==='account/rateLimits/read')reply({ordinaryUsageAllowed:used<100,accountId:'private-account',rateLimits:{limitId:'codex',primary:{usedPercent:used,windowDurationMins:300,resetsAt:later},secondary:{usedPercent:41,windowDurationMins:10080,resetsAt:later},credits:{hasCredits:false,unlimited:false,balance:'0'},rateLimitReachedType:null}});
  }
  process.exit(0);
}
const chunks=[];
for await(const chunk of process.stdin)chunks.push(chunk);
const prompt=Buffer.concat(chunks).toString('utf8');
const line=value=>console.log(JSON.stringify(value));
if(!args.includes('-p')){
  // Codex: the subcommand first, then its options, a dash for the prompt on stdin.
  if(args[0]!=='exec')refuse("unexpected argument '"+args[0]+"' found");
  const flags=['--ignore-user-config','--ignore-rules','--json','--ephemeral','--skip-git-repo-check'],valued=['--sandbox','--model','--disable','--config'];
  // Switches of Codex 0.180.
  const features=['shell_tool','unified_exec','view_image','apps','plugins','browser_use','browser_use_external','computer_use','in_app_browser','image_generation','multi_agent','hooks','goals','sleep_tool','tool_suggest','code_mode_host','web_search_request'];
  for(let i=1;i<args.length;i++){
    if(args[i]==='-'&&i===args.length-1)break;
    if(valued.includes(args[i])){if(args[i]==='--disable'&&!features.includes(args[i+1]))refuse('Unknown feature flag: '+args[i+1]);i++;}
    else if(!flags.includes(args[i]))refuse("unexpected argument '"+args[i]+"' found");
  }
  if(state==='limited'){line({type:'error',message:"You've hit your usage limit. Try again at 3:45 PM."});line({type:'turn.failed',error:{message:"You've hit your usage limit. Try again at 3:45 PM."}});process.exit(1);}
  line({type:'item.completed',item:{type:'error',message:'Code Mode is unavailable because code-mode host is disabled.'}});
  line({type:'item.completed',item:{type:'agent_message',text:prompt}});
  line({type:'turn.completed',usage:{input_tokens:9,cached_input_tokens:4,output_tokens:2}});
}else if(prompt==='/usage'){
  // Claude Code answers this itself, without a model.
  if(!args.includes('--verbose')||!args.includes('stream-json'))refuse('When using --print, --output-format=stream-json requires --verbose');
  line({type:'system',subtype:'init'});
  if(state!=='signed-out')line({type:'assistant',message:{content:[{type:'text',text:'Top skills: /private-project'}]},usage_report:{session:{total_cost_usd:0},rate_limits:{limits:[
    {kind:'session',group:'session',percent:used,resets_at:new Date(later*1000).toISOString().replace('Z','+00:00'),scope:null,severity:'normal',is_active:true},
    {kind:'weekly_all',group:'weekly',percent:41,resets_at:null,scope:null,severity:'normal',is_active:false}],extra_usage:{is_enabled:false,monthly_limit:null}}}});
  line({type:'result',subtype:'success',is_error:false,result:'Top skills: /private-project',num_turns:0});
}else{
  const result=state==='signed-out'?'Failed to authenticate: OAuth session expired and could not be refreshed':state==='limited'?"You've hit your session limit \u00b7 resets 3:45pm":prompt;
  line({type:'result',subtype:'success',is_error:state!=='ok',result,usage:{input_tokens:3,output_tokens:2},total_cost_usd:0});
  if(state!=='ok')process.exitCode=1;
}
