import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from './server.mjs';
import { cliEnv, discoverAgyModels, specs, spawnCli, claudeProgress, codexProgress, agyProgress } from './providers.mjs';
import { progressTracker } from './progress.mjs';

let folder, file, app, base;
const secret='a'.repeat(40);
const stub=String.raw`const args=process.argv.slice(2), provider=args[0];
const input=await new Promise(r=>{let b='';process.stdin.on('data',x=>b+=x);process.stdin.on('end',()=>r(b))});
if(process.env.OPENAI_API_KEY||process.env.ANTHROPIC_API_KEY||process.env.BRIDGE_TOKEN)process.exit(10);
if(args.includes('login')){console.error(provider==='api'?'Logged in using an API key':'Logged in using ChatGPT');process.exit(0)}
if(args.includes('auth')){console.log(JSON.stringify({authMethod:provider==='api'?'api_key':'claude.ai'}));process.exit(0)}
if(!input.includes('Olá')){console.error('missing test prompt');process.exit(1)}
if(input.includes('QUOTA')){console.error('usage limit reached');process.exit(1)}
if(input.includes('AGUARDAR'))await new Promise(r=>setTimeout(r,220));
if(provider==='codex'){
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Resposta Codex'}}));
 console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:5,output_tokens:3,cached_input_tokens:2}}));
}else if(provider==='claude'){
 console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:'Resposta Claude',usage:{input_tokens:6,output_tokens:4,cache_read_input_tokens:3}}));
}else {
 const user=JSON.parse(input);if(user.event!=='user'||!user.message.content.includes('Olá'))process.exit(1);
 console.log(JSON.stringify({event:'init'}));
 console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'Resposta AGY',usage:{input_tokens:8,output_tokens:2,cache_read_tokens:1}}}));
}`;

before(async()=>{
 folder=await mkdtemp(join(tmpdir(),'bridge-test-'));file=join(folder,'stub.mjs');await writeFile(file,stub);
 const providerOf=spec=>spec===specs.antigravity?'agy':spec.bin;
 app=buildServer({env:{BRIDGE_TOKEN:secret,BRIDGE_TIMEOUT_MS:'5000',PATH:process.env.PATH??'',OPENAI_API_KEY:'fake',ANTHROPIC_API_KEY:'fake'},resolver:async spec=>({file:process.execPath,prefix:[file,providerOf(spec)]}),checkAgy:async()=>true});
 app.listen(0,'127.0.0.1');await once(app,'listening');base='http://127.0.0.1:'+app.address().port;
});
after(async()=>{if(app?.listening)await new Promise(r=>app.close(r)); if(folder)await rm(folder,{recursive:true,force:true});});
const req=(path,{agent,prompt,token=secret,headers={},extra}={})=>fetch(base+path,{method:agent?'POST':'GET',headers:{...(token?{authorization:'Bearer '+token}:{}),...(agent?{'content-type':'application/json'}:{}),...headers},body:agent?JSON.stringify({agent,prompt,...extra}):undefined});
test('health, auth and browser rejection',async()=>{
 assert.equal((await req('/healthz')).status,200);
 assert.equal((await req('/healthz',{token:''})).status,401);
 assert.equal((await req('/healthz',{headers:{origin:'https://other.example'}})).status,403);
 const a=await (await req('/v1/agents')).json();assert.equal(a.agents.length,3);assert.equal(a.account_verified,false);
});
test('actual subprocess with fixtures: three providers and token normalization',async()=>{
 for(const [agent,text,tokens] of [['codex','Resposta Codex',5],['claude','Resposta Claude',6],['antigravity','Resposta AGY',8]]){
  const r=await req('/v1/run',{agent,prompt:'Olá, teste'});
  assert.equal(r.status,200);const j=await r.json();
  assert.equal(j.text,text);assert.equal(j.usage.input_tokens,tokens);assert.ok(j.request_id);
 }
});
test('no arbitrary flags or paths, no raw quota diagnostics',async()=>{
 assert.equal((await req('/v1/run',{agent:'codex',prompt:'Olá',extra:{cwd:'/tmp'}})).status,400);
 assert.equal((await req('/v1/run',{agent:'codex',prompt:'x'.repeat(6001)})).status,400);
 const r=await req('/v1/run',{agent:'claude',prompt:'Olá QUOTA'});
 assert.equal(r.status,429);assert.equal((await r.json()).error,'agent_quota_or_rate_limit');
});
test('serializes calls and never queues on behalf of the caller',async()=>{
 const jobs=Array.from({length:3},()=>req('/v1/run',{agent:'claude',prompt:'Olá AGUARDAR'}));
 const results=await Promise.all(jobs);assert.deepEqual(results.map(r=>r.status).sort(),[200,429,429]);
});
test('subprocess deadline and parser errors',async()=>{
 await assert.rejects(spawnCli({file:process.execPath,prefix:['-e','setTimeout(()=>{},5000)']},[],{env:cliEnv(process.env),cwd:folder,timeout:80}),{code:'agent_timeout'});
 assert.throws(()=>specs.antigravity.parse(JSON.stringify({event:'result',result:{status:'WAITING'}})),{code:'agent_waiting_for_approval'});
 assert.throws(()=>specs.codex.parse('[]'),{code:'incomplete_agent_output'});
});
test('subscription guard rejects stored API authentication',async()=>{
 const s=buildServer({env:{BRIDGE_TOKEN:secret},resolver:async()=>({file:process.execPath,prefix:[file,'api']})});
 s.listen(0,'127.0.0.1');await once(s,'listening');
 try{for(const agent of ['codex','claude']){
  const r=await fetch('http://127.0.0.1:'+s.address().port+'/v1/run',{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify({agent,prompt:'Olá'})});
  assert.equal(r.status,503);assert.match((await r.json()).error,/login_required/);
 }}finally{await new Promise(r=>s.close(r));}
});

