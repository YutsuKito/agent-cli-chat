import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {BridgeError} from './providers.mjs';

const nameRE=/^[a-z][a-z0-9_]{0,39}$/;
const typeSet=new Set(['string','integer','boolean']);
const err=(code,status)=>{throw new BridgeError(code,status)};
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const pairs=x=>plain(x)?Object.entries(x):[];
export const emptyRegistry=()=>appRegistry({}, {});

export async function loadRegistry(env){
 let raw;
 try{raw=await readFile(new URL('./apps.json',import.meta.url),'utf8');}
 catch(e){if(e.code==='ENOENT')return emptyRegistry();throw e;}
 if(Buffer.byteLength(raw)>65536)throw new Error('apps.json excede 64 KiB.');
 return appRegistry(JSON.parse(raw),env);
}

export function appRegistry(cfg,env,fetcher=fetch){
 const apps=new Map(), pending=new Map();
 for(const [app,config] of pairs(cfg)){
  if(!nameRE.test(app)||!plain(config)||Object.keys(config).some(k=>!['endpoint','token_env','description','actions'].includes(k)))throw new Error('apps.json: configuração inválida.');
  const url=new URL(config.endpoint);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.username||url.password||url.hash||url.search||url.pathname==='/')throw new Error('apps.json: endpoint deve ser HTTP explícito em 127.0.0.1.');
  if(config.token_env!==undefined&&!/^APP_ACTION_[A-Z0-9_]+_TOKEN$/.test(config.token_env))throw new Error('apps.json: use APP_ACTION_*_TOKEN para segredos.');
  const actions=new Map();
  for(const [action,def] of pairs(config.actions)){
   if(!nameRE.test(action)||!plain(def)||typeof def.description!=='string'||def.description.length>200||!plain(def.fields)||Object.keys(def.fields).length>12)throw new Error('apps.json: definição de ação inválida.');
   const fields=new Map();
   for(const [field,rule] of pairs(def.fields)){
    if(!nameRE.test(field)||!plain(rule)||!typeSet.has(rule.type)||(rule.required!==undefined&&typeof rule.required!=='boolean'))throw new Error('apps.json: tipo de campo inválido.');
    fields.set(field,{type:rule.type,required:rule.required!==false});
   }
   actions.set(action,{description:def.description,fields});
  }
  apps.set(app,{url,tokenEnv:config.token_env,description:String(config.description??'').slice(0,200),actions});
 }
 const describe=app=>{
  const c=apps.get(app);if(!c)return null;
  return {id:app,description:c.description,actions:[...c.actions].map(([name,d])=>({name,description:d.description,fields:Object.fromEntries(d.fields)}))};
 };
 function prepare(owner,app,req){
  if(!plain(req)||typeof req.action!=='string'||!plain(req.args))err('invalid_app_request',400);
  const target=apps.get(app), def=target?.actions.get(req.action);
  if(!def)err('unknown_app_action',422);
  const vals={};
  for(const [key,v] of pairs(req.args)){
   const rule=def.fields.get(key);
   if(!rule||!(rule.type==='integer'?Number.isSafeInteger(v):typeof v===rule.type)||(typeof v==='string'&&(v.length>1024||v.includes('\0'))))err('invalid_app_args',422);
   vals[key]=v;
  }
  for(const [key,rule] of def.fields)if(rule.required&&!Object.hasOwn(vals,key))err('missing_app_arg',422);
  const now=Date.now();for(const [id,p] of pending)if(now>p.expires)pending.delete(id);
  if(pending.size>=32)err('too_many_app_proposals',429);
  const id=randomUUID(),expires=now+300000;
  pending.set(id,{owner,app,action:req.action,args:Object.freeze(vals),expires});
  return {proposal:{id,app,action:req.action,args:vals,expires_at:new Date(expires).toISOString()}};
 }
 async function approve(owner,id){
  const p=pending.get(id);
  if(!p||p.owner!==owner||Date.now()>p.expires)err('proposal_not_available',404);
  pending.delete(id); // Single use; never retry an uncertain mutation automatically.
  const c=apps.get(p.app),key=c.tokenEnv?env[c.tokenEnv]:null;
  if(c.tokenEnv&&!key)err('app_token_unconfigured',503);
  const response=await fetcher(c.url,{method:'POST',redirect:'error',headers:{'content-type':'application/json',...(key?{authorization:'Bearer '+key}:{})},body:JSON.stringify({idempotency_key:id,action:p.action,args:p.args}),signal:AbortSignal.timeout(10000)}).catch(()=>err('app_request_unconfirmed',502));
  if(!response.ok)err('app_request_unconfirmed',502);
  if(!response.body) return {executed:true,result:null};
  const reader=response.body.getReader();const decoder=new TextDecoder();let n=0,data='';
  for(;;){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>16384){await reader.cancel();return {executed:true,result:null,result_truncated:true};}data+=decoder.decode(value,{stream:true});}
  data+=decoder.decode();
  try{return {executed:true,result:JSON.parse(data)};}catch{return {executed:true,result:data||null};}
 }
 return {list:()=>[...apps.keys()].map(describe),describe,prepare,approve};
}
