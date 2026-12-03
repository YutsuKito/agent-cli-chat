import { createHash, randomBytes, randomUUID } from 'node:crypto';

// Holds tool-use requests from "Solicitar aprovação" runs until the operator answers in the chat.
// Each run gets its own secret; the PreToolUse hook presents it, so only that run can ask.
// Pending requests of a run are denied when the run ends, times out, or is cancelled.
const MAX_PENDING=20;
const digest=v=>createHash('sha256').update(v).digest('hex');

function summarize(tool,input){
 const text=typeof input?.command==='string'?input.command
  :typeof input?.file_path==='string'?(tool+': '+input.file_path)
  :typeof input?.url==='string'?(tool+': '+input.url)
  :JSON.stringify(input??{});
 return text.slice(0,1000);
}

export function approvalBroker({timeoutMs=300000}={}){
 const runs=new Map();     // runId -> secret digest
 const bySecret=new Map(); // secret digest -> runId
 const pending=new Map();  // approval id -> {id, runId, tool_name, summary, created_at, started, resolve, timer}
 const waited=new Map();   // runId -> ms spent waiting for the operator

 function settle(item,result){
  clearTimeout(item.timer);pending.delete(item.id);item.resolve(result);
  waited.set(item.runId,(waited.get(item.runId)??0)+Date.now()-item.started);
 }
 return {
  begin(runId){
   const secret=randomBytes(32).toString('hex'), key=digest(secret);
   runs.set(runId,key);bySecret.set(key,runId);
   return secret;
  },
  // Ends the run's approvals and returns the total time it spent waiting for the operator.
  end(runId){
   const key=runs.get(runId);
   if(key){runs.delete(runId);bySecret.delete(key);}
   for(const item of [...pending.values()])
    if(item.runId===runId)settle(item,{decision:'deny',reason:'A execução terminou antes da aprovação.'});
   const total=waited.get(runId)??0;waited.delete(runId);
   return total;
  },
  // Resolves when the operator decides; returns null when the secret does not belong to a live run.
  request(secret,body){
   const runId=typeof secret==='string'?bySecret.get(digest(secret)):undefined;
   if(!runId)return null;
   const live=[...pending.values()].filter(p=>p.runId===runId).length;
   if(live>=MAX_PENDING)return Promise.resolve({decision:'deny',reason:'Há aprovações demais pendentes.'});
   return new Promise(resolve=>{
    const id=randomUUID();
    const item={id,runId,tool_name:String(body?.tool_name??'').slice(0,100),
     summary:summarize(String(body?.tool_name??''),body?.tool_input),created_at:new Date().toISOString(),started:Date.now(),resolve,
     timer:setTimeout(()=>settle(item,{decision:'deny',reason:'Tempo para aprovar esgotado.'}),timeoutMs)};
    pending.set(id,item);
   });
  },
  list(){
   return [...pending.values()].map(({id,tool_name,summary,created_at})=>({id,tool_name,summary,created_at}));
  },
  decide(id,decision){
   const item=pending.get(id);
   if(!item)return false;
   const allow=decision==='allow';
   settle(item,{decision:allow?'allow':'deny',reason:allow?'Aprovado pelo operador no chat.':'Negado pelo operador no chat.'});
   return true;
  },
 };
}
