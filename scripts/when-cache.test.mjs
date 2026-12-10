import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyWhenCache,
  buildWhenPrompt,
  cleanLine,
  entriesNeedingWhen,
  estimateWhenCost,
  parseWhen,
  whenHash,
} from "./when-cache.mjs";

const e = (id, description, extra = {}) => ({ id, name: id, description, tags: ["t"], ...extra });

test("whenHash: same text, same hash; any change to name/description/tags changes it", () => {
  const a = e("a", "does x");
  assert.equal(whenHash(a), whenHash({ ...a, id: "other-id", installs: 5 }), "id and popularity are not part of the text");
  assert.notEqual(whenHash(a), whenHash(e("a", "does y")));
  assert.notEqual(whenHash(a), whenHash({ ...a, tags: ["u"] }));
  assert.equal(whenHash(a), whenHash(e("a", "does   x")), "whitespace-insensitive");
});

test("parseWhen: needs both languages, one line each; tolerates fences and prose", () => {
  assert.deepEqual(parseWhen('```json\n{"en":"when I need to merge PDFs","ko":"PDF를 합치고 싶을 때"}\n```'), {
    en: "when I need to merge PDFs",
    ko: "PDF를 합치고 싶을 때",
  });
  assert.equal(parseWhen('{"en":"only english line here"}'), null);
  assert.equal(parseWhen("no json"), null);
  assert.equal(parseWhen('{"en":"x","ko":"y"}'), null, "too short to be a real sentence");
  assert.equal(cleanLine("a".repeat(500)), "");
});

test("applyWhenCache: hit adds the line, miss leaves the entry, a stale line is removed", () => {
  const hit = e("hit", "text one");
  const miss = e("miss", "text two");
  const stale = e("stale", "text now", { when: { en: "old line about old text", ko: "옛 문장 옛 설명" } });
  const cache = { [whenHash(hit)]: { en: "when I need one", ko: "하나가 필요할 때" } };
  const out = applyWhenCache([hit, miss, stale], cache);
  assert.deepEqual(out[0].when, { en: "when I need one", ko: "하나가 필요할 때" });
  assert.equal(out[1].when, undefined);
  assert.equal("when" in out[2], false, "stale line dropped, not trusted");
  assert.equal(hit.when, undefined, "input not mutated");
});

test("entriesNeedingWhen: skips cached, dedupes mirrors by hash, orders by installs, honours ids/limit", () => {
  const a = e("a", "alpha", { name: "a", installs: 5 });
  const b = e("b", "beta", { installs: 50 });
  const aMirror = e("a-mirror", "alpha", { name: "a", installs: 1 });
  const c = e("c", "gamma");
  const cache = { [whenHash(c)]: { en: "x x x x x x", ko: "y y y y y y" } };
  const todo = entriesNeedingWhen([a, b, aMirror, c], cache);
  assert.deepEqual(todo.map((x) => x.id), ["b", "a"]);
  assert.deepEqual(entriesNeedingWhen([a, b, aMirror, c], cache, { limit: 1 }).map((x) => x.id), ["b"]);
  assert.deepEqual(entriesNeedingWhen([a, b, aMirror, c], cache, { ids: ["a"] }).map((x) => x.id), ["a"]);
});

test("estimateWhenCost: pure arithmetic, no call; batch is half", () => {
  const est = estimateWhenCost([e("a", "x".repeat(400)), e("b", "y".repeat(400))]);
  assert.equal(est.entries, 2);
  assert.ok(est.inputTokens > 2 * 250);
  assert.ok(est.usd > 0 && est.usdBatch === est.usd / 2);
});

test("buildWhenPrompt asks for both languages as JSON", () => {
  const p = buildWhenPrompt(e("pdf", "Merge PDFs"));
  assert.match(p, /"en"/);
  assert.match(p, /"ko"/);
  assert.match(p, /Skill name: pdf/);
});
