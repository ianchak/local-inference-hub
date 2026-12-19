import { loadConfig } from './config.ts';
import { makeServer } from './server.ts';
try {
  const config=loadConfig();
  const app=await makeServer(config);
  let stopping=false;
  for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{
    if(stopping)return;stopping=true;
    // If a CLI does not terminate, recovery will retain exposure and pause it.
    const deadline=setTimeout(()=>{console.error('Graceful shutdown deadline exceeded; inspect CLI processes before restarting');process.exit(1);},15000);
    deadline.unref();
    void app.close().then(()=>{clearTimeout(deadline);process.exit(0);},()=>process.exit(1));
  });
  await app.listen({host:config.host,port:config.port});
} catch(error) {
  console.error(error instanceof Error?error.message:'Gateway startup failed');
  process.exitCode=1;
}