test('browser session: one-use grant, same-origin only, model picker reaches the CLI',async()=>{
 let modelSeen;
 const s=buildServer({env:{BRIDGE_TOKEN:secret},resolver:async()=>({file:'fixture',prefix:[]}),
  runner:async(_spec,args)=>{if(args.includes('auth'))return {code:0,stdout:'{"authMethod":"claude.ai"}',stderr:''};
   modelSeen=args[args.indexOf('--model')+1];
   return {code:0,stdout:'{"subtype":"success","result":"Teste da interface"}',stderr:''};
  }});
 s.listen(0,'127.0.0.1');await once(s,'listening');const u='http://127.0.0.1:'+s.address().port;
 try{
  const h=await fetch(u);assert.match(await h.text(),/Provedor/);assert.match(h.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.equal((await fetch(u+'/ui/agents')).status,401);
  const code=s.newBrowserCode();
  const post=(path,data,headers={})=>fetch(u+path,{method:'POST',headers:{'content-type':'application/json',origin:u,...headers},body:JSON.stringify(data)});
  assert.equal((await post('/ui/session',{code},{origin:'https://other.example'})).status,403);
  const auth=await post('/ui/session',{code});assert.equal(auth.status,200);const cookie=auth.headers.get('set-cookie');
  assert.match(cookie,/HttpOnly; SameSite=Strict/);assert.equal((await post('/ui/session',{code})).status,401);
  const headers={cookie:cookie.split(';')[0],'sec-fetch-site':'same-origin'};
  const ll=(await (await fetch(u+'/ui/agents',{headers})).json()).agents;
  const claudeModels=ll.find(x=>x.id==='claude').models;
  assert.ok(claudeModels.includes('claude-sonnet-5-5'));assert.equal(claudeModels.includes('sonnet'),false);
  const run=await post('/ui/run',{agent:'claude',model:'claude-sonnet-5-5',prompt:'Olá'},headers);assert.equal(run.status,200);assert.equal(modelSeen,'claude-sonnet-5-5');
  assert.equal((await post('/ui/run',{agent:'claude',model:'--unsafe',prompt:'Olá'},headers)).status,400);
  assert.equal((await post('/v1/run',{agent:'claude',model:'claude-sonnet-5-5',prompt:'Olá'},{...headers,authorization:'Bearer '+secret})).status,403);
 }finally{await new Promise(r=>s.close(r));}
});

test('app actions: bridge validates, requires explicit approval, and calls a real local HTTP app only once',async()=>{
 const {createServer}=await import('node:http');
 const {appRegistry}=await import('./app-actions.mjs');
 let called=0, packet, auth;
 const target=createServer(async(req,res)=>{called++;auth=req.headers.authorization;let text='';for await(const x of req)text+=x;packet=JSON.parse(text);res.end('{"created":true}');});
 target.listen(0,'127.0.0.1');await once(target,'listening');
 const registry=appRegistry({tasks:{endpoint:'http://127.0.0.1:'+target.address().port+'/actions',token_env:'APP_ACTION_TASKS_TOKEN',actions:{create:{description:'Create a task.',fields:{title:{type:'string'}}}}}},{APP_ACTION_TASKS_TOKEN:'test-only-secret'});
 const s=buildServer({env:{BRIDGE_TOKEN:secret},registry});s.listen(0,'127.0.0.1');await once(s,'listening');
 const u='http://127.0.0.1:'+s.address().port,headers={authorization:'Bearer '+secret,'content-type':'application/json'};
 const post=(path,data)=>fetch(u+path,{method:'POST',headers,body:JSON.stringify(data)});
 try {
  const list=(await (await fetch(u+'/v1/apps',{headers})).json()).apps;assert.deepEqual(list.map(a=>a.id),['tasks']);
  assert.equal((await post('/v1/actions/prepare',{app:'tasks',action:'unknown',args:{}})).status,422);
  assert.equal((await post('/v1/actions/prepare',{app:'tasks',action:'create',args:{title:9}})).status,422);assert.equal(called,0);
  const p=(await (await post('/v1/actions/prepare',{app:'tasks',action:'create',args:{title:'Planning'}})).json()).proposal;
  assert.equal(called,0);
  assert.equal((await post('/v1/actions/approve',{id:p.id,args:{title:'changed'}})).status,400);
  const done=await post('/v1/actions/approve',{id:p.id});assert.deepEqual(await done.json(),{executed:true,result:{created:true}});
  assert.equal(auth,'Bearer test-only-secret');assert.deepEqual(packet,{idempotency_key:p.id,action:'create',args:{title:'Planning'}});
  assert.equal((await post('/v1/actions/approve',{id:p.id})).status,404);assert.equal(called,1);
 }finally{await Promise.all([new Promise(r=>s.close(r)),new Promise(r=>target.close(r))]);}
});

test('effort and model reach each CLI; levels a model does not accept are refused',async()=>{
 const calls=[];
 const s=buildServer({env:{BRIDGE_TOKEN:secret},resolver:async()=>({file:'fixture',prefix:[]}),
  runner:async(_spec,args)=>{
   if(args.includes('login'))return {code:0,stdout:'Logged in using ChatGPT',stderr:''};
   if(args.includes('auth'))return {code:0,stdout:'{"authMethod":"claude.ai"}',stderr:''};
   calls.push(args);
   if(args.includes('exec'))return {code:0,stdout:JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'ok'}})+'\n'+JSON.stringify({type:'turn.completed',usage:{}}),stderr:''};
   return {code:0,stdout:'{"subtype":"success","result":"ok"}',stderr:''};
  }});
 s.listen(0,'127.0.0.1');await once(s,'listening');const u='http://127.0.0.1:'+s.address().port;
 const run=(body)=>fetch(u+'/v1/run',{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify({prompt:'Olá',...body})});
 try{
  const agents=(await (await fetch(u+'/v1/agents',{headers:{authorization:'Bearer '+secret}})).json()).agents;
  const claude=agents.find(a=>a.id==='claude'), codex=agents.find(a=>a.id==='codex');
  assert.deepEqual(claude.model_efforts['claude-opus-5-5'],['low','medium','high','xhigh','max']);
  assert.deepEqual(claude.model_efforts['claude-opus-4-6'],['low','medium','high','max']);
  assert.deepEqual(codex.efforts.includes('ultra'),true);
  assert.deepEqual(codex.model_efforts['gpt-5.5'],['low','medium','high','xhigh']);

  assert.equal((await run({agent:'claude',model:'claude-opus-5-5',effort:'max'})).status,200);
  const claudeCall=calls.at(-1);
  assert.equal(claudeCall[claudeCall.indexOf('--effort')+1],'max');
  assert.equal(claudeCall[claudeCall.indexOf('--model')+1],'claude-opus-5-5');

  assert.equal((await run({agent:'codex',model:'gpt-6.1-sol',effort:'high'})).status,200);
  const codexCall=calls.at(-1);
  assert.equal(codexCall[codexCall.indexOf('model_reasoning_effort="high"')-1],'-c');
  assert.ok(codexCall.indexOf('model_reasoning_effort="high"')>codexCall.indexOf('exec'));

  assert.equal((await run({agent:'codex',effort:'ultra'})).status,200);   // no model: union of CLI levels
  assert.equal((await run({agent:'claude',model:'sonnet',effort:'low'})).status,400);   // aliases are not offered
  for(const bad of [{agent:'claude',model:'claude-sonnet-5-5',effort:'ultra'},{agent:'codex',model:'gpt-5.5',effort:'max'},
                    {agent:'claude',model:'claude-haiku-4-5',effort:'low'},{agent:'claude',effort:'turbo'}]){
   const r=await run(bad);assert.equal(r.status,400);assert.equal((await r.json()).error,'effort_not_available');
  }
  assert.equal((await run({agent:'claude',model:'claude-sonnet-5-5',effort:'high',extra:1})).status,400);
 }finally{await new Promise(r=>s.close(r));}
});

