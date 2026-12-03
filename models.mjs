// Catalog of the models each CLI accepts, with the effort levels each model takes.
// Sources: Codex `codex debug models` (visible entries only) and the Claude API models/effort
// docs (retired and limited-access models are left out). Antigravity has no offline catalog:
// its list is read from `agy models` at startup and these slugs are the documented fallback.
// Antigravity models carry their effort in the name (e.g. gemini-4-neon-high), so they take no effort level.
const ALL=['low','medium','high','xhigh','max'];
const CODEX=[...ALL,'ultra'];
const NO_XHIGH=['low','medium','high','max'];
const NONE=[];

export const defaults={
 codex:[
  ['gpt-6.1-sol',CODEX],['gpt-6-astra',CODEX],['gpt-6-sol',CODEX],['gpt-6-luna',ALL],
  ['gpt-5.6-sol',CODEX],['gpt-6.1-terra',CODEX],['gpt-5.6-terra',CODEX],['gpt-5.6-luna',ALL],
  ['gpt-5.5',['low','medium','high','xhigh']]
 ],
 claude:[
  // Active models only, by exact ID. Aliases, retired and limited-access models are left out.
  ['claude-fable-5-2',ALL],['claude-fable-5-1',ALL],['claude-fable-5',ALL],
  ['claude-opus-5-5',ALL],['claude-opus-5',ALL],['claude-opus-4-8',ALL],['claude-opus-4-7',ALL],['claude-opus-4-6',NO_XHIGH],
  ['claude-sonnet-5-5',ALL],['claude-sonnet-5',ALL],['claude-sonnet-4-6',NO_XHIGH],
  ['claude-haiku-5-5',ALL],['claude-haiku-4-5',NONE]
 ],
 antigravity:[
  ['gemini-4-neon-xhigh',NONE],['gemini-4-neon-high',NONE],['gemini-4-neon-medium',NONE],['gemini-4-neon-low',NONE],
  ['gemini-4-carbon-high',NONE],['gemini-4-carbon-medium',NONE],['gemini-4-carbon-low',NONE],
  ['gemini-4-hydrogen-xhigh',NONE],['gemini-4-hydrogen-high',NONE],['gemini-4-hydrogen-medium',NONE],['gemini-4-hydrogen-low',NONE],
  ['gemini-pro-orchestrator-neon',NONE],['gemini-pro-orchestrator',NONE],
  ['gemini-4-argon-high',NONE],['gemini-4-argon-medium',NONE],
  ['gemini-3.8-flash-high',NONE],['gemini-3.8-flash-medium',NONE],
  ['gemini-3.7-flash-high',NONE],['gemini-3.7-flash-medium',NONE],
  ['gemini-3.6-flash-high',NONE],['gemini-3.6-flash-medium',NONE],
  ['gemini-3.1-pro-high',NONE]
 ],
};
// Used for ids that are not in the table (set by BRIDGE_*_MODELS or discovered at runtime).
const generic={codex:[],claude:[],antigravity:NONE};
const ID=/^[A-Za-z0-9][A-Za-z0-9 ._()/-]{0,79}$/;

// discovered: { antigravity: ['gemini-…'] } from `agy models`, used when BRIDGE_*_MODELS is unset.
export function catalog(env={},discovered={}){
 return Object.fromEntries(Object.entries(defaults).map(([agent,initial])=>{
  const table=new Map(initial);
  const configured=env['BRIDGE_'+agent.toUpperCase()+'_MODELS'];
  const ids=configured!==undefined
   ? configured.split(',').map(v=>v.trim()).filter(v=>ID.test(v))
   : (discovered[agent]?.length?discovered[agent]:initial.map(([id])=>id));
  return [agent,[...new Set(ids)].slice(0,30).map(id=>({id,efforts:[...(table.get(id)??generic[agent])]}))];
 }));
}

// Levels allowed for a model; without a model choice, every level any model of that CLI accepts.
export function effortLevels(cat,agent,model){
 if(model)return cat[agent].find(m=>m.id===model)?.efforts??[];
 return [...new Set(cat[agent].flatMap(m=>m.efforts))];
}
