#!/usr/bin/env node
// Runs every retrieval benchmark (v1 34 queries, 300+300 morphology, 56 paired EN/KO, the 20 EN/KO intents of
// eval-retrieval.mjs through find_skill's search) in-process for
// several ngram parameter sets, so a weight change is judged on all of them at once.
//   node --import tsx scripts/eval-when-weights.mjs [--catalog f.json] [--json] [--dump name] cfgName ...
// Configs: OMK_CONFIGS='{"name":{"W":{"when":0.4}}}' (JSON of NgramParams overrides); "default" = shipped defaults,
// "was2" = when weight 2 (the value before job 1403). `--dump name` prints per-query first-relevant ranks.
// `--catalog f.json` serves another catalog (e.g. `git show c633b53:catalog.json`, which has no `when`).
// The sweep of other knobs (separate `when` field, idf cap, glue-bigram df filter) ran on commit a86b4a4; indexing only
// the content words of `when` (NgramParams.whenText, kairos-job-1405, DESIGN §10) ran on commit 8b66b8c.
// HELD_SEED=n changes the seed of the held-out morphology sets.
import { readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const argv = process.argv.slice(2);
const opt = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
const catalogFile = resolve(opt("--catalog") ?? join(root, "catalog.json"));
const { buildNgramIndex, DEFAULT_PARAMS } = await import(pathToFileURL(join(root, "src/catalog/ngram.ts")).href);
const { search } = await import(pathToFileURL(join(root, "src/catalog/search.ts")).href);
const { CASES, isRelevant } = await import(pathToFileURL(join(root, "evals/judges/cases.mjs")).href);
const { abCases, isRelevantAB } = await import(pathToFileURL(join(root, "evals/judges/ab-cases.mjs")).href);
const { SEARCH_CASES } = await import(pathToFileURL(join(root, "scripts/eval-retrieval.mjs")).href);
const entries = JSON.parse(readFileSync(catalogFile, "utf8")).entries;
const byId = new Map(entries.map((e) => [e.id, e]));
const sample = JSON.parse(readFileSync(join(root, "evals/judges/morph-sample.json"), "utf8"));

const mk = (over = {}) => ({ ...DEFAULT_PARAMS, ...over, W: { ...DEFAULT_PARAMS.W, ...(over.W ?? {}) } });
export const CONFIGS = JSON.parse(process.env.OMK_CONFIGS ?? "null") ?? {
  default: mk(),
  was2: mk({ W: { when: 2 } }),
};

const SEEN = ["을 해줘", "를 하고 싶어", "으로 부탁해", "좀 도와줘", "에서 쓸 수 있는 거"];
const UNSEEN = ["이랑 같이 처리해주실 수 있을까요", "관련해서 알아보려고 하는데", "때문에 고민이에요", "만 따로 뽑아주세요"];

// Held-out morphology sets (different seed, different endings, plus English): never used to pick a setting.
function heldout() {
  let seed = Number(process.env.HELD_SEED ?? 777);
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const mkSet = (re, ends, n) => {
    const pool = entries.filter((e) => (e.search_terms ?? []).some((t) => re.test(t)));
    const out = [];
    const seen = new Set();
    while (out.length < n) {
      const e = pool[Math.floor(rnd() * pool.length)];
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      const terms = e.search_terms.filter((t) => re.test(t));
      const term = terms[Math.floor(rnd() * terms.length)];
      out.push({ name: e.name, q: term + ends[out.length % ends.length] });
    }
    return out;
  };
  return {
    koH: mkSet(/^[가-힣 ]{3,10}$/, ["이라도 괜찮을까요", "를 부탁드립니다", "도 해볼 수 있나요", "가 필요한데요", "에 대해서 궁금해요", "를 찾고 있어요"], 300),
    enH: mkSet(/^[a-z][a-z ]{5,24}$/, [" for me", " please help me", " that I can use", " in my project", " tool"], 300),
  };
}
const HELD = heldout();

function run(cfgName) {
  const raw = CONFIGS[cfgName];
  const params = mk(raw);
  const index = buildNgramIndex(entries, params);
  const ids = (q) => search(entries, q, 20, { index }).map((r) => r.entry.id);
  const per = { v1: [], morphC: [], morphU: [], abEn: [], abKo: [], q20: [] };
  // The 20-intent EN/KO set of eval-retrieval.mjs, run through find_skill's search instead of the hook's rank().
  const sig = (e) => `${e.id} ${e.name} ${(e.tags ?? []).join(" ")} ${e.description ?? ""}`;
  for (const c of SEARCH_CASES) {
    const r = ids(c.query);
    per.q20.push({ q: c.query, lang: c.lang, rank: r.findIndex((id) => c.match.test(sig(byId.get(id)))) + 1, top: r.slice(0, 3) });
  }
  for (const c of CASES) {
    const r = ids(c.q);
    per.v1.push({ q: c.q, lang: c.lang, rank: r.findIndex((id) => isRelevant(c, byId.get(id))) + 1, top: r.slice(0, 3) });
  }
  sample.forEach((s, i) => {
    for (const [key, ends] of [["morphC", SEEN], ["morphU", UNSEEN]]) {
      const q = s.term + ends[i % ends.length];
      const r = ids(q);
      per[key].push({ q, name: s.name, rank: r.findIndex((id) => byId.get(id)?.name === s.name) + 1, top: r.slice(0, 3) });
    }
  });
  for (const c of abCases()) {
    const r = ids(c.q);
    per[c.lang === "en" ? "abEn" : "abKo"].push({ q: c.q, rank: r.findIndex((id) => isRelevantAB(c, byId.get(id))) + 1, top: r.slice(0, 3) });
  }
  for (const [k, set] of Object.entries(HELD)) {
    per[k] = set.map((s) => ({ q: s.q, name: s.name, rank: ids(s.q).findIndex((id) => byId.get(id)?.name === s.name) + 1 }));
  }
  return per;
}
const at = (rows, k) => rows.filter((r) => r.rank > 0 && r.rank <= k).length;
const mrr = (rows) => rows.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0) / rows.length;
export function summarize(per) {
  return {
    v1_mrr: +mrr(per.v1).toFixed(3), v1_at3: at(per.v1, 3), v1_at10: at(per.v1, 10), v1_ko_mrr: +mrr(per.v1.filter((r) => r.lang === "ko")).toFixed(3),
    morphC_at10: at(per.morphC, 10), morphU_at10: at(per.morphU, 10), morphC_at5: at(per.morphC, 5), morphU_at5: at(per.morphU, 5),
    abEn_at3: at(per.abEn, 3), abEn_mrr: +mrr(per.abEn).toFixed(3), abKo_at3: at(per.abKo, 3), abKo_at10: at(per.abKo, 10), abKo_mrr: +mrr(per.abKo).toFixed(3),
    q20_at1: at(per.q20, 1), q20_at3: at(per.q20, 3), q20_mrr: +mrr(per.q20).toFixed(3),
    koH_at10: at(per.koH, 10), koH_at5: at(per.koH, 5), enH_at10: at(per.enH, 10), enH_at5: at(per.enH, 5),
  };
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const names = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--catalog" && argv[i - 1] !== "--dump");
  const results = {};
  for (const n of names.length ? names : Object.keys(CONFIGS)) {
    const per = run(n);
    results[n] = summarize(per);
    if (opt("--dump") === n) console.log(JSON.stringify(per));
  }
  if (!opt("--dump")) {
    if (argv.includes("--json")) console.log(JSON.stringify(results, null, 1));
    else console.table(results);
  }
}
