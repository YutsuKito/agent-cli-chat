const $=id=>document.getElementById(id);
const names={codex:'Codex',claude:'Claude Code',antigravity:'Antigravity'};
const friendly={unauthorized:'A sessão local terminou. Entre novamente.',invalid_local_session:'Token local inválido ou link expirado.',cli_missing:'CLI não encontrada neste computador.',agy_strict_profile_required:'Falta ativar o perfil seguro do Antigravity.',codex_chatgpt_login_required:'Entre no Codex com sua conta ChatGPT.',claude_subscription_login_required:'Entre no Claude Code com sua conta Claude.',agent_quota_or_rate_limit:'A CLI atingiu um limite de uso ou de chamadas.',agent_timeout:'O agente demorou a responder e foi interrompido.',agent_waiting_for_approval:'A CLI precisa de aprovação no terminal.',model_not_available:'Esse modelo não está na lista local.',bridge_busy:'Já existe uma chamada em andamento.',agent_turn_failed:'A CLI não concluiu a chamada. Confira o modelo e o login no terminal.',agent_exited:'A CLI não concluiu a chamada. Confira o terminal.'};
const agent=$('agent'), model=$('model'), prompt=$('prompt'), send=$('send'), messages=$('messages');
let list=[], history=[], busy=false, connected=false;
const option=(value,label)=>new Option(label,value);
function fitHistory(text){
 const previous=history.slice(-10).map(m=>(m.role==='user'?'Você: ':'Agente: ')+m.text).join('\n').slice(-3800);
 const current='Sua mensagem: '+text;
 return previous&&current.length+45<6000?('Histórico do chat, como contexto:\n'+previous.slice(-(6000-current.length-39))+'\n\n'+current):text.slice(0,6000);
}
async function api(url,body){
 const r=await fetch(url,{credentials:'same-origin',...(body&&{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
 const data=await r.json();
 if(!r.ok)throw Object.assign(new Error(friendly[data.error]??'A chamada falhou ('+(data.error??r.status)+').'),{reason:data.error});
 return data;
}
function selection(){
 const p=list.find(a=>a.id===agent.value);
 model.replaceChildren(option('','Padrão da CLI'),...(p?.models??[]).map(m=>option(m,m)));
 update();
}
function update(){
 const p=list.find(a=>a.id===agent.value);const enabled=connected&&!!p?.installed&&!p.profile_required;
 agent.disabled=!connected||busy;model.disabled=!connected||busy;
 prompt.disabled=!enabled||busy;send.disabled=!enabled||busy;$('clear').disabled=!connected||busy;
 $('agent-info').textContent=!connected?'':(p?.profile_required?'Configure o perfil seguro do Antigravity.':!p?.installed?'CLI não instalada ou não encontrada.':'CLI encontrada. O login é verificado no envio quando suportado.');
}
function add(who,text,kind='',usage){
 $('empty').hidden=true;
 const node=document.createElement('article');node.className='message '+kind;
 const meta=document.createElement('p');meta.className='meta';meta.textContent=who;
 const content=document.createElement('p');content.className='content';content.textContent=text;
 node.append(meta,content);
 if(usage?.input_tokens!=null||usage?.output_tokens!=null){const u=document.createElement('p');u.className='usage';u.textContent='Tokens reportados: '+(usage.input_tokens??'–')+' entrada · '+(usage.output_tokens??'–')+' saída';node.append(u);}
 messages.append(node);messages.scrollTop=messages.scrollHeight;return node;
}
function showLock(message=''){
 connected=false;$('status').textContent='Sessão local';$('lock').hidden=false;$('login-error').textContent=message;update();
}
async function openChat(){
 const data=await api('/ui/agents');list=data.agents;
 connected=true;$('lock').hidden=true;$('status').textContent='Local';
 agent.replaceChildren(...list.map(a=>option(a.id,(names[a.id]??a.id)+(a.installed?'':' · não instalado'))));
 agent.value=(list.find(a=>a.installed&&!a.profile_required)??list[0])?.id??'';selection();
}
agent.addEventListener('change',selection);
$('clear').addEventListener('click',()=>{history=[];for(const n of messages.querySelectorAll('.message'))n.remove();$('empty').hidden=false;prompt.focus();});
$('login').addEventListener('submit',async e=>{e.preventDefault();const token=$('key').value;$('key').value='';try{await api('/ui/session',{token});await openChat();}catch(err){showLock(err.message);}});
prompt.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(!send.disabled)$('composer').requestSubmit();}});
$('composer').addEventListener('submit',async e=>{
 e.preventDefault();const text=prompt.value.trim();if(!text||busy||send.disabled)return;
 const id=agent.value, chosen=model.value, request=fitHistory(text);
 prompt.value='';add('Você',text,'user');busy=true;update();
 const pending=add(names[id],'Aguardando a CLI…');
 try{
  const result=await api('/ui/run',{agent:id,prompt:request,...(chosen?{model:chosen}:{})});
  pending.remove();add(names[id]+(chosen?' · '+chosen:''),result.text,'',result.usage);
  history.push({role:'user',text},{role:'assistant',text:result.text});
  if(history.length>20)history=history.slice(-20);
 }catch(err){pending.remove();add(names[id],err.message,'error');if(err.reason==='unauthorized')showLock(err.message);}
 finally{busy=false;update();if(!prompt.disabled)prompt.focus();}
});
const launch=location.hash.slice(1);
if(launch)window.history.replaceState(null,'',location.pathname+location.search);
try{
 if(launch)await api('/ui/session',{code:launch});
 await openChat();
}catch(e){
 if(launch){try{await openChat();}catch{showLock(e.message);}}else showLock();
}
