// Stand-in for the official CLIs that is as strict about its arguments as they are, so that a call the
// real programs would reject fails here too. Never contacts a provider. argv: <state> <CLI arguments>
const [state,...args]=process.argv.slice(2);
const refuse=message=>{console.error('error: '+message);process.exit(2);};
const status=args[0]==='login'&&args[1]==='status'||args[0]==='auth'&&args[1]==='status';
if(status){console.log('someone@example.test');process.exit(state==='signed-out'?1:0);}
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
}else{
  const result=state==='signed-out'?'Failed to authenticate: OAuth session expired and could not be refreshed':state==='limited'?"You've hit your session limit \u00b7 resets 3:45pm":prompt;
  line({type:'result',subtype:'success',is_error:state!=='ok',result,usage:{input_tokens:3,output_tokens:2},total_cost_usd:0});
  if(state!=='ok')process.exitCode=1;
}
