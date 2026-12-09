import { pipeline, env } from "@huggingface/transformers";
import { readFileSync, writeFileSync } from "node:fs";
const W="/data3/newhome/gyuch_an02/kairos/state/worktrees/job-1354-exp";
const cat=JSON.parse(readFileSync(W+"/catalog.json","utf8"));
const entries=cat.entries??cat;
const t0=Date.now();
const ex=await pipeline("feature-extraction","Xenova/multilingual-e5-small",{dtype:"q8"});
console.log("model load ms",Date.now()-t0, "entries",entries.length);
const txt=e=>"passage: "+[e.name,e.description,(e.search_terms||[]).slice(0,6).join(", ")].join(". ").slice(0,400);
const N=+process.argv[2]||entries.length;
const vecs=[];const t1=Date.now();
for(let i=0;i<N;i+=32){
  const b=entries.slice(i,i+32).map(txt);
  const o=await ex(b,{pooling:"mean",normalize:true});
  const d=o.dims[1];
  for(let j=0;j<b.length;j++) vecs.push(Float32Array.from(o.data.slice(j*d,(j+1)*d)));
  if(i%640===0) console.log(i,Date.now()-t1,"ms");
}
console.log("embed total ms",Date.now()-t1,"per entry",((Date.now()-t1)/N).toFixed(1));
writeFileSync("/tmp/emb/vecs.json",JSON.stringify({n:N,d:vecs[0].length,v:vecs.map(v=>Array.from(v,x=>Math.round(x*127)))}));
