#!/usr/bin/env node
// Six-plan comparison for DESIGN §11 (kairos-job-1408): how the purpose line (`when`) is indexed, and an
// embedding mix, on the existing benchmarks AND the false-positive contrast set, with per-question sign
// tests against A.
//   node --import tsx evals/judges/compare-plans.mjs [--e5 vecs.json --deps <dir with @huggingface/transformers>] [--json]
// Plans (A is what ships):
//   A    `when` as written, weight 0.4            C04  content words only (8b66b8c rules), weight 0.4
//   C1   content words only, weight 1             V04  verb endings cut, particles kept, weight 0.4
//   N    no `when` at all                         E    A + multilingual-e5-small, reciprocal-rank fusion
//                                                      (DESIGN §1-2: top 30 of each, k = 30; needs --e5)
// Existing tests: v1 34 (cases.mjs), 56 EN + 56 KO paired (ab-cases.mjs), 20 intents of eval-retrieval.mjs
// through find_skill's search ("nat166" = all of them); morphology 300+300 (morph-sample.json, reference).
// Contrast: evals/judges/contrast-cases.mjs, natural sentences (nl) and keyword lists (kw).
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { contrastRows, summarizeContrast } from "./eval-contrast.mjs";
import { withWhen } from "./when-text.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const argv = process.argv.slice(2);
const opt = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
const { buildNgramIndex, DEFAULT_PARAMS } = await import(pathToFileURL(join(root, "src/catalog/ngram.ts")).href);
const { search } = await import(pathToFileURL(join(root, "src/catalog/search.ts")).href);
const { CASES, isRelevant } = await import(pathToFileURL(join(root, "evals/judges/cases.mjs")).href);
const { abCases, isRelevantAB } = await import(pathToFileURL(join(root, "evals/judges/ab-cases.mjs")).href);
const { SEARCH_CASES } = await import(pathToFileURL(join(root, "scripts/eval-retrieval.mjs")).href);
const entries = JSON.parse(readFileSync(join(root, "catalog.json"), "utf8")).entries;
const sample = JSON.parse(readFileSync(join(root, "evals/judges/morph-sample.json"), "utf8"));
const DEPTH = 20;

const params = (when) => ({ ...DEFAULT_PARAMS, W: { ...DEFAULT_PARAMS.W, when } });
const ngramPlan = (mode, w) => {
  const ents = withWhen(entries, mode);
  const index = buildNgramIndex(ents, params(w));
  return async (q) => search(ents, q, DEPTH, { index });
};
const PLANS = {
  A: () => ngramPlan("raw", 0.4),
  C04: () => ngramPlan("content", 0.4),
  C1: () => ngramPlan("content", 1),
  V04: () => ngramPlan("verbs", 0.4),
  N: () => ngramPlan("none", 0.4),
};

let e5info = null;
if (opt("--e5")) {
  const { loadModel, readVectors, embedQuery, topN } = await import("./embed/e5.mjs");
  const { ex, loadMs } = await loadModel(opt("--deps") ?? process.env.OMK_E5_DEPS);
  const V = readVectors(opt("--e5"));
  const byId = new Map(entries.map((e) => [e.id, e]));
  const qcache = new Map();
  let qms = 0;
  const e5rank = async (q, n) => {
    let v = qcache.get(q);
    if (!v) {
      const t = performance.now();
      v = await embedQuery(ex, q);
      qms += performance.now() - t;
      qcache.set(q, v);
    }
    return topN(V, v, n).map(([s, i]) => ({ entry: byId.get(V.ids[i]), score: s }));
  };
  e5info = { loadMs, get queryMs() { return qms / Math.max(1, qcache.size); } };
  PLANS.E = () => {
    const A = PLANS.A();
    return async (q) => {
      const lists = [(await A(q)).slice(0, 30), await e5rank(q, 30)];
      const f = new Map();
      for (const L of lists) L.forEach((r, i) => f.set(r.entry.id, { entry: r.entry, score: (f.get(r.entry.id)?.score ?? 0) + 1 / (30 + i + 1) }));
      return [...f.values()].sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id)).slice(0, DEPTH);
    };
  };
  PLANS.E5only = () => async (q) => e5rank(q, DEPTH);
}

const SEEN = ["을 해줘", "를 하고 싶어", "으로 부탁해", "좀 도와줘", "에서 쓸 수 있는 거"];
const UNSEEN = ["이랑 같이 처리해주실 수 있을까요", "관련해서 알아보려고 하는데", "때문에 고민이에요", "만 따로 뽑아주세요"];
const sig = (e) => `${e.id} ${e.name} ${(e.tags ?? []).join(" ")} ${e.description ?? ""}`;
const rr = (k) => (k > 0 ? 1 / k : 0);

