// Script-aware character n-gram candidate retriever (find_skill / recommend_skills).
//
// Why not word tokens: the old engine split on whitespace, so a Korean request like
// "PDF를 엑셀로 변환해줘" produced the tokens "pdf를", "엑셀로", "변환해줘" — none equals an
// indexed token ("pdf", "엑셀", "변환"), and a third of the Korean test questions
// came back EMPTY. Patching that with a particle/ending table works for common
// endings and collapses on the rest (93% → 70% recall), so this module has no
// language rules at all:
//
//   - text is cut into runs by script: Latin/digit runs and Hangul runs, so "pdf를"
//     becomes "pdf" + "를";
//   - Hangul runs become character bigrams, so "엑셀로" → {엑셀, 셀로} still matches an
//     indexed "엑셀" whatever particle (조사) or verb ending is glued to it;
//   - Latin words get a crude suffix stem (scraping/scraper/scrapes → scrap).
//
// Ranking is BM25 over those features with per-field weights. The job here is
// CANDIDATE GENERATION — high recall in the top 15–20 — because Claude reads the
// candidates and picks; it is not asked to be right at rank 1.
//
// The index is built once per catalog (see getNgramIndex) — the old search() rebuilt
// its index on every call, ~220 ms per question.
//
// Design record and measurements: evals/judges/DESIGN.md.

import { STOPWORDS } from "../../hooks/retrieval.mjs";
import type { Entry } from "../types.js";

export interface NgramParams {
  /** Per-field weights added to a feature's weighted term frequency. */
  W: { id: number; name: number; tag: number; term: number; desc: number; cat: number; when: number };
  K1: number;
  /** BM25 length normalisation, 0 (none) … 1 (full). */
  B: number;
  /**
   * How the purpose line is indexed: "raw" = the sentence as written, "content" = only its content
   * words (whenKeywords), "novel" = content words whose features are not already in tags/search_terms.
   */
  whenText?: "raw" | "content" | "novel" | "verbs" | "tail";
}

// `when` (the one-line purpose, en + ko) is weighted LOW on purpose. It is prose written by a model,
// so it is full of sentence glue ("…알아보고 싶을 때", "…처리해야 할 때") whose bigrams are rare in the
// catalog (high idf) and match the verb endings of a conversational query ("…알아보려고 하는데").
// At weight 2 that glue alone outranked entries whose search_terms matched the real topic
// (morphology test, uncommon endings: 277 → 259 of 300 in the top 10), and BM25 saturation made one
// such hit worth nearly as much as a hit on tags or search terms. Swept 0.2–2: 0.3–0.45 is a flat
// plateau that keeps the Korean gain of the purpose lines and the morphology/v1 recall of the
// catalog without them; see evals/judges/DESIGN.md §9 and scripts/eval-when-weights.mjs.
export const DEFAULT_PARAMS: NgramParams = {
  W: { id: 3, name: 3, tag: 2, term: 2.5, desc: 1, cat: 1.5, when: 0.4 },
  K1: 1.2,
  B: 0.6,
};

// Grammar fragments that are pure noise as STANDALONE bigrams of a query (verb
// endings and particles). Not a dictionary and not required for correctness: the
// index still works with this set empty, it only trims some noise matches.
const KO_NOISE_BIGRAMS = new Set([
  "해줘", "해주", "주세", "세요", "해요", "하고", "싶어", "싶은", "있는", "에서", "으로", "에게", "해서",
  "하는", "하면", "해야", "좀만", "그리", "이거", "저거", "이게", "합니", "니다", "할까", "할래", "줄래",
]);

