import { pipeline } from "@huggingface/transformers";
import { readFileSync } from "node:fs";
const W="/data3/newhome/gyuch_an02/kairos/state/worktrees/job-1354-exp";
const entries=JSON.parse(readFileSync(W+"/catalog.json","utf8")).entries;
const {CASES,isRelevant}=await import(W+"/evals/judges/cases.mjs");
const V=JSON.parse(readFileSync("/tmp/emb/vecs.json","utf8"));
const ex=await pipeline("feature-extraction","Xenova/multilingual-e5-small",{dtype:"q8"});
const KS=[3,5,10,15,20];const hit=Object.fromEntries(KS.map(k=>[k,0]));const hitKo=Object.fromEntries(KS.map(k=>[k,0]));
let mrr=0,tq=0,ko=0;
for(const c of CASES){
  const t=performance.now();
  const o=await ex("query: "+c.q,{pooling:"mean",normalize:true});tq+=performance.now()-t;
  const q=o.data;const sc=V.v.map((v,i)=>{let s=0;for(let j=0;j<V.d;j++)s+=v[j]*q[j];return [s,i]}).sort((a,b)=>b[0]-a[0]).slice(0,20);
  const rk=sc.findIndex(([,i])=>isRelevant(c,entries[i]))+1;
  if(rk>0)mrr+=1/rk;
  const isKo=/[가-힣]/.test(c.q);if(isKo)ko++;
  for(const k of KS) if(rk>0&&rk<=k){hit[k]++;if(isKo)hitKo[k]++}
}
console.log("n",CASES.length,"ko",ko,"ms/query(embed)",(tq/CASES.length).toFixed(1));
console.log("e5-small hit",JSON.stringify(hit),"MRR",(mrr/CASES.length).toFixed(2));
console.log("KO only",JSON.stringify(hitKo));