test('CLI environment keeps network proxy and CA settings, never API keys or gateways',()=>{
 const env=cliEnv({HTTPS_PROXY:'http://proxy.local:8080',no_proxy:'localhost',NODE_EXTRA_CA_CERTS:'C:/ca.pem',
  ANTHROPIC_API_KEY:'k',ANTHROPIC_BASE_URL:'https://gateway.example',OPENAI_API_KEY:'k2',BRIDGE_TOKEN:'t'});
 assert.equal(env.HTTPS_PROXY,'http://proxy.local:8080');assert.equal(env.no_proxy,'localhost');assert.equal(env.NODE_EXTRA_CA_CERTS,'C:/ca.pem');
 assert.equal(env.ANTHROPIC_API_KEY,undefined);assert.equal(env.ANTHROPIC_BASE_URL,undefined);
 assert.equal(env.OPENAI_API_KEY,undefined);assert.equal(env.BRIDGE_TOKEN,undefined);
});

test('antigravity models come from `agy models` when available, otherwise stay null',async()=>{
 const found=await discoverAgyModels({},async()=>({file:'agy',prefix:[]}),async()=>({code:0,stderr:'',
  stdout:'gemini-4-neon-high  Gemini 4 Neon High\nnada aqui\ngemini-3.6-flash-high.\ngemini-4-neon-high\n'}));
 assert.deepEqual(found,['gemini-4-neon-high','gemini-3.6-flash-high']);
 assert.equal(await discoverAgyModels({},async()=>null,async()=>{throw new Error('must not run')}),null);
 assert.equal(await discoverAgyModels({},async()=>({file:'agy',prefix:[]}),async()=>({code:1,stdout:'gemini-x',stderr:''})),null);
});