// --- Purpose-line keywords -------------------------------------------------------------------
// `when` is display prose. For the index only, cut it down to content words so its sentence glue
// ("…알아보고 싶을 때", "to … so that …") cannot match a query's verb endings. Rules, not a
// morphological analyser: one particle OR one verb ending is cut from the end of each Korean word,
// and words that are glue on their own (or generic verbs once cut) are dropped.
const KO_PARTICLES = [
  "으로부터", "에서부터", "에서의", "에서도", "으로도", "이라도", "까지", "부터", "에서", "으로", "에게", "한테",
  "처럼", "보다", "마다", "이나", "이랑", "과의", "와의", "로의", "에도", "대로",
  "을", "를", "은", "는", "이", "가", "의", "에", "로", "와", "과", "도", "만", "나", "랑",
];
// Verb endings are tried before particles ("설계하는" → 설계, not 설계하); bare 고/며 last.
const KO_ENDINGS = [
  "하고", "하거나", "하면서", "하며", "해서", "하는", "하기", "하게", "해야", "하려", "할", "한", "해",
  "되는", "되고", "되게", "된", "시키고", "시켜", "거나", "면서", "으며", "는지",
];
const KO_SUFFIXES = [...KO_ENDINGS, ...KO_PARTICLES, "고", "며"];
const KO_VERB_SUFFIXES = [...KO_ENDINGS, "고", "며"];
const KO_GLUE = new Set(
  (
    "때 싶을 싶은 싶어 같은 같이 할 한 하는 하고 있는 있고 있을 없는 없이 여러 전에 후에 새 새로 내 그 이 저 수 것 등 " +
    "필요할 필요한 가능한 맞는 맞게 맞춰 어떤 함께 실제 직접 다른 기존 모든 각 좀 더 잘 바로 쉽게 빠르게 " +
    "안전하게 제대로 따라 위해 통해 대해 관련 갖춘 쓸 쓰는 쓰고 써서 않고 않게 원할 할지 될 되는 " +
    "앱을 앱의 앱에 앱이 앱과 웹을 웹의 웹에 웹과 번에 읽고 보고 받고 찾고 넣고 알고 짜고 쓰고 들고 알아보 알아 알 만들 만들어 받 보 쓰 넣 찾 찾아 고르 다루 정하 있 없 하 되 주 가져오 꺼내 살펴보 살펴 파악"
  ).split(" ")
);
const EN_GLUE = new Set(
  "like using up through across including its them so out without when one s via such them their our who whose which".split(" ")
);

export type WhenCut = "content" | "verbs" | "tail";

function koContent(word: string, cut: WhenCut): string {
  if (KO_GLUE.has(word) || KO_SUFFIXES.includes(word)) return "";
  if (cut === "tail") return word;
  const list = cut === "verbs" ? KO_VERB_SUFFIXES : KO_SUFFIXES;
  // A one-letter suffix needs a stem of two letters or more (권한, 회의, 결과, 평가 stay whole).
  const x = list.find((x) => word.length >= x.length + (x.length === 1 ? 2 : 1) && word.endsWith(x));
  const w = x ? word.slice(0, -x.length) : word;
  return w.length >= 2 && !KO_GLUE.has(w) ? w : "";
}

/** Content words of a purpose line (en or ko), space-separated, for indexing only. */
export function whenKeywords(text: unknown, cut: WhenCut = "content"): string {
  const out: string[] = [];
  for (const m of String(text ?? "").toLowerCase().matchAll(/[a-z0-9]+|[가-힣]+/g)) {
    const t = m[0];
    if (t.charCodeAt(0) >= 0xac00) {
      const c = koContent(t, cut);
      if (c) out.push(c);
    } else if (!EN_GLUE.has(t)) out.push(t);
  }
  return out.join(" ");
}

export function stemLatin(w: string): string {
  if (w.length <= 4) return w;
  return w.replace(/(ations|ation|ings|ing|ers|er|ed|es|s)$/u, (m) => (w.length - m.length >= 4 ? "" : m));
}

/** Split text into feature strings. `isQuery` enables the noise-bigram filter. */
export function features(text: unknown, { isQuery = false } = {}): string[] {
  const out: string[] = [];
  const s = String(text ?? "").toLowerCase();
  for (const m of s.matchAll(/[a-z0-9]+|[가-힣]+/g)) {
    const run = m[0];
    if (run.charCodeAt(0) >= 0xac00) {
      if (run.length < 2) continue;
      for (let i = 0; i < run.length - 1; i++) {
        const bg = run.slice(i, i + 2);
        if (isQuery && KO_NOISE_BIGRAMS.has(bg)) continue;
        out.push("k:" + bg);
      }
    } else {
      if (run.length < 2 || !/[a-z]/.test(run) || STOPWORDS.has(run)) continue;
      out.push("w:" + stemLatin(run));
    }
  }
  return out;
}

export interface NgramIndex {
  entries: Entry[];
  /** feature → [docIdx, weightedTf, docIdx, weightedTf, …] */
  postings: Map<string, number[]>;
  lens: Float64Array;
  avg: number;
  N: number;
  params: NgramParams;
}

export interface NgramHit {
  idx: number;
  entry: Entry;
  score: number;
}

/** The purpose line as the index sees it (see NgramParams.whenText). */
function whenText(e: Entry, params: NgramParams): string {
  if (!e.when) return "";
  const raw = `${e.when.en ?? ""} ${e.when.ko ?? ""}`;
  const mode = params.whenText ?? "raw";
  if (mode === "raw") return raw;
  return whenKeywords(raw, mode === "verbs" || mode === "tail" ? mode : "content");
}

