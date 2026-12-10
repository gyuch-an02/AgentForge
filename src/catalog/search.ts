// Catalog search for the MCP tools (find_skill, recommend_skills).
//
// Candidate generation is the character n-gram BM25 engine in ./ngram.ts: no
// language rules, so Korean particles and verb endings ("PDF를 엑셀로 변환해줘")
// match the same entries as the bare keywords, and the index is built ONCE per
// catalog instead of on every call (the old engine re-indexed ~5.4k entries per
// question, ~220 ms). Claude reads the candidates and picks, so what matters is
// recall in the top 15–20, not exact rank 1.
//
// On top of the relevance score this layer adds tool-specific signals:
//   exact id match            → +1000 (precise lookup by id always wins)
//   verified (human-audited)  → tiebreaker
//   source_trust "official"   → smaller tiebreaker
//   popularity (stars)        → ½·log10, capped
//   popularity (installs)     → ½·log10, capped (skills.sh, per-skill)
//
// Priors are scaled by PRIOR_SCALE so they stay below a typical BM25 gap (a
// typical top score is ~10–40): they decide near-ties between mirrors/duplicates,
// never a real relevance difference. (At the old unscaled +25 they decided 21 of 47
// audited queries against the better match.)
//
// The proactive hook (hooks/retrieval.mjs) deliberately keeps its own strict
// word-level gate: silence is the default there, and n-gram recall would make it
// speak more. See evals/judges/DESIGN.md §1-3.

import { explainMatch, getNgramIndex, ngramRank, type NgramIndex } from "./ngram.js";
import type { Entry } from "../types.js";

export interface SearchResult {
  entry: Entry;
  score: number;
  reasons: string[];
}

export interface SearchOptions {
  /** Entries to leave out (e.g. the user's blocklist). Applied after indexing, so the index stays shared. */
  exclude?: (entry: Entry) => boolean;
  /** Prebuilt index (experiments with other weights); default is the shared per-catalog index. */
  index?: NgramIndex;
}

const PRIOR_SCALE = 0.12;
// BM25 candidates considered before the priors reorder them.
const POOL = 60;

function prior(entry: Entry): number {
  let p = 0;
  if (entry.verified) p += 10;
  else if (entry.source_trust === "official") p += 4;
  if (entry.stars && entry.stars > 0) p += Math.min(Math.log10(entry.stars + 1), 7) / 2;
  if (entry.installs && entry.installs > 0) p += Math.min(Math.log10(entry.installs + 1), 7) / 2;
  return p * PRIOR_SCALE;
}

export function search(
  entries: Entry[],
  query: string,
  limit = 5,
  opts: SearchOptions = {}
): SearchResult[] {
  const exactQuery = query.trim().toLowerCase();
  if (exactQuery.length === 0) return [];

  const index = opts.index ?? getNgramIndex(entries);
  const hits = ngramRank(index, query, {
    limit: Math.max(POOL, limit),
    ...(opts.exclude ? { skip: opts.exclude } : {}),
  });

  const scored: SearchResult[] = hits.map((h) => ({
    entry: h.entry,
    score: h.score + prior(h.entry),
    reasons: [],
  }));

  // Exact id lookup short-circuits relevance — searching the literal id should
  // surface that one entry above everything, even if the n-gram pool missed it.
  const exact = entries.find((e) => e.id.toLowerCase() === exactQuery && !opts.exclude?.(e));
  if (exact) {
    const reason = `id match (${exact.id})`;
    const at = scored.findIndex((r) => r.entry === exact);
    if (at >= 0) {
      scored[at]!.score += 1000;
      scored[at]!.reasons.unshift(reason);
    } else {
      scored.push({ entry: exact, score: 1000 + prior(exact), reasons: [reason] });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
  const top = scored.slice(0, limit);
  for (const r of top) r.reasons.push(...explainMatch(r.entry, query, index.params));
  return top;
}
