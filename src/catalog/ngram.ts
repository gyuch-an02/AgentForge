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
   * "merged": `when` is one more weighted field of the single BM25 bag (weight W.when).
   * "separate": `when` has its own postings, saturation and length norm, and its BM25 score is
   * multiplied by W.when and added to the score of the other fields.
   */
  whenMode: "merged" | "separate";
  /** Upper bound on a feature's idf (0 = none): keeps one rare glue-bigram from outweighing a real word. */
  idfCap: number;
  /**
   * whenMode "separate" only: factor applied to the `when` score of an entry that matched nothing
   * in its other fields (1 = no discount). A `when` sentence is prose, so a lone match there is
   * weaker evidence than a hit on the name, tags or search terms.
   */
  whenOnly: number;
  /**
   * A feature of a `when` sentence is only indexed if at least this many entries use it in their
   * other fields (name, tags, search terms, description). Sentence glue such as "알아", "있을",
   * "리해" never shows up there, so this drops it without any list of particles or endings.
   * 0 = index everything.
   */
  whenMinDf: number;
}

export const DEFAULT_PARAMS: NgramParams = {
  W: { id: 3, name: 3, tag: 2, term: 2.5, desc: 1, cat: 1.5, when: 2 },
  K1: 1.2,
  B: 0.6,
  whenMode: "merged",
  idfCap: 0,
  whenOnly: 1,
  whenMinDf: 0,
};

// Grammar fragments that are pure noise as STANDALONE bigrams of a query (verb
// endings and particles). Not a dictionary and not required for correctness: the
// index still works with this set empty, it only trims some noise matches.
const KO_NOISE_BIGRAMS = new Set([
  "해줘", "해주", "주세", "세요", "해요", "하고", "싶어", "싶은", "있는", "에서", "으로", "에게", "해서",
  "하는", "하면", "해야", "좀만", "그리", "이거", "저거", "이게", "합니", "니다", "할까", "할래", "줄래",
]);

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
  /** Only in whenMode "separate": the `when` field's own postings and length stats. */
  when?: { postings: Map<string, number[]>; lens: Float64Array; avg: number };
}

export interface NgramHit {
  idx: number;
  entry: Entry;
  score: number;
}

const idSegs = (id: string) => String(id ?? "").split(/[-_/.]+/).filter(Boolean).join(" ");

function addPostings(postings: Map<string, number[]>, bag: Map<string, number>, doc: number): number {
  let len = 0;
  for (const [f, tf] of bag) {
    len += tf;
    let p = postings.get(f);
    if (!p) postings.set(f, (p = []));
    p.push(doc, tf);
  }
  return len;
}

/** Build the inverted index. O(corpus): ~450 ms for the 5.4k-entry catalog. */
export function buildNgramIndex(entries: Entry[], params: NgramParams = DEFAULT_PARAMS): NgramIndex {
  const { W } = params;
  const separate = params.whenMode === "separate";
  const postings = new Map<string, number[]>();
  const lens = new Float64Array(entries.length);
  const wPostings = new Map<string, number[]>();
  const wLens = new Float64Array(entries.length);
  const mainDf = new Map<string, number>();
  const fieldTexts = (e: Entry) => [idSegs(e.id), e.name, (e.tags ?? []).join(" "), (e.search_terms ?? []).join(" , "), e.category ?? "", e.description ?? ""];
  if (params.whenMinDf > 0) {
    for (const e of entries) {
      for (const f of new Set(fieldTexts(e).flatMap((t) => features(t)))) mainDf.set(f, (mainDf.get(f) ?? 0) + 1);
    }
  }
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    const bag = new Map<string, number>();
    const add = (b: Map<string, number>, text: string, w: number, keep?: (f: string) => boolean) => {
      for (const f of features(text)) if (!keep || keep(f)) b.set(f, (b.get(f) ?? 0) + w);
    };
    const known = params.whenMinDf > 0 ? (f: string) => (mainDf.get(f) ?? 0) >= params.whenMinDf : undefined;
    add(bag, idSegs(e.id), W.id);
    add(bag, e.name, W.name);
    add(bag, (e.tags ?? []).join(" "), W.tag);
    add(bag, (e.search_terms ?? []).join(" , "), W.term);
    add(bag, e.category ?? "", W.cat);
    const whenText = e.when ? `${e.when.en ?? ""} ${e.when.ko ?? ""}` : "";
    if (separate) {
      const wb = new Map<string, number>();
      add(wb, whenText, 1, known);
      wLens[i] = addPostings(wPostings, wb, i);
    } else add(bag, whenText, W.when, known);
    add(bag, e.description ?? "", W.desc);
    lens[i] = addPostings(postings, bag, i);
  }
  const mean = (a: Float64Array) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  return {
    entries, postings, lens, avg: mean(lens), N: entries.length, params,
    ...(separate ? { when: { postings: wPostings, lens: wLens, avg: mean(wLens) } } : {}),
  };
}

function bm25Add(
  scores: Map<number, number>,
  postings: Map<string, number[]>,
  lens: Float64Array,
  avg: number,
  N: number,
  qf: string[],
  { K1, B, idfCap }: { K1: number; B: number; idfCap: number },
  scale: number
): void {
  for (const f of qf) {
    const p = postings.get(f);
    if (!p) continue;
    const n = p.length / 2;
    let idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
    if (idfCap > 0 && idf > idfCap) idf = idfCap;
    for (let j = 0; j < p.length; j += 2) {
      const d = p[j]!;
      const tf = p[j + 1]!;
      const norm = tf + K1 * (1 - B + (B * lens[d]!) / avg);
      scores.set(d, (scores.get(d) ?? 0) + (scale * idf * tf * (K1 + 1)) / norm);
    }
  }
}

/** BM25 candidates, best first. `skip` drops entries by index (blocklist) before the cut. */
export function ngramRank(
  index: NgramIndex,
  query: string,
  { limit = 20, skip }: { limit?: number; skip?: (entry: Entry) => boolean } = {}
): NgramHit[] {
  const qf = [...new Set(features(query, { isQuery: true }))];
  if (qf.length === 0) return [];
  const { K1, B, idfCap, W, whenOnly } = index.params;
  const scores = new Map<number, number>();
  bm25Add(scores, index.postings, index.lens, index.avg, index.N, qf, { K1, B, idfCap }, 1);
  if (index.when) {
    const w = new Map<number, number>();
    bm25Add(w, index.when.postings, index.when.lens, index.when.avg, index.N, qf, { K1, B, idfCap }, W.when);
    for (const [d, v] of w) scores.set(d, (scores.get(d) ?? 0) + (scores.has(d) ? v : v * whenOnly));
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
export function explainMatch(entry: Entry, query: string): string[] {
  const qf = new Set(features(query, { isQuery: true }));
  const fields: [string, string][] = [
    ["name", `${idSegs(entry.id)} ${entry.name}`],
    ["tag", (entry.tags ?? []).join(" ")],
    ["term", (entry.search_terms ?? []).join(" , ")],
    ["when", entry.when ? `${entry.when.en} ${entry.when.ko}` : ""],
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
