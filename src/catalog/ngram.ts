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

const W = { id: 3, name: 3, tag: 2, term: 2.5, desc: 1, cat: 1.5, when: 2 };
const K1 = 1.2;
const B = 0.6;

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
}

export interface NgramHit {
  idx: number;
  entry: Entry;
  score: number;
}

const idSegs = (id: string) => String(id ?? "").split(/[-_/.]+/).filter(Boolean).join(" ");

/** Build the inverted index. O(corpus): ~450 ms for the 5.4k-entry catalog. */
export function buildNgramIndex(entries: Entry[]): NgramIndex {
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
    if (e.when) add(`${e.when.en ?? ""} ${e.when.ko ?? ""}`, W.when);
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
  return { entries, postings, lens, avg: sum / Math.max(1, entries.length), N: entries.length };
}

/** BM25 candidates, best first. `skip` drops entries by index (blocklist) before the cut. */
export function ngramRank(
  index: NgramIndex,
  query: string,
  { limit = 20, skip }: { limit?: number; skip?: (entry: Entry) => boolean } = {}
): NgramHit[] {
  const qf = [...new Set(features(query, { isQuery: true }))];
  if (qf.length === 0) return [];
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
