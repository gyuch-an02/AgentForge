#!/usr/bin/env node
// End-to-end find_skill benchmark: runs the REAL tool handler (src/tools/find-skill)
// over the 34-query judge set and the 300-item morphology stress set, so the same
// script measures any version of the code. Used for the v1 before/after table in
// evals/judges/DESIGN.md §8.
//
//   node --import tsx scripts/eval-v1.mjs [--json] [--no-morph]
//   EVAL_CATALOG=/path/catalog.json   catalog to serve (default: ./catalog.json)
//   OMK_TOKENIZER=/dir/with/node_modules/gpt-tokenizer   optional token proxy
//   node --import tsx scripts/eval-v1.mjs --make-morph-fixture   (rewrites the frozen sample)
//
// Metrics: hit@K (>=1 relevant candidate in the top K), empty results, ms per
// query (steady state, handler only), tokens of the JSON the MCP server returns,
// and the morphology recall on suffixed Korean queries. Relevance is the regex
// facet predicate from evals/judges/cases.mjs (NOT search_terms, to avoid circularity).
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL, fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const args = process.argv.slice(2);
const catalogFile = resolve(process.env.EVAL_CATALOG ?? join(root, "catalog.json"));

// Serve exactly `catalogFile`: a fresh cache copy, remote off, empty HOME (no blocklist).
const sandbox = mkdtempSync(join(tmpdir(), "omk-eval-"));
mkdirSync(join(sandbox, "cache", "claude-omakase"), { recursive: true });
mkdirSync(join(sandbox, "home"), { recursive: true });
copyFileSync(catalogFile, join(sandbox, "cache", "claude-omakase", "catalog.json"));
process.env.XDG_CACHE_HOME = join(sandbox, "cache");
process.env.HOME = join(sandbox, "home");
process.env.CLAUDE_OMAKASE_CATALOG_URL = "off";

const { handle, findSkillInput } = await import(pathToFileURL(join(root, "src/tools/find-skill.ts")).href);
const { CASES, isRelevant } = await import(pathToFileURL(join(root, "evals/judges/cases.mjs")).href);

const entries = JSON.parse(readFileSync(catalogFile, "utf8")).entries;
const byId = new Map(entries.map((e) => [e.id, e]));
const KS = [3, 5, 10, 15, 20];

let countTokens = (s) => Math.ceil(s.length / 4);
let tokenizerName = "chars/4 (no tokenizer found)";
try {
  const dir = process.env.OMK_TOKENIZER ?? "/tmp/tok1358/node_modules/gpt-tokenizer";
  if (existsSync(dir)) {
    const m = await import(pathToFileURL(join(dir, "esm/main.js")).href).catch(() => import(dir));
    const enc = m.encode ?? m.default?.encode;
    if (enc) {
      countTokens = (s) => enc(s).length;
      tokenizerName = "gpt-tokenizer (o200k proxy, not the Claude tokenizer)";
    }
  }
} catch {
  /* fall back to chars/4 */
}

/** ids of a find_skill result, in order — works for both the old object list and the compact lines. */
function idsOf(result) {
  return (result.matches ?? []).map((m) => (typeof m === "string" ? m.split("|")[0].trim() : m.id));
}

async function run(q, limit) {
  const t = performance.now();
  const res = await handle({ task_description: q, limit });
  const ms = performance.now() - t;
  return { res, ms, ids: idsOf(res) };
}

// ---- warm up: the first call loads the catalog (+ builds the search index) ----
const t0 = performance.now();
await handle({ task_description: "warm up the catalog and search index", limit: 1 });
const firstCallMs = performance.now() - t0;
// Second warm-up call for steady state.
await run("pdf to excel", 5);

const out = { catalog: catalogFile, entries: entries.length, tokenizer: tokenizerName, firstCallMs };