const idSegs = (id: string) => String(id ?? "").split(/[-_/.]+/).filter(Boolean).join(" ");

/** Build the inverted index. O(corpus): ~450 ms for the 5.4k-entry catalog. */
export function buildNgramIndex(entries: Entry[], params: NgramParams = DEFAULT_PARAMS): NgramIndex {
  const { W } = params;
  const postings = new Map<string, number[]>();
  const lens = new Float64Array(entries.length);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    const bag = new Map<string, number>();
    const add = (text: string, w: number) => {
      for (const f of features(text)) bag.set(f, (bag.get(f) ?? 0) + w);
    };
    add(idSegs(e.id), W.id);
    add(e.name, W.name);
    add((e.tags ?? []).join(" "), W.tag);
    add((e.search_terms ?? []).join(" , "), W.term);
    add(e.category ?? "", W.cat);
    if (e.when) {
      const text = whenText(e, params);
      if (params.whenText === "novel") {
        const known = new Set(features(`${(e.tags ?? []).join(" ")} ${(e.search_terms ?? []).join(" , ")}`));
        for (const f of features(text)) if (!known.has(f)) bag.set(f, (bag.get(f) ?? 0) + W.when);
      } else add(text, W.when);
    }
    add(e.description ?? "", W.desc);
    let len = 0;
    for (const [f, tf] of bag) {
      len += tf;
      let p = postings.get(f);
      if (!p) postings.set(f, (p = []));
      p.push(i, tf);
    }
    lens[i] = len;
  }
  let sum = 0;
  for (const l of lens) sum += l;
  return { entries, postings, lens, avg: sum / Math.max(1, entries.length), N: entries.length, params };
}

/** BM25 candidates, best first. `skip` drops entries by index (blocklist) before the cut. */
export function ngramRank(
  index: NgramIndex,
  query: string,
  { limit = 20, skip }: { limit?: number; skip?: (entry: Entry) => boolean } = {}
): NgramHit[] {
  const qf = [...new Set(features(query, { isQuery: true }))];
  if (qf.length === 0) return [];
  const { K1, B } = index.params;
  const scores = new Map<number, number>();
  for (const f of qf) {
    const p = index.postings.get(f);
    if (!p) continue;
    const n = p.length / 2;
    const idf = Math.log(1 + (index.N - n + 0.5) / (n + 0.5));
    for (let j = 0; j < p.length; j += 2) {
      const d = p[j]!;
      const tf = p[j + 1]!;
      const norm = tf + K1 * (1 - B + (B * index.lens[d]!) / index.avg);
      scores.set(d, (scores.get(d) ?? 0) + (idf * tf * (K1 + 1)) / norm);
    }
  }
  const out: NgramHit[] = [];
  for (const [d, s] of scores) {
    const entry = index.entries[d]!;
    if (skip?.(entry)) continue;
    out.push({ idx: d, entry, score: s });
  }
  out.sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
  return out.slice(0, limit);
}

/**
 * Which query features an entry matched, grouped by field, for `match_reasons`
 * (recommend_skills tells Claude to use them to explain WHY a pick fits). Only
 * called for the few entries that are actually returned.
 */
export function explainMatch(entry: Entry, query: string, params: NgramParams = DEFAULT_PARAMS): string[] {
  const qf = new Set(features(query, { isQuery: true }));
  const fields: [string, string][] = [
    ["name", `${idSegs(entry.id)} ${entry.name}`],
    ["tag", (entry.tags ?? []).join(" ")],
    ["term", (entry.search_terms ?? []).join(" , ")],
    ["when", whenText(entry, params)],
    ["description", entry.description ?? ""],
  ];
  const out: string[] = [];
  for (const [label, text] of fields) {
    const hit = [...new Set(features(text).filter((f) => qf.has(f)))].slice(0, 4);
    if (hit.length > 0) out.push(`${label}: ${hit.map((f) => f.slice(2)).join(", ")}`);
  }
  return out;
}

// One index per catalog. load() hands back the same parsed object until catalog.json
// changes on disk, so keying on the entries array means "built once per catalog".
const indexCache = new WeakMap<Entry[], NgramIndex>();

export function getNgramIndex(entries: Entry[]): NgramIndex {
  let idx = indexCache.get(entries);
  if (!idx) {
    idx = buildNgramIndex(entries);
    indexCache.set(entries, idx);
  }
  return idx;
}
