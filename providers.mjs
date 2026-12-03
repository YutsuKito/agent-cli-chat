import { access, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, extname, isAbsolute, join } from 'node:path';
import { spawn } from 'node:child_process';

export class BridgeError extends Error {
  constructor(code,status=502) { super(code); this.code=code; this.status=status; }
}
const json=(text)=>{try{return JSON.parse(text)}catch{throw new BridgeError('invalid_agent_output')}};
const counter=(n)=>Number.isSafeInteger(n)&&n>=0?n:null;
const usage=(u={})=>({input_tokens:counter(u.input_tokens),output_tokens:counter(u.output_tokens),
 cached_input_tokens:counter(u.cached_input_tokens??u.cache_read_input_tokens??u.cache_read_tokens)});
const getText=(text)=>{if(typeof text!=='string'||!text.trim())throw new BridgeError('empty_agent_output');return text.trim()};
export const ids=['codex','claude','antigravity'];
export const specs={
 codex:{bin:'codex',entry:'CODEX_ENTRY',npm:['@openai','codex','bin','codex.js'],
  args:['-a','never','-c','features.shell_tool=false','-c','web_search="disabled"','exec','--ignore-user-config','--sandbox','read-only','--skip-git-repo-check','--ephemeral','--json','-'],
  parse(text){
   const rows=text.trim().split(/\r?\n/).filter(Boolean).map(json);
   if(rows.some(r=>r.type==='turn.failed'))throw new BridgeError('agent_turn_failed');
   const end=rows.findLast(r=>r.type==='turn.completed');
   if(!end)throw new BridgeError('incomplete_agent_output');
   const msg=rows.findLast(r=>r.type==='item.completed'&&r.item?.type==='agent_message');
   return {text:getText(msg?.item?.text),usage:usage(end.usage)};
  }},
 claude:{bin:'claude',entry:'CLAUDE_ENTRY',npm:['@anthropic-ai','claude-code','cli.js'],
  args:['-p','--output-format','json','--safe-mode','--setting-sources','','--tools','','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--disallowedTools','mcp__*','--no-session-persistence'],
  parse(text){
    const row=json(text);
    if(row.is_error||row.subtype!=='success')throw new BridgeError('agent_turn_failed');
    return {text:getText(row.result),usage:usage(row.usage)};
  }},
 antigravity:{bin:'agy',entry:'AGY_ENTRY',
  args:['--input-format','stream-json','--output-format','stream-json','--mode=plan','--sandbox','--disable-slash-commands','--print-timeout','2m'],
  encode:content=>JSON.stringify({event:'user',message:{content}})+'\n',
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
// Only OS and profile-location variables, not API keys, custom gateways, or server token.
export function cliEnv(env){
 const allow=new Set(['path','home','userprofile','homedrive','homepath','appdata','localappdata',
  'systemroot','windir','tmp','temp','tmpdir','lang','lc_all','xdg_config_home','xdg_cache_home',
  'xdg_data_home','xdg_runtime_dir','dbus_session_bus_address','codex_home','systemdrive',
  'programdata','programfiles','programfiles(x86)','username','user','logname']);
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
export function spawnCli(command,args,{env,cwd,input='',signal,timeout=90000,maxBytes=2*1024**2}){
 if(signal?.aborted)return Promise.reject(new BridgeError('cancelled',499));
 return new Promise((resolve,reject)=>{
  let stop,started; let bytes=0; const stdout=[],stderr=[];
  const child=spawn(command.file,[...command.prefix,...args],{cwd,env,shell:false,detached:process.platform!=='win32',windowsHide:true,stdio:['pipe','pipe','pipe']});
  const abort=()=>halt(new BridgeError('cancelled',499));
  function halt(error){
   if(stop)return;stop=error;
   if(process.platform!=='win32'&&child.pid){try{process.kill(-child.pid,'SIGKILL');return}catch{}}
   child.kill('SIGKILL');
  }
  const timer=setTimeout(()=>halt(new BridgeError('agent_timeout',504)),timeout);
  const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);};
  signal?.addEventListener('abort',abort,{once:true});
  child.on('spawn',()=>{started=true});
  const collect=into=>chunk=>{bytes+=chunk.length;if(bytes>maxBytes)halt(new BridgeError('agent_output_limit',502));else into.push(chunk);};
  child.stdout.on('data',collect(stdout));child.stderr.on('data',collect(stderr));
  child.stdin.on('error',()=>{});
  child.on('error',e=>{if(!started){cleanup();reject(new BridgeError(e.code==='ENOENT'?'cli_missing':'cli_unavailable',503));}});
  child.on('close',(code)=>{cleanup();if(stop)reject(stop);else resolve({code,stdout:Buffer.concat(stdout).toString('utf8'),stderr:Buffer.concat(stderr).toString('utf8')});});
  child.stdin.end(input,'utf8');
 });
}
export function failure(raw){
 if(/rate limit|usage limit|quota exceeded|too many requests|429/i.test(raw))return new BridgeError('agent_quota_or_rate_limit',429);
 if(/not logged in|authenticat|sign[ -]?in|login required|unauthorized/i.test(raw))return new BridgeError('agent_auth_required',503);
 if(/permission|approval/i.test(raw))return new BridgeError('agent_waiting_for_approval',409);
 return new BridgeError('agent_exited',502);
}
