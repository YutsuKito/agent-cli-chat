import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, extname, isAbsolute, join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

export class BridgeError extends Error {
  constructor(code,status=502) { super(code); this.code=code; this.status=status; }
}
const json=(text)=>{try{return JSON.parse(text)}catch{throw new BridgeError('invalid_agent_output')}};
const counter=(n)=>Number.isSafeInteger(n)&&n>=0?n:null;
const usage=(u={})=>({input_tokens:counter(u.input_tokens),output_tokens:counter(u.output_tokens),
 cached_input_tokens:counter(u.cached_input_tokens??u.cache_read_input_tokens??u.cache_read_tokens)});
const getText=(text)=>{if(typeof text!=='string'||!text.trim())throw new BridgeError('empty_agent_output');return text.trim()};
export const ids=['codex','claude','antigravity'];
// Tool calls that the normal Claude Code asks about in its default mode. Reads and searches run freely.
export const APPROVAL_MATCHER='Bash|Edit|MultiEdit|Write|NotebookEdit|WebFetch|WebSearch|mcp__.*';
export function approvalSettings(hookCommand){
 return {hooks:{PreToolUse:[{matcher:APPROVAL_MATCHER,hooks:[{type:'command',command:hookCommand,timeout:320}]}]}};
}
const short=(value,max=160)=>{const s=String(value??'').replace(/\s+/g,' ').trim();return s.length>max?s.slice(0,max)+'…':s;};
// Claude streams one JSON event per line; the last `result` event closes the run.
function claudeFinalRow(text){
 const rows=text.trim().split(/\r?\n/).filter(Boolean).map(line=>{try{return JSON.parse(line)}catch{return null}}).filter(Boolean);
 const row=rows.findLast(r=>r.type==='result')??(rows.length===1?rows[0]:null);
 if(!row)throw new BridgeError('incomplete_agent_output');
 return row;
}
function claudeSummary(name,input={}){
 if(name==='Bash')return short(input.command);
 if(['Write','Edit','MultiEdit','Read','NotebookEdit'].includes(name))return short(input.file_path??input.notebook_path);
 if(name==='Glob'||name==='Grep')return short(input.pattern);
 if(name==='WebFetch')return short(input.url);
 if(name==='WebSearch')return short(input.query);
 if(name==='Task')return short(input.description);
 return short(JSON.stringify(input),120);
}
// One stream line -> progress events: tools and commands, short text, tool results and token usage.
export function claudeProgress(line){
 let row; try{row=JSON.parse(line)}catch{return []}
 const events=[];
 if(row.type==='assistant'){
  const message=row.message??{};
  for(const block of message.content??[]){
   if(block.type==='tool_use')events.push({kind:'tool',id:block.id,tool:block.name,summary:claudeSummary(block.name,block.input)});
   if(block.type==='text'&&block.text?.trim())events.push({kind:'text',text:short(block.text,240)});
  }
  if(message.id&&message.usage)events.push({kind:'usage',message_id:message.id,
   input:(message.usage.input_tokens??0)+(message.usage.cache_read_input_tokens??0)+(message.usage.cache_creation_input_tokens??0),
   output:message.usage.output_tokens??0});
 }
 if(row.type==='user')
  for(const block of row.message?.content??[])
   if(block.type==='tool_result')events.push({kind:'result',id:block.tool_use_id,ok:!block.is_error,
    snippet:short(typeof block.content==='string'?block.content:JSON.stringify(block.content??''),160)});
 return events;
}

