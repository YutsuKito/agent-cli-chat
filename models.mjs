export const defaults={
 codex:['gpt-6.2-sol','gpt-6.2-astra'],
 claude:['sonnet','opus','haiku'],
 antigravity:['Gemini 3.6 Flash (High)']
};
export function catalog(env){
 return Object.fromEntries(Object.entries(defaults).map(([agent,initial])=>{
  const configured=env['BRIDGE_'+agent.toUpperCase()+'_MODELS'];
  const list=configured===undefined?initial:configured.split(',').map(v=>v.trim()).filter(v=>/^[A-Za-z0-9][A-Za-z0-9 ._()/-]{0,79}$/.test(v));
  return [agent,[...new Set(list)].slice(0,30)];
 }));
}
