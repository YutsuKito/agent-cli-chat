// Live record of what the CLI is doing during the current run: tools and commands, short text,
// tool results, and tokens so far. One run at a time, so one record is enough.
const CAP=300;

export function progressTracker(){
 let run=null;
 const totals=()=>{
  let input=0,output=0;
  for(const u of run.usage.values()){input+=u.input;output+=u.output;}
  return {input_tokens:input,output_tokens:output};
 };
 return {
  start(id){run={id,started:Date.now(),seq:0,events:[],usage:new Map(),done:false};},
  // usage events update the token count by message id (the same message is streamed in several events)
  push(event){
   if(!run||run.done)return;
   if(event.kind==='usage'){run.usage.set(event.message_id,{input:event.input,output:event.output});return;}
   run.seq++;
   run.events.push({seq:run.seq,at_ms:Date.now()-run.started,...event});
   if(run.events.length>CAP)run.events.shift();
  },
  events(){return run?run.events.slice():[];},
  snapshot(after=0){
   if(!run)return {active:false,request_id:null,elapsed_ms:0,tokens:{input_tokens:0,output_tokens:0},events:[],last_seq:0};
   return {active:!run.done,request_id:run.id,elapsed_ms:Date.now()-run.started,tokens:totals(),
    events:run.events.filter(e=>e.seq>after),last_seq:run.seq};
  },
  end(){if(run)run.done=true;},
 };
}