// ---- 34-query recall, latency, tokens ----
{
  const rows = [];
  let defTok = 0;
  let defMs = 0;
  for (const c of CASES) {
    const r20 = await run(c.q, 20);
    const firstRel = r20.ids.findIndex((id) => byId.has(id) && isRelevant(c, byId.get(id))) + 1;
    // Default-limit call = what a real tool call without `limit` returns.
    // Parsed like the MCP server does, so the schema default limit applies.
    const rd = await handle(findSkillInput.parse({ task_description: c.q }));
    const tD = performance.now();
    await handle(findSkillInput.parse({ task_description: c.q }));
    defMs += performance.now() - tD;
    defTok += countTokens(JSON.stringify(rd, null, 2));
    rows.push({
      lang: c.lang,
      q: c.q,
      n: r20.ids.length,
      firstRel,
      ms: r20.ms,
      tok20: countTokens(JSON.stringify(r20.res, null, 2)),
      defN: idsOf(rd).length,
    });
  }
  const agg = (sub) => {
    const o = { n: sub.length };
    for (const k of KS) o["@" + k] = sub.filter((r) => r.firstRel > 0 && r.firstRel <= k).length;
    o.mrr = sub.reduce((s, r) => s + (r.firstRel ? 1 / r.firstRel : 0), 0) / sub.length;
    o.empty = sub.filter((r) => r.n === 0).length;
    o.ms = sub.reduce((s, r) => s + r.ms, 0) / sub.length;
    o.tok20 = sub.reduce((s, r) => s + r.tok20, 0) / sub.length;
    return o;
  };
  out.recall = { all: agg(rows), ko: agg(rows.filter((r) => r.lang === "ko")), en: agg(rows.filter((r) => r.lang === "en")) };
  out.defaultCall = { tokensPerQuery: defTok / CASES.length, msPerQuery: defMs / CASES.length, meanCandidates: rows.reduce((s, r) => s + r.defN, 0) / rows.length };
  out.misses = rows.filter((r) => !r.firstRel).map((r) => `[${r.lang}] ${r.q} (n=${r.n})`);
}

// ---- morphology stress (frozen sample, so before/after use the same questions) ----
const fixturePath = join(root, "evals/judges/morph-sample.json");
const SEEN = ["을 해줘", "를 하고 싶어", "으로 부탁해", "좀 도와줘", "에서 쓸 수 있는 거"];
const UNSEEN = ["이랑 같이 처리해주실 수 있을까요", "관련해서 알아보려고 하는데", "때문에 고민이에요", "만 따로 뽑아주세요"];
if (args.includes("--make-morph-fixture")) {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const pool = entries.filter((e) => (e.search_terms ?? []).some((t) => /^[가-힣 ]{3,10}$/.test(t)));
  const sample = [];
  const seen = new Set();
  while (sample.length < 300) {
    const e = pool[Math.floor(rnd() * pool.length)];
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    const terms = e.search_terms.filter((t) => /^[가-힣 ]{3,10}$/.test(t));
    sample.push({ id: e.id, name: e.name, term: terms[Math.floor(rnd() * terms.length)] });
  }
  writeFileSync(fixturePath, JSON.stringify(sample, null, 1) + "\n");
  console.log(`wrote ${sample.length} items to ${fixturePath}`);
  process.exit(0);
}
if (!args.includes("--no-morph") && existsSync(fixturePath)) {
  const sample = JSON.parse(readFileSync(fixturePath, "utf8"));
  out.morph = {};
  for (const [label, ends] of [["common", SEEN], ["uncommon", UNSEEN]]) {
    const ranks = [];
    let empty = 0;
    for (let i = 0; i < sample.length; i++) {
      const { name, term } = sample[i];
      const { ids } = await run(term + ends[i % ends.length], 20);
      if (ids.length === 0) empty++;
      ranks.push(ids.findIndex((id) => byId.get(id)?.name === name) + 1);
    }
    const at = (k) => ranks.filter((r) => r > 0 && r <= k).length;
    out.morph[label] = { n: sample.length, "@5": at(5), "@10": at(10), "@20": at(20), empty };
  }
}

if (args.includes("--json")) console.log(JSON.stringify(out, null, 2));
else {
  console.log(`catalog ${catalogFile} (${out.entries} entries), tokens: ${out.tokenizer}`);
  console.log(`first call (catalog load + index): ${firstCallMs.toFixed(0)} ms`);
  for (const g of ["all", "ko", "en"]) {
    const a = out.recall[g];
    console.log(
      `[${g}] n=${a.n} ` + KS.map((k) => `@${k}=${a["@" + k]}`).join(" ") +
        ` empty=${a.empty} mrr=${a.mrr.toFixed(2)} ms/q=${a.ms.toFixed(1)} tok@20=${a.tok20.toFixed(0)}`
    );
  }
  console.log(`default call: ${out.defaultCall.tokensPerQuery.toFixed(0)} tokens/query, ${out.defaultCall.msPerQuery.toFixed(1)} ms, ${out.defaultCall.meanCandidates.toFixed(1)} candidates`);
  if (out.morph) for (const [k, v] of Object.entries(out.morph)) console.log(`morph ${k}: @5=${v["@5"]} @10=${v["@10"]} @20=${v["@20"]} empty=${v.empty} /${v.n}`);
  console.log("misses@20:\n  " + out.misses.join("\n  "));
}
