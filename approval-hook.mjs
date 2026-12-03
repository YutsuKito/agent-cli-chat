// PreToolUse hook for "Solicitar aprovação". Claude Code runs it before a tool call, sends the
// request to the local bridge and waits for the operator's answer in the chat. Any failure denies.
const url=process.env.BRIDGE_APPROVAL_URL, secret=process.env.BRIDGE_APPROVAL_SECRET;

function answer(decision,reason){
 process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',
  permissionDecision:decision,permissionDecisionReason:reason}}));
}

async function main(){
 const chunks=[];
 for await(const chunk of process.stdin)chunks.push(chunk);
 let input;
 try{input=JSON.parse(Buffer.concat(chunks).toString('utf8'));}
 catch{return answer('deny','Entrada inválida para a aprovação.');}
 if(!url||!secret)return answer('deny','A ponte não está ligada a esta execução.');
 try{
  const response=await fetch(url,{method:'POST',signal:AbortSignal.timeout(310000),
   headers:{'content-type':'application/json','x-approval-secret':secret},
   body:JSON.stringify({tool_name:input.tool_name,tool_input:input.tool_input,tool_use_id:input.tool_use_id})});
  const result=await response.json();
  if(!response.ok)return answer('deny','A ponte recusou a aprovação.');
  return answer(result.decision==='allow'?'allow':'deny',String(result.reason??''));
 }catch{
  return answer('deny','Não foi possível consultar a aprovação.');
 }
}

await main();
