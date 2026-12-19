const chunks=[];
for await(const chunk of process.stdin)chunks.push(chunk);
if(process.env.GATEWAY_TOKEN)process.exit(2);
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:Buffer.concat(chunks).toString()}}));
console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}));
