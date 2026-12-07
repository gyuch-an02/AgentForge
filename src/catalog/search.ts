// Catalog search for the MCP tools (find_skill, recommend_skills).
//
// The core "does the user's context match this skill's text" relevance is the
// SHARED engine in hooks/retrieval.mjs — the SAME code the proactive
// omakase-suggest hook uses, so an automatic suggestion and an explicit search
// rank skills identically. It's a field-weighted term match (name/description/
// tags/category) boosted by IDF; see that file for the model.
//
// On top of the shared relevance score this layer adds tool-specific signals the
// hook doesn't need:
//   exact id match            → +1000 (precise lookup by id always wins)
//   verified (human-audited)  →   +10 tiebreaker
//   source_trust "official"   →    +4 tiebreaker
//   popularity (stars)        → +½·log10, capped 3.5
//   popularity (installs)     → +½·log10, capped 3.5 (skills.sh, per-skill)
//
// Priors must stay below a typical relevance gap. At +25 verified / +7+7
// popularity they decided 21 of 47 audited queries against the better match
// ("write a changelog" → write-a-skill, on the word "write"). Tuned on ~40
// hand-judged queries: 28/40 → 32/40 correct top-1. Ranking that still misses
// is mostly catalog data (thin search_terms, mirrors), not these weights.

import { buildIndex, scoreEntryAt, tokenize } from "../../hooks/retrieval.mjs";
import type { Entry } from "../types.js";

export interface SearchResult {
  entry: Entry;
  score: number;
  reasons: string[];
}

export function search(entries: Entry[], query: string, limit = 5): SearchResult[] {
  const exactQuery = query.trim().toLowerCase();
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];

  const index = buildIndex(entries);
  const scored: SearchResult[] = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const { score: base, reasons } = scoreEntryAt(i, tokens, index);
    let score = base;
    const allReasons = [...reasons];

    // Exact id lookup short-circuits relevance — searching the literal id should
    // surface that one entry above everything.
    if (entry.id.toLowerCase() === exactQuery) {
      score += 1000;
      allReasons.unshift(`id match (${entry.id})`);
    }

    if (score <= 0) continue;

    // Tiebreakers — kept below a typical relevance gap (see header).
    if (entry.verified) score += 10;
    else if (entry.source_trust === "official") score += 4;
    if (entry.stars && entry.stars > 0) {
      score += Math.min(Math.log10(entry.stars + 1), 7) / 2;
    }
    // Installs are per-skill (stars are per-repo), so they get their own prior.
    if (entry.installs && entry.installs > 0) {
      score += Math.min(Math.log10(entry.installs + 1), 7) / 2;
    }

    scored.push({ entry, score, reasons: allReasons });
  }

  scored.sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
  return scored.slice(0, limit);
}
