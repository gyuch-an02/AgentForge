import { pipeline } from "@huggingface/transformers";
import { readFileSync } from "node:fs";
const W="/data3/newhome/gyuch_an02/kairos/state/worktrees/job-1354-exp";
const entries=JSON.parse(readFileSync(W+"/catalog.json","utf8")).entries;
const {CASES,isRelevant}=await import(W+"/evals/judges/cases.mjs");
const {buildNgramIndex,ngramRank}=await import(W+"/hooks/ngram.mjs");
const idx=buildNgramIndex(entries);
const V=JSON.parse(readFileSync("/tmp/emb/vecs.json","utf8"));
const ex=await pipeline("feature-extraction","Xenova/multilingual-e5-small",{dtype:"q8"});
const KS=[3,5,10,15,20];const hit=Object.fromEntries(KS.map(k=>[k,0]));let mrr=0;
for(const c of CASES){
  const q=(await ex("query: "+c.q,{pooling:"mean",normalize:true})).data;
  const e5=V.v.map((v,i)=>{let s=0;for(let j=0;j<V.d;j++)s+=v[j]*q[j];return [s,i]}).sort((a,b)=>b[0]-a[0]).slice(0,30).map(([,i])=>entries[i]);
  const ng=ngramRank(idx,c.q,{limit:30}).map(r=>r.entry);
  const f=new Map();
  for(const L of [e5,ng]) L.forEach((e,r)=>f.set(e,(f.get(e)||0)+1/(30+r+1)));
  const list=[...f].sort((a,b)=>b[1]-a[1]).slice(0,20).map(x=>x[0]);
  const rk=list.findIndex(e=>isRelevant(c,e))+1;
  if(rk>0)mrr+=1/rk;
  for(const k of KS) if(rk>0&&rk<=k)hit[k]++;
}
console.log("ngram+e5 rrf",JSON.stringify(hit),"MRR",(mrr/CASES.length).toFixed(2));