test('modes: yolo skips checks, approval installs the hook; no tool or settings restrictions remain',()=>{
 const yolo=specs.claude.argsFor('yolo',{hookCommand:'HOOK'});
 assert.ok(yolo.includes('--dangerously-skip-permissions'));assert.equal(yolo.includes('--settings'),false);
 const approval=specs.claude.argsFor('approval',{hookCommand:'"node" "hook.mjs"'});
 const hook=JSON.parse(approval[approval.indexOf('--settings')+1]).hooks.PreToolUse[0];
 assert.equal(hook.hooks[0].command,'"node" "hook.mjs"');assert.match(hook.matcher,/Bash/);assert.equal(hook.matcher.includes('Read'),false);
 for(const a of [yolo,approval])for(const flag of ['--tools','--disallowedTools','--safe-mode','--strict-mcp-config'])assert.equal(a.includes(flag),false);
 const codexYolo=specs.codex.argsFor('yolo'), codexApproval=specs.codex.argsFor('approval');
 assert.ok(codexYolo.includes('--dangerously-bypass-approvals-and-sandbox'));
 assert.ok(codexApproval.includes('on-request')&&codexApproval.includes('workspace-write'));
 assert.equal(codexApproval.includes('features.shell_tool=false'),false);
 const agy=specs.antigravity.argsFor('yolo',{timeout:600000});
 assert.ok(agy.includes('--dangerously-skip-permissions'));assert.ok(agy.includes('600s'));
});

test('claude result reports the cost and how many actions were denied',()=>{
 const r=specs.claude.parse(JSON.stringify({subtype:'success',is_error:false,result:'ok',total_cost_usd:0.0144,permission_denials:[{},{}]}));
 assert.equal(r.cost_usd,0.0144);assert.equal(r.denied_actions,2);
 assert.equal(specs.claude.parse(JSON.stringify({subtype:'success',result:'ok'})).cost_usd,null);
});

