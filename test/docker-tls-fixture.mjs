// Disposable CI-only TLS worker fixture. No external provider requests.
import { createServer } from 'node:https';
import { readFileSync } from 'node:fs';
const token='ci-dashboard-hub-token-for-test-only-00000';
const server=createServer({key:readFileSync(process.env.TEST_TLS_KEY),cert:readFileSync(process.env.TEST_TLS_CERT)},(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.method!=='GET'||req.url!=='/v1/dashboard/snapshot'||req.headers.authorization!=='Bearer '+token){
    res.writeHead(401);res.end(JSON.stringify({error:{message:'unrecognized fixture request'}}));return;
  }
  res.end(JSON.stringify({generatedAt:new Date().toISOString(),usage:{dayUtc:'2026-01-01',monthUtc:'2026-01',providers:[],routes:[],note:'TLS fixture'},
    history:{days:31,rows:[]},providers:[],jobs:[],activeJobs:[],stats:{queued:0,running:0,inferenceRunning:0},healthy:true,closing:false}));
});
server.listen(18787,'0.0.0.0');