async function runPlan(rank) {
  const firstRank = async (q, ok) => (await rank(q)).findIndex((r) => ok(r.entry)) + 1;
  const per = { v1: [], abEn: [], abKo: [], q20: [], morphC: [], morphU: [] };
  for (const c of CASES) per.v1.push(await firstRank(c.q, (e) => isRelevant(c, e)));
  for (const c of abCases()) per[c.lang === "en" ? "abEn" : "abKo"].push(await firstRank(c.q, (e) => isRelevantAB(c, e)));
  for (const c of SEARCH_CASES) per.q20.push(await firstRank(c.query, (e) => c.match.test(sig(e))));
  for (let i = 0; i < sample.length; i++) {
    const s = sample[i];
    per.morphC.push(await firstRank(s.term + SEEN[i % SEEN.length], (e) => e.name === s.name));
    per.morphU.push(await firstRank(s.term + UNSEEN[i % UNSEEN.length], (e) => e.name === s.name));
  }
  per.nat166 = [...per.v1, ...per.abEn, ...per.abKo, ...per.q20];
  per.contrast = await contrastRows(rank);
  return per;
}

const mrr = (xs) => +(xs.reduce((s, k) => s + rr(k), 0) / xs.length).toFixed(3);
const at = (xs, k) => xs.filter((x) => x > 0 && x <= k).length;

/** Two-sided exact sign test: ties dropped. */
export function signTest(wins, losses) {
  const n = wins + losses;
  if (n === 0) return 1;
  const k = Math.min(wins, losses);
  const logC = (i) => {
    let s = 0;
    for (let j = 1; j <= i; j++) s += Math.log((n - i + j) / j);
    return s;
  };
  let p = 0;
  for (let i = 0; i <= k; i++) p += Math.exp(logC(i) - n * Math.LN2);
  return Math.min(1, 2 * p);
}
/** Per-question pairing: `better(x, y)` > 0 when x is better than y. */
function paired(xs, ys, better) {
  let w = 0;
  let l = 0;
  xs.forEach((x, i) => {
    const d = better(x, ys[i]);
    if (d > 0) w++;
    else if (d < 0) l++;
  });
  return { w, l, p: +signTest(w, l).toPrecision(2) };
}
const rankBetter = (x, y) => rr(x) - rr(y); // higher reciprocal rank is better
const fpBetter = (x, y) => rr(y) - rr(x); // the target showing up LOWER (or not at all) is better

const results = {};
const names = argv.filter((a, i) => !a.startsWith("--") && !["--e5", "--deps"].includes(argv[i - 1]));
for (const name of names.length ? names : Object.keys(PLANS)) {
  const t = performance.now();
  results[name] = await runPlan(PLANS[name]());
  console.error(`${name}: ${((performance.now() - t) / 1000).toFixed(1)} s`);
}

const table = {};
const signs = {};
const A = results.A;
for (const [name, per] of Object.entries(results)) {
  const cn = summarizeContrast(per.contrast, "nl");
  const ck = summarizeContrast(per.contrast, "kw");
  table[name] = {
    v1_mrr: mrr(per.v1), v1_at3: at(per.v1, 3),
    abKo_mrr: mrr(per.abKo), abKo_at3: at(per.abKo, 3),
    abEn_mrr: mrr(per.abEn), abEn_at3: at(per.abEn, 3),
    q20_mrr: mrr(per.q20), q20_at3: at(per.q20, 3),
    nat_mrr: mrr(per.nat166), nat_at3: at(per.nat166, 3),
    morphC10: at(per.morphC, 10), morphU10: at(per.morphU, 10),
    ca_mrr: cn.a_mrr, ca_at3: cn.a_at3, fp3: cn.fp_at3, fp15: cn.fp_at15, ratio: cn.ratio_med, other_mrr: cn.other_mrr,
    kw_ca_mrr: ck.a_mrr, kw_ca_at3: ck.a_at3, kw_fp3: ck.fp_at3, kw_fp15: ck.fp_at15, kw_ratio: ck.ratio_med,
  };
  if (A && name !== "A") {
    const col = (form, key) => per.contrast.map((r) => r[form][key]);
    const colA = (form, key) => A.contrast.map((r) => r[form][key]);
    signs[name] = {
      nat166: paired(per.nat166, A.nat166, rankBetter),
      v1: paired(per.v1, A.v1, rankBetter),
      abKo: paired(per.abKo, A.abKo, rankBetter),
      contrast_a: paired(col("nl", "a"), colA("nl", "a"), rankBetter),
      contrast_fp: paired(col("nl", "fp"), colA("nl", "fp"), fpBetter),
      kw_a: paired(col("kw", "a"), colA("kw", "a"), rankBetter),
      kw_fp: paired(col("kw", "fp"), colA("kw", "fp"), fpBetter),
    };
  }
}
// Keyword form vs natural sentence, within each plan (effect of the new find_skill guidance).
const kwVsNl = {};
for (const [name, per] of Object.entries(results)) {
  const c = per.contrast;
  kwVsNl[name] = {
    a: paired(c.map((r) => r.kw.a), c.map((r) => r.nl.a), rankBetter),
    fp: paired(c.map((r) => r.kw.fp), c.map((r) => r.nl.fp), fpBetter),
  };
}
const out = { table, signs, kwVsNl, ...(e5info ? { e5: { loadMs: Math.round(e5info.loadMs), queryMs: +e5info.queryMs.toFixed(1) } } : {}) };
if (argv.includes("--json")) console.log(JSON.stringify(out, null, 1));
else {
  console.table(table);
  for (const [k, v] of Object.entries(signs)) console.log(k, JSON.stringify(v));
  console.log("kw vs nl", JSON.stringify(kwVsNl));
  if (e5info) console.log("e5", JSON.stringify(out.e5));
}
