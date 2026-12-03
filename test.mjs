import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from './server.mjs';
import { cliEnv, specs, spawnCli } from './providers.mjs';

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
  assert.ok(ll.find(x=>x.id==='claude').models.includes('sonnet'));
  const run=await post('/ui/run',{agent:'claude',model:'sonnet',prompt:'Olá'},headers);assert.equal(run.status,200);assert.equal(modelSeen,'sonnet');
  assert.equal((await post('/ui/run',{agent:'claude',model:'--unsafe',prompt:'Olá'},headers)).status,400);
  assert.equal((await post('/v1/run',{agent:'claude',model:'sonnet',prompt:'Olá'},{...headers,authorization:'Bearer '+secret})).status,403);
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
