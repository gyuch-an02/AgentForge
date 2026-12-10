// Regression gate for the false-positive contrast set (DESIGN §11). Runs find_skill's search over the
// committed catalog.json (the release-time snapshot) — a ranking change that makes an unrelated request
// surface the skill it shares a word with, or loses the right answer, fails here.
// Floors are the plan-A numbers of kairos-job-1408 minus a small margin (about two pairs), so a
// catalog snapshot update does not trip them but a real regression does:
//   natural   a_mrr 0.846, a_at3 41/46, fp_at3 0.304, fp_at15 0.783
//   keywords  a_mrr 0.894, a_at3 45/46, fp_at3 0.217, fp_at15 0.543
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { search } from "../../src/catalog/search.ts";
import { CONTRAST, isTarget } from "./contrast-cases.mjs";
import { contrastRows, summarizeContrast } from "./eval-contrast.mjs";

const entries = JSON.parse(readFileSync(new URL("../../catalog.json", import.meta.url), "utf8")).entries;

test("contrast set: 30–50 pairs, each target exists in the catalog", () => {
  assert.ok(CONTRAST.length >= 30 && CONTRAST.length <= 50, `pairs: ${CONTRAST.length}`);
  for (const c of CONTRAST) {
    for (const k of ["a", "aKw", "b", "bKw"]) assert.ok(c[k]?.trim(), `${c.word}: missing ${k}`);
    assert.ok(entries.some((e) => isTarget(c.target, e)), `${c.word}: no catalog entry matches the target`);
    if (c.bTarget) assert.ok(entries.some((e) => isTarget(c.bTarget, e)), `${c.word}: no catalog entry matches bTarget`);
    // The pair must really share the word it is about.
    const w = c.word.toLowerCase();
    assert.ok(c.a.toLowerCase().includes(w) && c.b.toLowerCase().includes(w), `${c.word}: a and b must both contain it`);
  }
});

test("contrast set: right answers found, unrelated requests mostly quiet (plan A floors)", async () => {
  const rows = await contrastRows((q) => search(entries, q, 20));
  const nl = summarizeContrast(rows, "nl");
  const kw = summarizeContrast(rows, "kw");
  const show = JSON.stringify({ nl, kw });
  assert.ok(nl.a_mrr >= 0.8, show);
  assert.ok(nl.a_at3 >= 39, show);
  assert.ok(nl.fp_at3 <= 0.35, show);
  assert.ok(nl.fp_at15 <= 0.85, show);
  assert.ok(kw.a_mrr >= 0.85, show);
  assert.ok(kw.fp_at3 <= 0.26, show);
  assert.ok(kw.fp_at15 <= 0.62, show);
  // What the find_skill description asks for: keyword lists in Korean + English do no worse than sentences.
  assert.ok(kw.a_at3 >= nl.a_at3 && kw.fp_at3 <= nl.fp_at3, show);
});
