#!/usr/bin/env node
// False-positive contrast eval for find_skill's search (DESIGN §11). See contrast-cases.mjs.
//   node --import tsx evals/judges/eval-contrast.mjs [--catalog f.json] [--detail] [--json]
// Metrics (per form: natural sentence vs keyword list):
//   a_mrr, a_at3          rank of the first `target` entry for the right request (MRR, hits in top 3)
//   fp_at3, fp_at15       share of unrelated requests (b) with a `target` entry in their top 3 / top 15
//   ratio_med, ratio_mean b's top-1 score ÷ a's top-1 score, over the pairs whose b has no answer of its own
//                         (how strongly the unrelated request still "finds" something; lower = the engine is
//                         less sure about the wrong match)
//   other_mrr             for b requests that have their own answer (bTarget): MRR of that answer
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CONTRAST, isTarget } from "./contrast-cases.mjs";

const DEPTH = 20;

/**
 * rank(q) → [{ entry, score }] best first (at least DEPTH long when available).
 * Returns per-pair rows: ranks are 1-based, 0 = not in the top DEPTH.
 */
export async function contrastRows(rank, cases = CONTRAST) {
  const first = (list, facets) => list.findIndex((r) => isTarget(facets, r.entry)) + 1;
  const rows = [];
  for (const c of cases) {
    const row = { lang: c.lang, word: c.word };
    for (const [form, aq, bq] of [["nl", c.a, c.b], ["kw", c.aKw, c.bKw]]) {
      const ra = await rank(aq);
      const rb = await rank(bq);
      row[form] = {
        a: first(ra, c.target),
        fp: first(rb, c.target),
        other: c.bTarget ? first(rb, c.bTarget) : null,
        aTop: ra[0]?.score ?? 0,
        bTop: rb[0]?.score ?? 0,
        aIds: ra.slice(0, 3).map((r) => r.entry.id),
        bIds: rb.slice(0, 3).map((r) => r.entry.id),
      };
    }
    rows.push(row);
  }
  return rows;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};
const r3 = (x) => Math.round(x * 1000) / 1000;

export function summarizeContrast(rows, form = "nl") {
  const R = rows.map((r) => r[form]);
  const n = R.length;
  const within = (k) => (x) => x > 0 && x <= k;
  // Only pairs whose b has no answer of its own: there any top-1 is a wrong match.
  const ratios = R.filter((r) => r.other === null).map((r) => (r.aTop > 0 ? r.bTop / r.aTop : 0));
  const others = R.filter((r) => r.other !== null);
  return {
    n,
    a_mrr: r3(R.reduce((s, r) => s + (r.a ? 1 / r.a : 0), 0) / n),
    a_at3: R.filter((r) => within(3)(r.a)).length,
    fp_at3: r3(R.filter((r) => within(3)(r.fp)).length / n),
    fp_at15: r3(R.filter((r) => within(15)(r.fp)).length / n),
    ratio_med: r3(median(ratios)),
    ratio_mean: r3(ratios.reduce((s, x) => s + x, 0) / ratios.length),
    other_mrr: others.length ? r3(others.reduce((s, r) => s + (r.other ? 1 / r.other : 0), 0) / others.length) : null,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const argv = process.argv.slice(2);
  const catalog = argv.includes("--catalog") ? argv[argv.indexOf("--catalog") + 1] : join(root, "catalog.json");
  const { search } = await import(pathToFileURL(join(root, "src/catalog/search.ts")).href);
  const entries = JSON.parse(readFileSync(catalog, "utf8")).entries;
  const rows = await contrastRows((q) => search(entries, q, DEPTH));
  const out = { nl: summarizeContrast(rows, "nl"), kw: summarizeContrast(rows, "kw") };
  if (argv.includes("--json")) console.log(JSON.stringify(argv.includes("--detail") ? { out, rows } : out, null, 1));
  else {
    if (argv.includes("--detail"))
      for (const r of rows)
        console.log(
          `${r.word.padEnd(6)} a=${r.nl.a} fp=${r.nl.fp}${r.nl.other !== null ? ` other=${r.nl.other}` : ""} ratio=${(r.nl.bTop / (r.nl.aTop || 1)).toFixed(2)}` +
            ` | kw a=${r.kw.a} fp=${r.kw.fp}${r.kw.other !== null ? ` other=${r.kw.other}` : ""} | b top: ${r.nl.bIds.join(", ")}`
        );
    console.table(out);
  }
}