test('approval hook forwards the decision with the run secret and denies on any failure',async()=>{
 const {createServer}=await import('node:http');
 const seen=[];
 const fake=createServer(async(req,res)=>{let t='';for await(const c of req)t+=c;seen.push({secret:req.headers['x-approval-secret'],body:JSON.parse(t)});
  res.setHeader('content-type','application/json');res.end(JSON.stringify({decision:'allow',reason:'ok teste'}));});
 fake.listen(0,'127.0.0.1');await once(fake,'listening');
 const hookFile=fileURLToPath(new URL('./approval-hook.mjs',import.meta.url));
 const run=(input,env)=>new Promise(res=>{const c=spawn(process.execPath,[hookFile],{env:{...process.env,...env}});let out='';c.stdout.on('data',d=>out+=d);c.on('close',()=>res(JSON.parse(out)));c.stdin.end(input);});
 try{
  const ok=await run(JSON.stringify({tool_name:'Bash',tool_input:{command:'ls'},tool_use_id:'u1'}),{BRIDGE_APPROVAL_URL:'http://127.0.0.1:'+fake.address().port+'/internal/approvals',BRIDGE_APPROVAL_SECRET:'s3cret'});
  assert.equal(ok.hookSpecificOutput.permissionDecision,'allow');
  assert.equal(seen[0].secret,'s3cret');assert.equal(seen[0].body.tool_name,'Bash');
  assert.equal((await run('{}',{BRIDGE_APPROVAL_URL:'',BRIDGE_APPROVAL_SECRET:''})).hookSpecificOutput.permissionDecision,'deny');
  assert.equal((await run('não é json',{BRIDGE_APPROVAL_URL:'http://127.0.0.1:1/x',BRIDGE_APPROVAL_SECRET:'x'})).hookSpecificOutput.permissionDecision,'deny');
 }finally{await new Promise(r=>fake.close(r));}
});

test('approval end to end: the chat shows the request, the operator decides, the run follows',async()=>{
 let hookAnswer, seenArgs, seenEnv;
 const s=buildServer({env:{BRIDGE_TOKEN:secret},resolver:async()=>({file:'fixture',prefix:[]}),
  runner:async(_spec,args,opts)=>{
   if(args.includes('auth'))return {code:0,stdout:'{"authMethod":"claude.ai"}',stderr:''};
   seenArgs=args;seenEnv=opts.env;
   if(opts.env.BRIDGE_APPROVAL_SECRET){ // what the hook does while the CLI runs
    const r=await fetch(opts.env.BRIDGE_APPROVAL_URL,{method:'POST',headers:{'content-type':'application/json','x-approval-secret':opts.env.BRIDGE_APPROVAL_SECRET},
     body:JSON.stringify({tool_name:'Bash',tool_input:{command:'echo oi > x.txt'},tool_use_id:'t1'})});
    hookAnswer=await r.json();
   }
   return {code:0,stdout:JSON.stringify({subtype:'success',result:'feito',total_cost_usd:0.02,permission_denials:hookAnswer?.decision==='deny'?[{}]:[]}),stderr:''};
  }});
 s.listen(0,'127.0.0.1');await once(s,'listening');const u='http://127.0.0.1:'+s.address().port;
 try{
  const login=await fetch(u+'/ui/session',{method:'POST',headers:{'content-type':'application/json',origin:u},body:JSON.stringify({token:secret})});
  assert.equal(login.status,200);
  const ui={cookie:login.headers.get('set-cookie').split(';')[0],'sec-fetch-site':'same-origin',origin:u,'content-type':'application/json'};
  const pendingList=async()=>{let p=[];for(let i=0;i<100&&!p.length;i++){await new Promise(r=>setTimeout(r,30));p=(await (await fetch(u+'/ui/approvals',{headers:ui})).json()).pending;}return p;};
  for(const decision of ['allow','deny']){
   const run=fetch(u+'/ui/run',{method:'POST',headers:ui,body:JSON.stringify({agent:'claude',prompt:'Olá',mode:'approval'})}).then(r=>r.json());
   const pending=await pendingList();
   assert.equal(pending.length,1);assert.equal(pending[0].tool_name,'Bash');assert.equal(pending[0].summary,'echo oi > x.txt');
   assert.equal((await fetch(u+'/ui/approvals/decide',{method:'POST',headers:ui,body:JSON.stringify({id:pending[0].id,decision})})).status,200);
   const result=await run;
   assert.equal(hookAnswer.decision,decision);
   assert.equal(result.cost_usd,0.02);assert.equal(result.mode,'approval');assert.equal(result.denied_actions,decision==='deny'?1:0);
   assert.ok(result.approval_wait_ms>0&&result.approval_wait_ms<=result.elapsed_ms);
  }
  assert.equal(seenArgs.includes('--settings'),true);
  assert.equal((await fetch(u+'/ui/approvals/decide',{method:'POST',headers:ui,body:JSON.stringify({id:'00000000-0000-4000-8000-000000000000',decision:'allow'})})).status,404);
  assert.equal((await fetch(u+'/ui/approvals/decide',{method:'POST',headers:ui,body:JSON.stringify({id:'x',decision:'allow'})})).status,400);
  // the hook endpoint never accepts browser requests or unknown secrets
  assert.equal((await fetch(u+'/internal/approvals',{method:'POST',headers:{'content-type':'application/json','x-approval-secret':'nope'},body:'{}'})).status,401);
  assert.equal((await fetch(u+'/internal/approvals',{method:'POST',headers:{'content-type':'application/json',origin:u,'x-approval-secret':'nope'},body:'{}'})).status,403);
  // yolo: no hook, no secret, permission bypass flag
  const yolo=await fetch(u+'/v1/run',{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify({agent:'claude',prompt:'Olá',mode:'yolo'})});
  assert.equal(yolo.status,200);assert.equal(seenEnv.BRIDGE_APPROVAL_SECRET,undefined);assert.ok(seenArgs.includes('--dangerously-skip-permissions'));
  assert.equal((await fetch(u+'/v1/run',{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify({agent:'claude',prompt:'Olá',mode:'turbo'})})).status,400);
 }finally{await new Promise(r=>s.close(r));}
});