// Codex `exec --json` item events. The item fields follow the Codex item model; a run that fails before
// producing items (for example, an expired login) simply reports no steps.
export function codexProgress(line){
 let row; try{row=JSON.parse(line)}catch{return []}
 const item=row.item??{};
 if((row.type==='item.started'||row.type==='item.completed')&&item.type==='command_execution'){
  if(row.type==='item.started')return [{kind:'tool',id:item.id,tool:'Comando',summary:short(item.command)}];
  return [{kind:'result',id:item.id,ok:(item.exit_code??0)===0,snippet:short(item.aggregated_output,160)}];
 }
 if(row.type==='item.completed'&&item.type==='file_change'){
  const paths=(item.changes??[]).map(c=>c.path).filter(Boolean);
  return [{kind:'tool',id:item.id,tool:'Arquivos',summary:short(paths.join(', '))},{kind:'result',id:item.id,ok:item.status!=='failed',snippet:''}];
 }
 if(row.type==='item.completed'&&item.type==='web_search')return [{kind:'tool',id:item.id,tool:'Busca web',summary:short(item.query)}];
 if(row.type==='item.completed'&&item.type==='mcp_tool_call')
  return [{kind:'tool',id:item.id,tool:short(`${item.server??'mcp'}.${item.tool??''}`,60),summary:short(JSON.stringify(item.arguments??{}),120)}];
 if(row.type==='item.completed'&&item.type==='agent_message'&&item.text)return [{kind:'text',text:short(item.text,240)}];
 if(row.type==='turn.completed'&&row.usage)return [{kind:'usage',message_id:'codex-turn',input:row.usage.input_tokens??0,output:row.usage.output_tokens??0}];
 return [];
}
// Antigravity stream-json events: init, step_update, result. The step payload is not described in the
// headless docs, so only the fields with an obvious meaning are shown.
let agyStep=0;
export function agyProgress(line){
 let row; try{row=JSON.parse(line)}catch{return []}
 if(row.event!=='step_update')return [];
 const step=row.step??row.update??row;
 const id=step.id??step.step_id??`agy-step-${++agyStep}`;
 const events=[{kind:'tool',id,tool:short(String(step.tool_name??step.tool??step.name??step.type??'Etapa'),40),
  summary:short(step.command??step.file_path??step.path??step.text??'')}];
 if(step.usage)events.push({kind:'usage',message_id:id,input:step.usage.input_tokens??0,output:step.usage.output_tokens??0});
 return events;
}

export const specs={
 codex:{bin:'codex',entry:'CODEX_ENTRY',npm:['@openai','codex','bin','codex.js'],
  // approval: the normal Codex "on-request" policy inside the workspace; yolo: no approvals, no sandbox.
  argsFor:mode=>mode==='yolo'
   ?['exec','--dangerously-bypass-approvals-and-sandbox','--skip-git-repo-check','--ephemeral','--json','-']
   :['-a','on-request','exec','--sandbox','workspace-write','--skip-git-repo-check','--ephemeral','--json','-'],
  effortArgs:level=>['-c',`model_reasoning_effort="${level}"`],
  progressEvents:codexProgress,
  parse(text){
   const rows=text.trim().split(/\r?\n/).filter(Boolean).map(json);
   if(rows.some(r=>r.type==='turn.failed'))throw new BridgeError('agent_turn_failed');
   const end=rows.findLast(r=>r.type==='turn.completed');
   if(!end)throw new BridgeError('incomplete_agent_output');
   const msg=rows.findLast(r=>r.type==='item.completed'&&r.item?.type==='agent_message');
   return {text:getText(msg?.item?.text),usage:usage(end.usage)};
  }},
 claude:{bin:'claude',entry:'CLAUDE_ENTRY',npm:['@anthropic-ai','claude-code','cli.js'],
  // Same tools, settings, CLAUDE.md and MCP servers as the normal CLI in this folder.
  // approval: a PreToolUse hook asks the chat before each risky tool call; yolo: no permission checks.
  argsFor:(mode,{hookCommand})=>['-p','--output-format','stream-json','--verbose','--no-session-persistence',
   ...(mode==='yolo'?['--dangerously-skip-permissions']:['--settings',JSON.stringify(approvalSettings(hookCommand))])],
  effortArgs:level=>['--effort',level],
  progressEvents:claudeProgress,
  parse(text){
    const row=claudeFinalRow(text);
    if(row.is_error||row.subtype!=='success')
     throw Object.assign(new BridgeError('agent_turn_failed'),{detail:[row.subtype,row.stop_reason].filter(Boolean).join(' / ')||'error'});
    const cost=row.total_cost_usd;
    // A run can finish after a tool call with no closing text; that is still a completed run.
    return {text:typeof row.result==='string'?row.result.trim():'',usage:usage(row.usage),
     cost_usd:Number.isFinite(cost)&&cost>=0?Math.round(cost*1e8)/1e8:null,
     denied_actions:Array.isArray(row.permission_denials)?row.permission_denials.length:null,
     num_turns:counter(row.num_turns),stop_reason:row.stop_reason??null};
  }},
 antigravity:{bin:'agy',entry:'AGY_ENTRY',
  // approval: `agy` denies actions that need approval it cannot get (headless); yolo: skips permission checks.
  argsFor:(mode,{timeout})=>['--input-format','stream-json','--output-format','stream-json','--disable-slash-commands',
   '--print-timeout',`${Math.ceil(timeout/1000)}s`,...(mode==='yolo'?['--dangerously-skip-permissions']:['--sandbox'])],
  encode:content=>JSON.stringify({event:'user',message:{content}})+'\n',
  progressEvents:agyProgress,
  parse(text){
    const events=text.trim().split(/\r?\n/).filter(Boolean).map(json);
    const row=events.findLast(row=>row.event==='result')?.result;
    if(!row)throw new BridgeError('incomplete_agent_output');
    if(row.status!=='SUCCESS')throw new BridgeError(row.status==='WAITING'?'agent_waiting_for_approval':'agent_turn_failed');
    return {text:getText(row.response),usage:usage(row.usage)};
  }},
};

