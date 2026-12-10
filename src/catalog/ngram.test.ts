import { test } from "node:test";
import assert from "node:assert/strict";
import { buildNgramIndex, explainMatch, features, getNgramIndex, ngramRank, stemLatin } from "./ngram.js";
import type { Entry } from "../types.js";

const entry = (over: Partial<Entry>): Entry => ({
  id: "x",
  name: "X",
  type: "claude_code_skill",
  description: "",
  tags: [],
  verified: false,
  author: { name: "n/a" },
  install: { command: "npx" },
  source: { adapter: "test" },
  ...over,
});

test("features: a Latin word glued to a Korean particle is recovered", () => {
  assert.deepEqual(features("PDF를"), ["w:pdf"]);
  assert.deepEqual(features("엑셀로"), ["k:엑셀", "k:셀로"]);
});

test("features: query noise bigrams (verb endings) are dropped, document text keeps them", () => {
  assert.ok(!features("변환해줘", { isQuery: true }).includes("k:해줘"));
  assert.ok(features("변환해줘").includes("k:해줘"));
});

test("stemLatin folds common suffixes without eating short words", () => {
  assert.equal(stemLatin("scraping"), stemLatin("scraper"));
  assert.equal(stemLatin("scrapes"), "scrap");
  assert.equal(stemLatin("sql"), "sql");
});

test("a Korean request with particles and endings finds the keyword entry", () => {
  const entries = [
    entry({ id: "pdf-to-xlsx", name: "pdf-to-xlsx", description: "Extract tables from a PDF", search_terms: ["엑셀", "변환", "pdf"] }),
    entry({ id: "slack-notify", name: "slack-notify", description: "Post to Slack", search_terms: ["슬랙", "알림"] }),
    entry({ id: "filler", name: "filler", description: "Nothing relevant here" }),
  ];
  const idx = buildNgramIndex(entries);
  assert.equal(ngramRank(idx, "PDF를 엑셀로 변환해줘")[0]?.entry.id, "pdf-to-xlsx");
  // An ending that no rule table would list still works: matching is on the stem bigram.
  assert.equal(ngramRank(idx, "슬랙이랑 같이 처리해주실 수 있을까요")[0]?.entry.id, "slack-notify");
});

test("empty and featureless queries return nothing", () => {
  const idx = buildNgramIndex([entry({ id: "a", name: "A", description: "alpha" })]);
  assert.deepEqual(ngramRank(idx, ""), []);
  assert.deepEqual(ngramRank(idx, "를 은 는"), []);
});

test("skip drops entries before the cut, so a blocked top hit does not eat a slot", () => {
  const idx = buildNgramIndex([
    entry({ id: "a", name: "review", description: "code review" }),
    entry({ id: "b", name: "review two", description: "code review helper" }),
  ]);
  const ids = ngramRank(idx, "code review", { limit: 1, skip: (e) => e.id === "a" }).map((h) => h.entry.id);
  assert.deepEqual(ids, ["b"]);
});

test("getNgramIndex builds once per entries array", () => {
  const entries = [entry({ id: "a", name: "alpha", description: "alpha beta" })];
  assert.equal(getNgramIndex(entries), getNgramIndex(entries));
  assert.notEqual(getNgramIndex(entries), getNgramIndex([...entries]));
});

test("the generated `when` line is searchable (Korean request, English-only description)", () => {
  const idx = buildNgramIndex([
    entry({ id: "docx", name: "docx", description: "Create and edit Word documents", when: { en: "when I need to edit a Word file", ko: "워드 문서를 편집하고 싶을 때" } }),
    entry({ id: "other", name: "other", description: "Something else entirely" }),
  ]);
  assert.equal(ngramRank(idx, "워드 문서를 편집하고 싶어")[0]?.entry.id, "docx");
});

test("explainMatch names the fields that matched", () => {
  const e = entry({ id: "pdf-tool", name: "PDF tool", tags: ["pdf"], description: "Merge pdf files" });
  const reasons = explainMatch(e, "merge a pdf");
  assert.ok(reasons.some((r) => r.startsWith("name:")));
  assert.ok(reasons.some((r) => r.startsWith("description:")));
});

test("sentence glue in a purpose line cannot outrank a real keyword match", () => {
  // Query endings ("알아보려고 하는데") produce bigrams (알아, 아보) that also sit in the
  // model-written `when` prose of unrelated entries. They are rare in the catalog, so with
  // `when` weighted like a keyword field they beat the entry whose search_terms hold the
  // actual topic (job 1403: uncommon-ending morphology test 277 → 259 of 300).
  const filler = Array.from({ length: 40 }, (_, i) =>
    entry({ id: `filler-${i}`, name: `filler-${i}`, description: `Nothing relevant here ${i}`, search_terms: i % 2 === 0 ? ["분석 도구"] : [] })
  );
  const entries = [
    entry({
      id: "stats",
      name: "data-analyst",
      description: "Analyst helper that explores datasets, summarises distributions, fits regression models, checks assumptions and drafts a report of the findings with tables and charts for the reader",
      search_terms: ["통계 분석"],
    }),
    entry({
      id: "analytics-patterns",
      name: "discover-analytics-patterns",
      description: "Find how tracking is used",
      when: { en: "to learn how analytics tracking is used in a codebase", ko: "새 이벤트를 추가하기 전에 기존 분석 추적이 어떤 방식으로 쓰이는지 알아보고 싶을 때" },
    }),
    entry({
      id: "ponytail-help",
      name: "ponytail-help",
      description: "Help for a tool",
      when: { en: "to learn the commands of a tool", ko: "도구의 명령어와 사용법을 간단히 알아보고 싶을 때" },
    }),
    ...filler,
  ];
  const idx = buildNgramIndex(entries);
  assert.equal(ngramRank(idx, "통계 분석관련해서 알아보려고 하는데")[0]?.entry.id, "stats");
});

test("a purpose line still finds an entry whose other fields have no Korean", () => {
  const entries = [
    entry({
      id: "pdf-tool",
      name: "pdf-tool",
      description: "Read, merge and split PDF files",
      when: { en: "to merge or split PDF files", ko: "PDF 파일을 합치거나 나누고 싶을 때" },
    }),
    entry({ id: "filler", name: "filler", description: "Nothing relevant here" }),
  ];
  const idx = buildNgramIndex(entries);
  assert.equal(ngramRank(idx, "PDF 파일을 합치고 싶어요")[0]?.entry.id, "pdf-tool");
});