test('BRIDGE_WORKDIR must be an existing folder',()=>{
 assert.throws(()=>buildServer({env:{BRIDGE_TOKEN:secret,BRIDGE_WORKDIR:join(folder,'nao-existe')}}),/BRIDGE_WORKDIR/);
});

test('claude run that ends after a tool call without text is still a completed run; errors carry their reason',()=>{
 const done=specs.claude.parse(JSON.stringify({subtype:'success',is_error:false,result:'',num_turns:4,stop_reason:'end_turn'}));
 assert.equal(done.text,'');assert.equal(done.num_turns,4);
 const failed=(()=>{try{specs.claude.parse(JSON.stringify({subtype:'error_max_turns',is_error:true,stop_reason:'max_turns'}));}catch(e){return e;}})();
 assert.equal(failed.code,'agent_turn_failed');assert.equal(failed.detail,'error_max_turns / max_turns');
});

test('a grandchild that keeps the pipes open cannot hold the answer forever',async()=>{
 const started=Date.now();
 const r=await spawnCli({file:process.execPath,prefix:['-e',
  "const g=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},15000)'],{stdio:['ignore','inherit','inherit']});g.unref();console.log('feito')"]},
  [],{env:cliEnv(process.env),cwd:folder,timeout:60000});
 assert.equal(r.code,0);assert.match(r.stdout,/feito/);
 assert.ok(Date.now()-started<10000,'answer took '+(Date.now()-started)+' ms');
});

test('progress readers: claude, codex and antigravity events; tokens counted once per message',()=>{
 assert.deepEqual(claudeProgress(JSON.stringify({type:'assistant',message:{id:'x',content:[{type:'tool_use',id:'t',name:'Write',input:{file_path:'a.txt'}}]}})),
  [{kind:'tool',id:'t',tool:'Write',summary:'a.txt'}]);
 assert.deepEqual(claudeProgress('não é json'),[]);
 assert.deepEqual(codexProgress(JSON.stringify({type:'item.started',item:{id:'c1',type:'command_execution',command:'ls -la'}})),
  [{kind:'tool',id:'c1',tool:'Comando',summary:'ls -la'}]);
 assert.deepEqual(codexProgress(JSON.stringify({type:'item.completed',item:{id:'c1',type:'command_execution',exit_code:1,aggregated_output:'erro'}})),
  [{kind:'result',id:'c1',ok:false,snippet:'erro'}]);
 assert.deepEqual(codexProgress(JSON.stringify({type:'turn.completed',usage:{input_tokens:9,output_tokens:3}})),
  [{kind:'usage',message_id:'codex-turn',input:9,output:3}]);
 const agy=agyProgress(JSON.stringify({event:'step_update',step:{id:'s1',tool_name:'Shell',command:'pwd'}}));
 assert.equal(agy[0].kind,'tool');assert.equal(agy[0].tool,'Shell');assert.equal(agy[0].summary,'pwd');
 const t=progressTracker();t.start('r1');
 t.push({kind:'usage',message_id:'m',input:5,output:1});t.push({kind:'usage',message_id:'m',input:5,output:4});t.push({kind:'text',text:'oi'});
 const snap=t.snapshot(0);
 assert.deepEqual(snap.tokens,{input_tokens:5,output_tokens:4});assert.equal(snap.events.length,1);assert.equal(snap.events[0].seq,1);
 assert.equal(t.snapshot(1).events.length,0);
});