async function exists(path, executable){
 try{await access(path,executable?constants.X_OK:constants.R_OK);return true}catch{return false}
}
export async function resolveCli(spec,env,platform=process.platform) {
 const custom=env[spec.entry];
 if(custom){
   if(!isAbsolute(custom))return null;
   const ext=extname(custom).toLowerCase();
   if(['.js','.mjs','.cjs'].includes(ext))return await exists(custom,false)?{file:process.execPath,prefix:[custom]}:null;
   if(platform==='win32'&&ext!=='.exe')return null;
   return await exists(custom,true)?{file:custom,prefix:[]}:null;
 }
 const path=Object.entries(env).find(([k])=>k.toLowerCase()==='path')?.[1]??'';
 for(const folder of path.split(delimiter)){
   if(!isAbsolute(folder))continue;
   const file=join(folder,spec.bin+(platform==='win32'?'.exe':''));
   if(await exists(file,true))return {file,prefix:[]};
   if(platform==='win32'&&spec.npm){
     const script=join(folder,'node_modules',...spec.npm);
     if(await exists(script,false))return {file:process.execPath,prefix:[script]};
   }
 }
 return null;
}
// OS, profile-location and network-route variables only (proxy and CA bundle), not API keys,
// custom gateways (ANTHROPIC_BASE_URL etc.) or the server token. Without the proxy the CLIs
// cannot reach their APIs on corporate networks and hang until the bridge times out.
export function cliEnv(env){
 const allow=new Set(['path','home','userprofile','homedrive','homepath','appdata','localappdata',
  'systemroot','windir','tmp','temp','tmpdir','lang','lc_all','xdg_config_home','xdg_cache_home',
  'xdg_data_home','xdg_runtime_dir','dbus_session_bus_address','codex_home','systemdrive',
  'programdata','programfiles','programfiles(x86)','username','user','logname',
  'http_proxy','https_proxy','all_proxy','no_proxy','node_extra_ca_certs','ssl_cert_file',
  'requests_ca_bundle','curl_ca_bundle']);
 return Object.fromEntries(Object.entries(env).filter(([k,v])=>typeof v==='string'&&allow.has(k.toLowerCase())));
}
export async function agyReady(env){
 if(env.AGY_STRICT_PROFILE!=='1')return false;
 const home=env.USERPROFILE??env.HOME;
 if(!home)return false;
 try{
  const s=JSON.parse(await readFile(join(home,'.gemini','antigravity-cli','settings.json'),'utf8'));
  return s.toolPermission==='strict'&&!(s.permissions?.allow?.length);
 }catch{return false}
}
export function spawnCli(command,args,{env,cwd,input='',signal,timeout=90000,maxBytes=2*1024**2,onLine}){
 if(signal?.aborted)return Promise.reject(new BridgeError('cancelled',499));
 return new Promise((resolve,reject)=>{
  let stop,started,exitCode=null,done=false,bytes=0; const stdout=[],stderr=[],pending=[];
  const child=spawn(command.file,[...command.prefix,...args],{cwd,env,shell:false,detached:process.platform!=='win32',windowsHide:true,stdio:['pipe','pipe','pipe']});
  const abort=()=>halt(new BridgeError('cancelled',499));
  // Answer once. A grandchild (a background command the agent started) can keep the pipes open
  // after the CLI exits, so the answer never waits on the pipes for more than a short grace.
  function finish(){
   if(done)return;done=true;
   if(onLine){emit(decoder.end());if(partial.trim())deliver(partial);partial='';}
   clearTimeout(timer);pending.forEach(clearTimeout);signal?.removeEventListener('abort',abort);
   const out=Buffer.concat(stdout).toString('utf8'), err=Buffer.concat(stderr).toString('utf8');
   if(stop)reject(stop);else resolve({code:exitCode,stdout:out,stderr:err});
  }
  function killTree(){
   if(!child.pid)return;
   if(process.platform==='win32'){execFile('taskkill',['/PID',String(child.pid),'/T','/F'],()=>{});}
   else{try{process.kill(-child.pid,'SIGKILL');}catch{}}
   child.kill('SIGKILL');
  }
  function halt(error){
   if(stop||done)return;stop=error;
   killTree();
   pending.push(setTimeout(finish,5000));
  }
  const timer=setTimeout(()=>halt(new BridgeError('agent_timeout',504)),timeout);
  signal?.addEventListener('abort',abort,{once:true});
  child.on('spawn',()=>{started=true});
  const collect=into=>chunk=>{bytes+=chunk.length;if(bytes>maxBytes)halt(new BridgeError('agent_output_limit',502));else into.push(chunk);};
  // Lines are delivered as they arrive, so the caller can show progress while the CLI is still working.
  const decoder=new StringDecoder('utf8');let partial='';
  const deliver=line=>{if(line.trim())try{onLine(line)}catch{}};
  const emit=text=>{partial+=text;let i;while((i=partial.indexOf('\n'))>=0){const line=partial.slice(0,i);partial=partial.slice(i+1);deliver(line);}};
  child.stdout.on('data',chunk=>{collect(stdout)(chunk);if(onLine)emit(decoder.write(chunk));});
  child.stderr.on('data',collect(stderr));
  child.stdin.on('error',()=>{});
  child.on('error',e=>{
   if(started||done)return;
   done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
   reject(new BridgeError(e.code==='ENOENT'?'cli_missing':'cli_unavailable',503));
  });
  child.on('exit',(code)=>{exitCode=code;pending.push(setTimeout(finish,3000));});
  child.on('close',(code)=>{exitCode=code??exitCode;finish();});
  child.stdin.end(input,'utf8');
 });
}
// Antigravity has no server to join: `agy` runs as a child process that reuses the credentials
// cached by an interactive `agy` login. `agy models` lists the slugs this account can use.
export async function discoverAgyModels(env,resolver=resolveCli,runner=spawnCli){
 const command=await resolver(specs.antigravity,env);
 if(!command)return null;
 const cwd=await mkdtemp(join(tmpdir(),'agent-cli-bridge-models-'));
 try{
  const out=await runner(command,['models'],{env:cliEnv(env),cwd,input:'',timeout:15000});
  if(out.code!==0)return null;
  const found=[...new Set((out.stdout.match(/\bgemini-[a-z0-9][a-z0-9.-]*/gi)??[]).map(s=>s.replace(/[.-]+$/,'')))];
  return found.length?found.slice(0,30):null;
 }catch{return null}
 finally{await rm(cwd,{recursive:true,force:true}).catch(()=>{})}
}

export function failure(raw){
 if(/rate limit|usage limit|quota exceeded|too many requests|429/i.test(raw))return new BridgeError('agent_quota_or_rate_limit',429);
 if(/not logged in|authenticat|sign[ -]?in|login required|unauthorized/i.test(raw))return new BridgeError('agent_auth_required',503);
 if(/permission|approval/i.test(raw))return new BridgeError('agent_waiting_for_approval',409);
 return new BridgeError('agent_exited',502);
}
