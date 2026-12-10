import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTRAST } from "../evals/judges/contrast-cases.mjs";
import { evalCases, exportCases, linkInstalls, queryForm, queryLang, readLog, summarize, EXPORT_FORMAT } from "./query-log.mjs";

const find = (ts, session, query, ids) => ({
  v: 1,
  ts,
  session,
  type: "find_skill",
  query,
  limit: 15,
  result_count: ids.length,
  top: ids.map((id, i) => ({ rank: i + 1, id, score: 10 - i })),
});
const install = (ts, session, id, ok = true, via = "install_skill") => ({ v: 1, ts, session, type: "install_skill", id, via, ok });

const EVENTS = [
  find("2026-12-10T01:00:00Z", "s1", "논문 그림 figure publication", ["fig-a", "fig-b", "other"]),
  find("2026-12-10T01:01:00Z", "s1", "논문에 들어갈 그림을 그리고 싶어요", ["other", "fig-b"]),
  install("2026-12-10T01:02:00Z", "s1", "fig-b"),
  find("2026-12-10T02:00:00Z", "s2", "slack notification", []),
  install("2026-12-10T02:01:00Z", "s2", "fig-a"), // nothing in s2 listed it
  install("2026-12-10T02:02:00Z", "s2", "x", false),
  find("2026-12-10T03:00:00Z", "s3", "Slack  Notification", ["slack-x"]),
];

test("queryForm: tells the contrast set's sentences from its keyword lists", () => {
  let right = 0;
  for (const c of CONTRAST) {
    right += [c.a, c.b].filter((q) => queryForm(q) === "sentence").length;
    right += [c.aKw, c.bKw].filter((q) => queryForm(q) === "keyword").length;
  }
  assert.ok(right / (CONTRAST.length * 4) >= 0.95, `${right} / ${CONTRAST.length * 4}`);
  assert.equal(queryForm("what skill converts pdf to excel?"), "sentence");
  assert.equal(queryForm("pdf excel 변환 convert"), "keyword");
});

test("queryLang: ko / en / mixed / other", () => {
  assert.equal(queryLang("논문 그림"), "ko");
  assert.equal(queryLang("paper figure"), "en");
  assert.equal(queryLang("논문 그림 figure"), "mixed");
  assert.equal(queryLang("123 !!"), "other");
});

test("linkInstalls: an install counts for the latest earlier search in its session that listed it", () => {
  const { linked, orphans } = linkInstalls(EVENTS);
  assert.deepEqual(linked.get(EVENTS[1]), [{ id: "fig-b", rank: 2, via: "install_skill" }]);
  assert.equal(linked.has(EVENTS[0]), false, "the later search that also listed fig-b gets the credit");
  assert.deepEqual(orphans.map((e) => e.id), ["fig-a"]);
});

test("summarize: forms, languages, zero results, conversion, installs", () => {
  const s = summarize(EVENTS);
  assert.equal(s.sessions, 3);
  assert.equal(s.find_skill.n, 4);
  assert.equal(s.find_skill.distinct_queries, 3);
  assert.deepEqual(s.find_skill.form, { keyword: 3, sentence: 1 });
  assert.equal(s.find_skill.lang.mixed, 1);
  assert.equal(s.find_skill.zero_results, 1);
  assert.equal(s.find_skill.followed_by_install, 1);
  assert.equal(s.find_skill.conversion, 0.25);
  assert.deepEqual(s.find_skill.installed_rank.all, [2]);
  assert.deepEqual({ ok: s.install_skill.ok, failed: s.install_skill.failed, orphan: s.install_skill.without_search }, { ok: 2, failed: 1, orphan: 1 });
});

test("readLog: reads the rotated .1 first, skips torn lines", () => {
  const dir = mkdtempSync(join(tmpdir(), "omakase-qlog-"));
  try {
    const p = join(dir, "queries.jsonl");
    writeFileSync(`${p}.1`, JSON.stringify(EVENTS[0]) + "\n");
    writeFileSync(p, JSON.stringify(EVENTS[1]) + "\n" + '{"type":"find_sk');
    const got = readLog(p);
    assert.deepEqual(got.map((e) => e.query), [EVENTS[0].query, EVENTS[1].query]);
    assert.deepEqual(readLog(join(dir, "missing.jsonl")), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("exportCases: one label-ready case per distinct query, labels empty", () => {
  const doc = exportCases(EVENTS);
  assert.equal(doc.format, EXPORT_FORMAT);
  assert.ok(doc.families.includes("FIG"));
  assert.equal(doc.cases.length, 3);
  const sentence = doc.cases.find((c) => c.form === "sentence");
  assert.equal(sentence.target, null);
  assert.equal(sentence.fp_family, null);
  assert.deepEqual(sentence.seen.installed, [{ id: "fig-b", rank: 2 }]);
  const slack = doc.cases.find((c) => c.query.toLowerCase().startsWith("slack"));
  assert.equal(slack.seen.count, 2);
  assert.deepEqual(slack.seen.sessions, ["s2", "s3"]);
});

test("evalCases: labeled cases scored like the contrast set, unlabeled skipped", async () => {
  const e = (id, name, description) => ({ entry: { id, name, description }, score: 1 });
  const fig = e("nature-figure", "Nature Figure", "Publication-quality scientific figures for papers.");
  const art = e("kids-art", "Kids Art", "Drawing games for children.");
  const rank = async (q) => (q.includes("논문") ? [fig, art] : [art, fig]);
  const doc = {
    cases: [
      { query: "논문 그림 figure", form: "keyword", target: "FIG" },
      { query: "아이들과 그림 그리고 싶어요", form: "sentence", target: "none", fp_family: "FIG" },
      { query: "unlabeled", target: null },
    ],
  };
  const out = await evalCases(doc, rank);
  assert.equal(out.skipped, 1);
  assert.deepEqual([out.all.a_n, out.all.a_mrr, out.all.a_at3], [1, 1, 1]);
  assert.deepEqual([out.all.fp_n, out.all.fp_at3], [1, 1], "the unrelated query surfaced the figure skill at rank 2");
  assert.equal(out.keyword.a_n, 1);
  assert.equal(out.sentence.fp_n, 1);
});