test('spawnCli hands each stdout line over while the process is still running',async()=>{
 const lines=[];const t0=Date.now();
 const r=await spawnCli({file:process.execPath,prefix:['-e',"console.log('primeira');setTimeout(()=>console.log('segunda'),300)"]},[],
  {env:cliEnv(process.env),cwd:folder,timeout:20000,onLine:l=>lines.push({l,at:Date.now()-t0})});
 assert.deepEqual(lines.map(x=>x.l),['primeira','segunda']);
 assert.ok(lines[1].at-lines[0].at>=200,'second line came later, not at the end');
 assert.equal(r.code,0);
});

test('live progress: tools, text and tokens show while the CLI works; the answer keeps its activity',async()=>{
 const streamLines=[
  JSON.stringify({type:'assistant',message:{id:'m1',content:[{type:'tool_use',id:'t1',name:'Bash',input:{command:'mkdir tarefa'}}],usage:{input_tokens:10,cache_read_input_tokens:100,output_tokens:20}}}),
  JSON.stringify({type:'user',message:{content:[{type:'tool_result',tool_use_id:'t1',content:'',is_error:false}]}}),
  JSON.stringify({type:'assistant',message:{id:'m2',content:[{type:'text',text:'Pasta criada.'}],usage:{input_tokens:5,output_tokens:7}}}),
 ];
 let release;const hold=new Promise(r=>{release=r;});
 const s=buildServer({env:{BRIDGE_TOKEN:secret},resolver:async()=>({file:'fixture',prefix:[]}),
  runner:async(_spec,args,opts)=>{
   if(args.includes('auth'))return {code:0,stdout:'{"authMethod":"claude.ai"}',stderr:''};
   for(const l of streamLines)opts.onLine(l);
   await hold;
   return {code:0,stdout:[...streamLines,JSON.stringify({type:'result',subtype:'success',is_error:false,result:'Pronto',total_cost_usd:0.01,usage:{input_tokens:1,output_tokens:2}})].join('\n'),stderr:''};
  }});
 s.listen(0,'127.0.0.1');await once(s,'listening');const u='http://127.0.0.1:'+s.address().port;
 try{
  const login=await fetch(u+'/ui/session',{method:'POST',headers:{'content-type':'application/json',origin:u},body:JSON.stringify({token:secret})});
  const ui={cookie:login.headers.get('set-cookie').split(';')[0],'sec-fetch-site':'same-origin',origin:u,'content-type':'application/json'};
  const run=fetch(u+'/ui/run',{method:'POST',headers:ui,body:JSON.stringify({agent:'claude',mode:'yolo',prompt:'Olá'})}).then(r=>r.json());
  let snap={events:[]};
  for(let i=0;i<100&&snap.events.length<3;i++){await new Promise(r=>setTimeout(r,20));snap=await (await fetch(u+'/ui/progress?after=0',{headers:ui})).json();}
  assert.equal(snap.active,true);
  assert.deepEqual(snap.events.map(e=>e.kind),['tool','result','text']);
  assert.equal(snap.events[0].tool,'Bash');assert.equal(snap.events[0].summary,'mkdir tarefa');
  assert.deepEqual(snap.tokens,{input_tokens:115,output_tokens:27});
  assert.equal((await (await fetch(u+'/ui/progress?after='+snap.last_seq,{headers:ui})).json()).events.length,0);
  release();
  const result=await run;
  assert.equal(result.text,'Pronto');assert.equal(result.activity.length,3);
  assert.equal((await (await fetch(u+'/ui/progress',{headers:ui})).json()).active,false);
 }finally{release();await new Promise(r=>s.close(r));}
});
