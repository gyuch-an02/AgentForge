#!/usr/bin/env node
/**
 * Bilingual (EN + KO) retrieval & proactive-silence benchmark.
 *
 * Measures BOTH sides of quality on any catalog snapshot:
 *   1. Search recall (Top-1 / Top-3 hit rate) across curated EN & KO intents.
 *   2. Proactive silence (false-positive rate on irrelevant / noisy prompts).
 *
 * Offline, zero LLM cost, deterministic. Compare numbers across releases.
 *
 * Usage:
 *   node scripts/eval-retrieval.mjs
 *   node scripts/eval-retrieval.mjs --catalog ~/.cache/claude-omakase/catalog.json --json
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rank, pickSuggestion } from "../hooks/retrieval.mjs";

export const SEARCH_CASES = [
  // English intents
  { lang: "en", query: "create powerpoint presentation slides", match: /pptx|powerpoint|slide|presentation/i },
  { lang: "en", query: "analyze excel spreadsheet formulas", match: /xlsx|excel|spreadsheet/i },
  { lang: "en", query: "extract tables from pdf document", match: /pdf/i },
  { lang: "en", query: "playwright browser automation testing", match: /playwright|browser/i },
  { lang: "en", query: "code review pull request diff", match: /review|pr\b|pull-request/i },
  { lang: "en", query: "jupyter notebook data science", match: /jupyter|notebook/i },
  { lang: "en", query: "web scraping crawl website data", match: /scrap|crawl|firecrawl/i },
  { lang: "en", query: "docker container dockerfile compose", match: /docker|container/i },
  { lang: "en", query: "kubernetes deployment helm cluster", match: /k8s|kubernetes|helm/i },
  { lang: "en", query: "I keep doing code review weekly", match: /review|pr\b|pull-request/i, forbid: /gws-keep|weekly-outlook/i },

  // Korean intents
  { lang: "ko", query: "파워포인트 발표자료 슬라이드 만들어줘", match: /pptx|ppt|powerpoint|slide|presentation/i },
  { lang: "ko", query: "엑셀 스프레드시트 데이터 분석", match: /xlsx|excel|spreadsheet/i },
  { lang: "ko", query: "PDF 문서에서 표 추출해줘", match: /pdf/i },
  { lang: "ko", query: "브라우저 자동화 테스트 playwright", match: /playwright|browser/i },
  { lang: "ko", query: "코드 리뷰 좀 해줘", match: /review/i },
  { lang: "ko", query: "주피터 노트북 데이터 분석", match: /jupyter|notebook/i },
  { lang: "ko", query: "웹사이트 크롤링 데이터 추출", match: /scrap|crawl|firecrawl/i },
  { lang: "ko", query: "도커 컨테이너 설정 파일", match: /docker/i },
  { lang: "ko", query: "계획을 집요하게 질문하며 검토해줘", match: /grill-me|plan|review/i },
  { lang: "ko", query: "반복 작업을 스킬로 만들어줘", match: /write-a-skill|skill/i },
];

export const SILENCE_CASES = [
  { lang: "en", prompt: "fix the typo on line 42 in README" },
  { lang: "en", prompt: "what is the time complexity of quicksort" },
  { lang: "en", prompt: "I keep checking this weekly and it looks fine" },
  { lang: "en", prompt: "rename this variable from foo to bar please" },
  { lang: "en", prompt: "explain why this promise rejected with undefined" },
  { lang: "ko", prompt: "이게 뭐야 설명해줘 좀 자세히" },
  { lang: "ko", prompt: "이 함수 변수 이름 좀 깔끔하게 바꿔줘" },
  { lang: "ko", prompt: "방금 에러 로그가 왜 났는지 원인만 알려줘" },
  { lang: "ko", prompt: "오늘 회의 안건 정리하는 법 그냥 간단히 알려줘" },
  { lang: "ko", prompt: "테스트 돌렸는데 왜 타임아웃 나는지 확인해줘" },
];

function entrySignature(e) {
  return `${e.id} ${e.name} ${(e.tags ?? []).join(" ")} ${e.description ?? ""}`;
}

export function evaluateRetrieval(entries, { searchCases = SEARCH_CASES, silenceCases = SILENCE_CASES } = {}) {
  const searchResults = searchCases.map((c) => {
    const top3 = rank(entries, c.query, { limit: 3 });
    const top1Hit = top3[0] ? c.match.test(entrySignature(top3[0].entry)) : false;
    const top3Hit = top3.some((r) => c.match.test(entrySignature(r.entry)));
    const forbiddenHit = Boolean(c.forbid && top3[0] && c.forbid.test(top3[0].entry.id));
    return {
      lang: c.lang,
      query: c.query,
      top1: top3[0]?.entry.id ?? null,
      top3: top3.map((r) => r.entry.id),
      top1_hit: top1Hit && !forbiddenHit,
      top3_hit: top3Hit && !forbiddenHit,
      forbidden_hit: forbiddenHit,
    };
  });

  const silenceResults = silenceCases.map((c) => {
    const hit = pickSuggestion(entries, c.prompt);
    return {
      lang: c.lang,
      prompt: c.prompt,
      fired: Boolean(hit),
      skill: hit?.entry.id ?? null,
      reasons: hit?.reasons ?? [],
    };
  });

  const byLang = (lang) => {
    const sub = searchResults.filter((r) => r.lang === lang);
    const t1 = sub.filter((r) => r.top1_hit).length;
    const t3 = sub.filter((r) => r.top3_hit).length;
    return {
      total: sub.length,
      top1: t1,
      top1_pct: sub.length ? Math.round((t1 / sub.length) * 1000) / 10 : 0,
      top3: t3,
      top3_pct: sub.length ? Math.round((t3 / sub.length) * 1000) / 10 : 0,
    };
  };

  const totalSearch = searchResults.length;
  const totalTop1 = searchResults.filter((r) => r.top1_hit).length;
  const totalTop3 = searchResults.filter((r) => r.top3_hit).length;
  const falsePositives = silenceResults.filter((r) => r.fired).length;

  return {
    catalog_entries: entries.length,
    search: {
      total: totalSearch,
      top1: totalTop1,
      top1_pct: totalSearch ? Math.round((totalTop1 / totalSearch) * 1000) / 10 : 0,
      top3: totalTop3,
      top3_pct: totalSearch ? Math.round((totalTop3 / totalSearch) * 1000) / 10 : 0,
      en: byLang("en"),
      ko: byLang("ko"),
      misses: searchResults.filter((r) => !r.top3_hit || r.forbidden_hit),
    },
    silence: {
      total: silenceResults.length,
      false_positives: falsePositives,
      fp_pct: silenceResults.length ? Math.round((falsePositives / silenceResults.length) * 1000) / 10 : 0,
      fired: silenceResults.filter((r) => r.fired),
    },
  };
}

function main() {
  const args = process.argv.slice(2);
  const idx = args.indexOf("--catalog");
  const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const catalogPath = idx >= 0 && args[idx + 1] ? args[idx + 1] : join(repoRoot, "catalog.json");
  const asJson = args.includes("--json");

  const entries = JSON.parse(readFileSync(catalogPath, "utf8")).entries ?? [];
  const res = evaluateRetrieval(entries);

  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.log(`Bilingual Retrieval Benchmark (${res.catalog_entries} entries, ${catalogPath})`);
  console.log(
    `  Search Top-1: ${res.search.top1}/${res.search.total} (${res.search.top1_pct}%) | ` +
      `Top-3: ${res.search.top3}/${res.search.total} (${res.search.top3_pct}%)`
  );
  console.log(
    `    EN: Top-1 ${res.search.en.top1}/${res.search.en.total} (${res.search.en.top1_pct}%), ` +
      `Top-3 ${res.search.en.top3}/${res.search.en.total} (${res.search.en.top3_pct}%)`
  );
  console.log(
    `    KO: Top-1 ${res.search.ko.top1}/${res.search.ko.total} (${res.search.ko.top1_pct}%), ` +
      `Top-3 ${res.search.ko.top3}/${res.search.ko.total} (${res.search.ko.top3_pct}%)`
  );
  console.log(
    `  Proactive silence: ${res.silence.total - res.silence.false_positives}/${res.silence.total} quiet ` +
      `(FP: ${res.silence.false_positives}, ${res.silence.fp_pct}%)`
  );
  if (res.search.misses.length > 0) {
    console.log("\n  Search misses:");
    for (const m of res.search.misses) {
      console.log(`    [${m.lang}] "${m.query}" -> top3: ${m.top3.join(", ")}`);
    }
  }
  if (res.silence.fired.length > 0) {
    console.log("\n  Proactive false positives:");
    for (const f of res.silence.fired) {
      console.log(`    [${f.lang}] "${f.prompt}" -> ${f.skill} (${f.reasons.join(", ")})`);
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
