import { loadConfig } from './config.ts';
import { makeServer } from './server.ts';
try {
  const config=loadConfig();
  const app=await makeServer(config);
  for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{void app.close().then(()=>process.exit(0),()=>process.exit(1));});
  await app.listen({host:config.host,port:config.port});
} catch(error) {
  console.error(error instanceof Error?error.message:'Gateway startup failed');
  process.exitCode=1;
}
