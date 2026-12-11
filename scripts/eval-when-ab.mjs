#!/usr/bin/env node
// Paired EN/KO recall of find_skill on a given catalog (evals/judges/ab-cases.mjs).
//   EVAL_CATALOG=/path/catalog.json node --import tsx scripts/eval-when-ab.mjs [--json]
// Reports hit@3/@5/@10/@20 + MRR per language, and how many intents have >= 1 judged-relevant entry.
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const catalogFile = resolve(process.env.EVAL_CATALOG ?? join(root, "catalog.json"));
const sandbox = mkdtempSync(join(tmpdir(), "omk-ab-"));
mkdirSync(join(sandbox, "cache", "claude-omakase"), { recursive: true });
mkdirSync(join(sandbox, "home"), { recursive: true });
copyFileSync(catalogFile, join(sandbox, "cache", "claude-omakase", "catalog.json"));
process.env.XDG_CACHE_HOME = join(sandbox, "cache");
process.env.HOME = join(sandbox, "home");
process.env.CLAUDE_OMAKASE_CATALOG_URL = "off";

const { handle } = await import(pathToFileURL(join(root, "src/tools/find-skill.ts")).href);
const { abCases, isRelevantAB } = await import(pathToFileURL(join(root, "evals/judges/ab-cases.mjs")).href);
const entries = JSON.parse(readFileSync(catalogFile, "utf8")).entries;
const byId = new Map(entries.map((e) => [e.id, e]));

const rows = [];
for (const c of abCases()) {
  const res = await handle({ task_description: c.q, limit: 20 });
  const ids = (res.matches ?? []).map((m) => (typeof m === "string" ? m.split("|")[0].trim() : m.id));
  const rel = entries.filter((e) => isRelevantAB(c, e)).length;
  const first = ids.findIndex((id) => byId.has(id) && isRelevantAB(c, byId.get(id))) + 1;
  rows.push({ lang: c.lang, q: c.q, first, rel, n: ids.length });
}
const KS = [3, 5, 10, 20];
const agg = (sub) => {
  const o = { n: sub.length, withRelevantInCatalog: sub.filter((r) => r.rel > 0).length };
  for (const k of KS) o["@" + k] = sub.filter((r) => r.first > 0 && r.first <= k).length;
  o.mrr = +(sub.reduce((s, r) => s + (r.first ? 1 / r.first : 0), 0) / sub.length).toFixed(3);
  o.empty = sub.filter((r) => r.n === 0).length;
  return o;
};
const out = { catalog: catalogFile, en: agg(rows.filter((r) => r.lang === "en")), ko: agg(rows.filter((r) => r.lang === "ko")) };
out.misses = rows.filter((r) => !r.first).map((r) => `[${r.lang}] ${r.q}`);
if (process.argv.includes("--json")) console.log(JSON.stringify({ ...out, rows }, null, 1));
else {
  for (const g of ["en", "ko"]) {
    const a = out[g];
    console.log(`[${g}] n=${a.n} (judgeable ${a.withRelevantInCatalog}) ` + KS.map((k) => `@${k}=${a["@" + k]}`).join(" ") + ` mrr=${a.mrr} empty=${a.empty}`);
  }
  console.log("misses@20:\n  " + out.misses.join("\n  "));
}
