
const [verb,one,two,three,...extra]=process.argv.slice(2);
const token=process.env.BRIDGE_TOKEN;
const port=Number(process.env.BRIDGE_PORT??8765);
const help='Uso: npm run bridge -- agents | models [provedor] | chat <provedor> [modelo] | apps | prepare <app> <ação> | approve <id>\nPara chat e prepare, envie o texto ou JSON pelo stdin.';
const show=(x)=>console.log(JSON.stringify(x,null,2));
async function stdin(){
 if(process.stdin.isTTY)throw new Error('Envie a entrada pelo stdin.');
 let n=0,b=[];
 for await(const c of process.stdin){n+=c.length;if(n>24000)throw new Error('Entrada excede 24 KB.');b.push(c)}
 return Buffer.concat(b).toString('utf8').trim().replace(/^\uFEFF/,'');
}
async function request(path,body){
 if(!token)throw new Error('Configure BRIDGE_TOKEN com npm run setup e reinicie o servidor.');
 if(!Number.isSafeInteger(port)||port<1024||port>65535)throw new Error('BRIDGE_PORT inválida.');
 const response=await fetch('http://127.0.0.1:'+port+path,{headers:{authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{})},...(body&&{method:'POST',body:JSON.stringify(body)}),signal:AbortSignal.timeout(320000)});
 const data=await response.json();if(!response.ok)throw new Error(data.error??('HTTP '+response.status));
 return data;
}
try{
 if(extra.length||three)throw new Error(help);
 if(verb==='agents'&&!one)show(await request('/v1/agents'));
 else if(verb==='models'&&!two){const r=await request('/v1/agents');const a=r.agents.filter(x=>!one||x.id===one);if(!a.length)throw new Error('Provedor desconhecido.');show(a.map(({id,models})=>({id,models})));}
 else if(verb==='chat'&&one){show(await request('/v1/run',{agent:one,prompt:await stdin(),...(two&&{model:two})}));}
 else if(verb==='apps'&&!one)show(await request('/v1/apps'));
 else if(verb==='prepare'&&one&&two)show(await request('/v1/actions/prepare',{app:one,action:two,args:JSON.parse(await stdin())}));
 else if(verb==='approve'&&one&&!two)show(await request('/v1/actions/approve',{id:one}));
 else if(!verb||verb==='--help')console.log(help);
 else throw new Error(help);
}catch(e){console.error(e?.message??'Falha na chamada local.');process.exitCode=1;}
