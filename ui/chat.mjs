const $=id=>document.getElementById(id);
const names={codex:'Codex',claude:'Claude Code',antigravity:'Antigravity'};
const effortName={low:'Baixo',medium:'Médio',high:'Alto',xhigh:'Muito alto',max:'Máximo',ultra:'Ultra'};
const modeName={approval:'Solicitar aprovação',yolo:'Yolo'};
const friendly={unauthorized:'A sessão local terminou. Entre novamente.',invalid_local_session:'Token local inválido ou link expirado.',effort_not_available:'Esse esforço não existe para o modelo escolhido.',cli_missing:'CLI não encontrada neste computador.',agy_strict_profile_required:'Falta ativar o perfil seguro do Antigravity.',codex_chatgpt_login_required:'Entre no Codex com sua conta ChatGPT.',claude_subscription_login_required:'Entre no Claude Code com sua conta Claude.',agent_quota_or_rate_limit:'A CLI atingiu um limite de uso ou de chamadas.',agent_timeout:'O agente demorou a responder e foi interrompido.',agent_waiting_for_approval:'A CLI precisa de aprovação no terminal.',model_not_available:'Esse modelo não está na lista local.',bridge_busy:'Já existe uma chamada em andamento.',agent_turn_failed:'A CLI não concluiu a tarefa.',agent_exited:'A CLI não concluiu a chamada. Confira o terminal.'};
const agent=$('agent'), model=$('model'), effort=$('effort'), effortField=$('effort-field'), mode=$('mode'), prompt=$('prompt'), send=$('send'), messages=$('messages');
const approvalsBox=$('approvals'), yoloNote=$('yolo-note'), sessionCost=$('session-cost'), workdir=$('workdir');
let list=[], history=[], busy=false, connected=false, spent=0, spentKnown=false, lastPending=[];
const option=(value,label)=>new Option(label,value);
const usd=v=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'USD',minimumFractionDigits:4,maximumFractionDigits:4}).format(v);
function fitHistory(text){
 const previous=history.slice(-10).map(m=>(m.role==='user'?'Você: ':'Agente: ')+m.text).join('\n').slice(-3800);
 const current='Sua mensagem: '+text;
 return previous&&current.length+45<6000?('Histórico do chat, como contexto:\n'+previous.slice(-(6000-current.length-39))+'\n\n'+current):text.slice(0,6000);
}
async function api(url,body){
 const r=await fetch(url,{credentials:'same-origin',...(body&&{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
 const data=await r.json();
 if(!r.ok){const base=friendly[data.error]??'A chamada falhou ('+(data.error??r.status)+').';throw Object.assign(new Error(data.detail?base+' Motivo: '+data.detail+'.':base),{reason:data.error});}
 return data;
}
function selection(){
 const p=list.find(a=>a.id===agent.value);
 model.replaceChildren(option('','Padrão da CLI'),...(p?.models??[]).map(m=>option(m,m)));
 levels();
 update();
}
// Effort options depend on the chosen model; without a model they are the union of all of them.
function levels(){
 const p=list.find(a=>a.id===agent.value);
 const available=(model.value?p?.model_efforts?.[model.value]:p?.efforts)??[];
 const keep=effort.value;
 effort.replaceChildren(option('','Padrão da CLI'),...available.map(l=>option(l,effortName[l]??l)));
 effort.value=available.includes(keep)?keep:'';
 // No levels (e.g. Antigravity, whose effort is part of the model name): the control is not shown at all.
 effortField.hidden=available.length===0;
 update();
}
function update(){
 const p=list.find(a=>a.id===agent.value);const enabled=connected&&!!p?.installed&&!p.profile_required;
 agent.disabled=!connected||busy;model.disabled=!connected||busy;mode.disabled=!connected||busy;
 effort.disabled=!connected||busy||effort.options.length<2;
 yoloNote.hidden=mode.value!=='yolo';
 prompt.disabled=!enabled||busy;send.disabled=!enabled||busy;$('clear').disabled=!connected||busy;
 $('agent-info').textContent=!connected?'':(p?.profile_required?'Configure o perfil seguro do Antigravity.':!p?.installed?'CLI não instalada ou não encontrada.':'CLI encontrada. O login é verificado no envio quando suportado.');
}
function add(who,text,kind='',lines=[]){
 $('empty').hidden=true;
 const node=document.createElement('article');node.className='message '+kind;
 const meta=document.createElement('p');meta.className='meta';meta.textContent=who;
 const content=document.createElement('p');content.className='content';content.textContent=text;
 node.append(meta,content);
 for(const line of lines){const u=document.createElement('p');u.className='usage';u.textContent=line;node.append(u);}
 messages.append(node);messages.scrollTop=messages.scrollHeight;return node;
}
const dur=ms=>ms<60000?(ms/1000).toFixed(1)+' s':Math.floor(ms/60000)+' min '+String(Math.round((ms%60000)/1000)).padStart(2,'0')+' s';
const elapsed=s=>s<60?s+' s':Math.floor(s/60)+' min '+String(s%60).padStart(2,'0')+' s';
function runLines(r){
 const lines=['Tempo total: '+dur(r.elapsed_ms??0)];
 if(r.approval_wait_ms>0)lines.push('Esperando sua aprovação: '+dur(r.approval_wait_ms)+' · trabalho da CLI: '+dur(Math.max(0,(r.elapsed_ms??0)-r.approval_wait_ms)));
 if(r.usage?.input_tokens!=null||r.usage?.output_tokens!=null)lines.push('Tokens reportados: '+(r.usage.input_tokens??'–')+' entrada · '+(r.usage.output_tokens??'–')+' saída');
 lines.push(r.cost_usd!=null?'Custo: '+usd(r.cost_usd):'Custo não informado pela CLI');
 if(r.denied_actions>0)lines.push(r.denied_actions+(r.denied_actions===1?' ação negada':' ações negadas')+' pela aprovação');
 return lines;
}
function showSpent(){sessionCost.textContent='Custo informado pela CLI: '+(spentKnown?usd(spent):'—');}
function showLock(message=''){
 connected=false;$('status').textContent='Sessão local';$('lock').hidden=false;$('login-error').textContent=message;update();
}
async function openChat(){
 const data=await api('/ui/agents');list=data.agents;
 connected=true;$('lock').hidden=true;$('status').textContent='Local';
 workdir.textContent='Pasta de trabalho: '+data.workdir;
 agent.replaceChildren(...list.map(a=>option(a.id,(names[a.id]??a.id)+(a.installed?'':' · não instalado'))));
 agent.value=(list.find(a=>a.installed&&!a.profile_required)??list[0])?.id??'';selection();
}
agent.addEventListener('change',selection);
model.addEventListener('change',levels);
mode.addEventListener('change',update);
$('clear').addEventListener('click',()=>{history=[];spent=0;spentKnown=false;showSpent();for(const n of messages.querySelectorAll('.message'))n.remove();$('empty').hidden=false;prompt.focus();});
$('login').addEventListener('submit',async e=>{e.preventDefault();const token=$('key').value;$('key').value='';try{await api('/ui/session',{token});await openChat();}catch(err){showLock(err.message);}});
prompt.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(!send.disabled)$('composer').requestSubmit();}});

// Requests from the CLI that wait for the operator. Shown while a run is in progress.
const cards=new Map();
// The run in progress: where its activity is shown and how far it has been read.
let live=null;
function renderApprovals(items){
 lastPending=items;
 const ids=new Set(items.map(i=>i.id));
 for(const [id,node] of cards)if(!ids.has(id)){node.remove();cards.delete(id);}
 for(const item of items){
  if(cards.has(item.id))continue;
  const card=document.createElement('article');card.className='approval';
  const title=document.createElement('p');title.className='meta';title.textContent='Aprovação necessária · '+item.tool_name;
  const body=document.createElement('pre');body.textContent=item.summary;
  const actions=document.createElement('div');actions.className='approval-actions';
  const deny=document.createElement('button');deny.type='button';deny.className='quiet';deny.textContent='Negar';
  const allow=document.createElement('button');allow.type='button';allow.textContent='Aprovar';
  const decide=async decision=>{
   deny.disabled=allow.disabled=true;
   try{await api('/ui/approvals/decide',{id:item.id,decision});}catch{}
   cards.delete(item.id);card.remove();approvalsBox.hidden=cards.size===0;
  };
  allow.addEventListener('click',()=>decide('allow'));deny.addEventListener('click',()=>decide('deny'));
  actions.append(deny,allow);card.append(title,body,actions);
  cards.set(item.id,card);approvalsBox.append(card);
 }
 approvalsBox.hidden=cards.size===0;
}
const clock=ms=>{const s=Math.floor(ms/1000);return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');};
const count=n=>n>=1000?(n/1000).toFixed(1)+' mil':String(n??0);
// One line of activity: a tool or command (with its status once the result arrives) or a short text.
function eventNode(ev,rows){
 const li=document.createElement('li');
 if(ev.kind==='tool'){
  const when=document.createElement('span');when.className='when';when.textContent=clock(ev.at_ms??0);
  const name=document.createElement('strong');name.textContent=ev.tool;
  const what=document.createElement('code');what.textContent=ev.summary||'';
  const status=document.createElement('span');status.className='status';status.textContent='…';
  li.append(when,name,what,status);
  if(ev.id&&rows)rows.set(ev.id,status);
  return li;
 }
 if(ev.kind==='result'){
  const status=rows?.get(ev.id);
  if(status){status.textContent=ev.ok?'✓':'✗';status.className='status '+(ev.ok?'ok':'fail');status.title=ev.snippet??'';}
  return null;
 }
 if(ev.kind==='text'){
  const when=document.createElement('span');when.className='when';when.textContent=clock(ev.at_ms??0);
  const text=document.createElement('span');text.className='text';text.textContent=ev.text;
  li.append(when,text);
  return li;
 }
 return null;
}
function renderProgress(snap){
 if(!live)return;
 for(const ev of snap.events){
  live.lastSeq=Math.max(live.lastSeq,ev.seq);
  const node=eventNode(ev,live.rows);
  if(node)live.feed.append(node);
 }
 if(snap.events.length)messages.scrollTop=messages.scrollHeight;
 live.tokens.textContent='Tokens até agora: '+count(snap.tokens.input_tokens)+' entrada (com cache) · '+count(snap.tokens.output_tokens)+' saída';
}
// The finished run keeps its activity, so the steps can be reviewed after the answer.
function activityDetails(activity){
 const details=document.createElement('details');details.className='activity-done';
 const summary=document.createElement('summary');
 summary.textContent='Ações desta execução ('+activity.filter(e=>e.kind==='tool').length+')';
 const list=document.createElement('ol');list.className='activity';
 const rows=new Map();
 for(const ev of activity){const node=eventNode(ev,rows);if(node)list.append(node);}
 details.append(summary,list);return details;
}
let polling=false;
async function pollApprovals(){
 if(polling)return;polling=true;
 try{
  while(busy){
   try{renderApprovals((await api('/ui/approvals')).pending);}catch{}
   try{renderProgress(await api('/ui/progress?after='+(live?live.lastSeq:0)));}catch{}
   await new Promise(r=>setTimeout(r,800));
  }
 }finally{polling=false;renderApprovals([]);}
}
$('composer').addEventListener('submit',async e=>{
 e.preventDefault();const text=prompt.value.trim();if(!text||busy||send.disabled)return;
 const id=agent.value, chosen=model.value, level=effort.value, run=mode.value, request=fitHistory(text);
 prompt.value='';add('Você',text,'user');busy=true;update();pollApprovals();
 const pending=add(names[id],'Aguardando a CLI…');
 const feed=document.createElement('ol');feed.className='activity';
 const tokens=document.createElement('p');tokens.className='usage';
 pending.append(feed,tokens);
 live={feed,tokens,lastSeq:0,rows:new Map()};
 const started=Date.now();
 // Live status, so a long run never looks frozen: what it is doing and for how long.
 const tick=setInterval(()=>{
  const s=Math.floor((Date.now()-started)/1000), wait=lastPending[0];
  pending.querySelector('.content').textContent=wait?'Aguardando sua aprovação: '+wait.tool_name+' · '+elapsed(s):'Executando · '+elapsed(s);
 },1000);
 try{
  const result=await api('/ui/run',{agent:id,prompt:request,mode:run,...(chosen?{model:chosen}:{}),...(level?{effort:level}:{})});
  clearInterval(tick);pending.remove();
  const reply=result.text||'A CLI terminou sem texto final.';
  const bubble=add(names[id]+(chosen?' · '+chosen:'')+(level?' · esforço '+(effortName[level]??level):'')+' · '+modeName[run],reply,'',runLines(result));
  if(result.activity?.length)bubble.append(activityDetails(result.activity));
  history.push({role:'user',text},{role:'assistant',text:reply});
  if(history.length>20)history=history.slice(-20);
  if(result.cost_usd!=null){spent+=result.cost_usd;spentKnown=true;}
  showSpent();
 }catch(err){clearInterval(tick);pending.remove();add(names[id],err.message,'error');if(err.reason==='unauthorized')showLock(err.message);}
 finally{clearInterval(tick);lastPending=[];live=null;busy=false;update();if(!prompt.disabled)prompt.focus();}
});
const launch=location.hash.slice(1);
if(launch)window.history.replaceState(null,'',location.pathname+location.search);
showSpent();
try{
 if(launch)await api('/ui/session',{code:launch});
 await openChat();
}catch(e){
 if(launch){try{await openChat();}catch{showLock(e.message);}}else showLock();
}
