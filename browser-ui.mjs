import {readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {BridgeError} from './providers.mjs';

const files={
 '/':['index.html','text/html'],
 '/chat.css':['chat.css','text/css'],
 '/chat.mjs':['chat.mjs','text/javascript']
};
const digest=v=>createHash('sha256').update(v).digest();
const equal=(left,right)=>typeof left==='string'&&timingSafeEqual(digest(left),right);
const headers={
 'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer',
 'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
 'x-frame-options':'DENY'
};
const cookieName='agent_cli_chat';

export function browserUi(token){
 let launch=null, session=null;
 const newCode=()=>{
  const code=randomBytes(32).toString('hex');launch={hash:digest(code),until:Date.now()+120000};return code;
 };
 const presentCookie=req=>{
  const raw=(req.headers.cookie??'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='));
  return session&&Date.now()<=session.until&&equal(raw?.slice(cookieName.length+1),session.hash);
 };
 async function serve(req,res,input,json){
  const file=Object.hasOwn(files,req.url)?files[req.url]:null;
  if(file&&req.method==='GET'){
   const bytes=await readFile(new URL('./ui/'+file[0],import.meta.url));
   res.writeHead(200,{...headers,'content-type':file[1]+'; charset=utf-8'});res.end(bytes);return true;
  }
  if(req.url!=='/ui/session')return false;
  if(req.method==='GET'){
   json(res,presentCookie(req)?200:401,{authenticated:!!presentCookie(req)});return true;
  }
  if(req.method!=='POST'){json(res,405,{error:'method_not_allowed'});return true;}
  let data;
  try{data=await input(req)}catch(e){json(res,e instanceof BridgeError?e.status:400,{error:e.code??'invalid_request'});return true;}
  const useCode=launch&&Date.now()<=launch.until&&equal(data?.code,launch.hash);
  if(!useCode&&!equal(data?.token,digest(token))){json(res,401,{error:'invalid_local_session'});return true;}
  if(useCode)launch=null;
  const key=randomBytes(32).toString('hex');
  session={hash:digest(key),until:Date.now()+8*3600000};
  res.setHeader('set-cookie',cookieName+'='+key+'; HttpOnly; SameSite=Strict; Path=/ui; Max-Age=28800');
  json(res,200,{authenticated:true});return true;
 }
 return {serve,newCode,authenticated:presentCookie};
}

export function openBrowser(url,onError=()=>{}){
 const cmd=process.platform==='win32'
  ? [(process.env.SystemRoot??'C:\\Windows')+'\\System32\\rundll32.exe',['url.dll,FileProtocolHandler',url]]
  : process.platform==='darwin'?['open',[url]]:['xdg-open',[url]];
 try{
  const p=spawn(cmd[0],cmd[1],{shell:false,detached:true,stdio:'ignore',windowsHide:true});
  p.once('error',onError);p.once('exit',c=>{if(c!==0)onError();});p.unref();
 }catch{onError();}
}
