/**
 * Shared relevance engine — the ONE place that compares a user's context/query
 * against a catalog entry's text (name + description + tags + category).
 *
 * Consumed by BOTH:
 *   - the MCP search tools (src/catalog/search.ts → find_skill, recommend_skills)
 *   - the proactive hook (hooks/omakase-suggest.mjs)
 * so the suggestion you get automatically and the one you get on request rank
 * skills the same way. Pure ESM, zero deps (hooks run as bare .mjs). The relative
 * path `../../hooks/retrieval.mjs` resolves identically from src/ and dist/.
 *
 * Model: field-weighted term match, multiplied by an IDF boost.
 *   - Field weights give a strong prior (an id/tag hit beats a description hit)
 *     and, crucially, keep working on a TINY corpus where IDF → 0.
 *   - IDF (document frequency over the corpus) lets a rare, meaningful term
 *     ("scrape", "kubernetes") outweigh a common one ("data", "tool") once the
 *     catalog is large. Floored at 0 and applied as (1 + idf) so the field
 *     weight ALWAYS contributes — a single-entry catalog still scores matches.
 *
 * This is LEXICAL relevance (term overlap), not dense embeddings. It captures
 * "does the context's vocabulary appear in this skill's description"; synonyms it
 * does not yet. A dense-embedding rerank can layer on top later.
 */

// Generic words that imply no particular skill — dropped from both the query and
// the document frequency stats so they never drive a match.
export const STOPWORDS = new Set([
  "the", "a", "an", "to", "of", "and", "or", "for", "in", "on", "at", "is", "it",
  "this", "that", "with", "my", "me", "i", "you", "do", "can", "how", "what",
  "please", "help", "want", "need", "make", "get", "use", "have", "be", "will",
  "should", "would", "could", "are", "was", "as", "by", "from", "into", "your",
  "claude", "code", "skill", "skills", "omakase", "file", "files", "tool", "tools",
  // Generic tech words too common to signal any particular skill. They were
  // matching skill-id segments ("data-visualization-system" on a stray "system")
  // and firing suggestions on noise. A real intent still carries its meaningful
  // token ("visualization"); these alone never should.
  "system", "data", "app", "apps", "run", "running", "build", "test", "tests",
  "server", "client", "service", "script", "scripts", "line", "lines",
  "project", "function", "value", "string", "number", "output", "input",
  // Conversational cadence words ("I keep doing X weekly") that falsely pulled
  // in Google Keep (`gws-keep`) and weekly-digest skills. Verified zero-regression
  // on 385-session history replay via scripts/eval-suggest.mjs (59 -> 59 nudges).
  "keep", "weekly",
]);

// Field weights: the prior on WHERE a term matched. id/tag are strong signals;
// description is real but weaker. These mirror the original hook weights, plus
// description and category, which the hook previously ignored entirely.
export const FIELD_WEIGHTS = {
  id: 4,
  tag: 3,
  // LLM-generated synonyms/keywords (search_terms) are deliberate intent signals
  // — weighted like a name word, above a plain description hit.
  searchTerm: 2.5,
  name: 2.5,
  category: 2,
  description: 1.5,
  nameSubstring: 1.0,
  descSubstring: 0.8,
};

// A token must carry MEANING to drive a match. Pure numbers and number-ish
// fragments ("06", "00", "2024", "v2") are almost never the user's intent — they
// were matching skill-id segments like `csv-to-sif-06-00` and burying the real
// signal. Require at least one letter (Latin or Hangul); a 2+ char alnum token
// with no letter is dropped from BOTH the query and the document-frequency stats.
function hasLetter(t) {
  return /[a-z가-힣]/.test(t);
}

/** Lowercase, split on non-alphanumeric (keep Hangul), drop stopwords, 1-char, and number-only tokens. */
export function tokenize(text) {
  return String(text ?? "")
    .toLowerCase()
    .split(/[^a-z0-9가-힣]+/)
    .filter((t) => t.length >= 2 && hasLetter(t) && !STOPWORDS.has(t));
}

function idSegments(id) {
  return String(id ?? "")
    .toLowerCase()
    .split(/[-_/]+/)
    .filter((t) => t.length >= 2 && hasLetter(t));
}

// Per-entry token bags, computed once per entry and reused across query terms.
function entryFields(entry) {
  // search_terms are short synonym phrases; tokenize each so a multi-word term
  // ("web scraping") contributes both tokens.
  const synTokens = new Set();
  for (const term of entry.search_terms ?? []) {
    for (const tok of tokenize(term)) synTokens.add(tok);
  }
  return {
    idSegs: new Set(idSegments(entry.id)),
    tags: new Set((entry.tags ?? []).map((t) => String(t).toLowerCase())),
    searchTerms: synTokens,
    nameWords: new Set(tokenize(entry.name)),
    catWords: new Set(tokenize(entry.category ?? "")),
    descWords: new Set(tokenize(entry.description)),
    lowerName: String(entry.name ?? "").toLowerCase(),
    lowerDesc: String(entry.description ?? "").toLowerCase(),
  };
}

/**
 * Build a reusable index over the catalog: per-entry token bags + document
 * frequency per term (how many entries contain it, in any field) + N. O(corpus).
 */
export function buildIndex(entries) {
  const fields = entries.map(entryFields);
  const df = new Map();
  for (const f of fields) {
    const terms = new Set([
      ...f.idSegs, ...f.tags, ...f.searchTerms, ...f.nameWords, ...f.catWords, ...f.descWords,
    ]);
    for (const t of terms) df.set(t, (df.get(t) ?? 0) + 1);
  }
  return { entries, fields, df, N: entries.length };
}

// IDF boost ≥ 1. Rare term → larger boost; term in every doc → ~1 (field weight
// still counts). Floored at 0 so common terms never go negative.
function idfBoost(term, index) {
  const n = index.df.get(term) ?? 0;
  const idf = Math.log(1 + (index.N - n + 0.5) / (n + 0.5));
  return 1 + Math.max(0, idf);
}

/** Best field weight for `term` against one entry's precomputed token bags. */
function termFieldWeight(term, f) {
  if (f.idSegs.has(term)) return FIELD_WEIGHTS.id;
  if (f.tags.has(term)) return FIELD_WEIGHTS.tag;
  if (f.searchTerms.has(term)) return FIELD_WEIGHTS.searchTerm;
  if (f.nameWords.has(term)) return FIELD_WEIGHTS.name;
  if (f.catWords.has(term)) return FIELD_WEIGHTS.category;
  if (f.descWords.has(term)) return FIELD_WEIGHTS.description;
  if (term.length >= 4 && f.lowerName.includes(term)) return FIELD_WEIGHTS.nameSubstring;
  if (term.length >= 4 && f.lowerDesc.includes(term)) return FIELD_WEIGHTS.descSubstring;
  return 0;
}

/**
 * Score one entry (by index position) against pre-tokenized query terms.
 * Returns { score, reasons } where reasons are the matched terms (strongest
 * first). Used directly by callers that want to add their own boosts on top.
 */
export function scoreEntryAt(i, queryTokens, index) {
  const f = index.fields[i];
  let score = 0;
  const matched = [];
  for (const term of new Set(queryTokens)) {
    const w = termFieldWeight(term, f);
    if (w > 0) {
      score += w * idfBoost(term, index);
      matched.push({ term, w });
    }
  }
  matched.sort((a, b) => b.w - a.w);
  return { score, reasons: matched.map((m) => m.term) };
}

function entryMayContainAny(entry, re) {
  if (re.test(String(entry.id ?? ""))) return true;
  if (re.test(String(entry.name ?? ""))) return true;
  if (re.test(String(entry.description ?? ""))) return true;
  if (entry.category && re.test(String(entry.category))) return true;
  if (Array.isArray(entry.tags)) {
    for (const t of entry.tags) if (re.test(String(t))) return true;
  }
  if (Array.isArray(entry.search_terms)) {
    for (const t of entry.search_terms) if (re.test(String(t))) return true;
  }
  return false;
}

/**
 * Rank a whole catalog against a free-text query. Returns scored entries
 * (score > 0) sorted high→low, then by id for stability. `limit` truncates.
 * The single entry point most callers want.
 */
export function rank(entries, query, { limit = Infinity } = {}) {
  const tokens = tokenize(query);
  if (tokens.length === 0 || entries.length === 0) return [];
  const uniqueTokens = [...new Set(tokens)];

  // Fast single-query path: pre-filter entries with one case-insensitive regex
  // over the query tokens. Any entry containing none of those tokens has score 0
  // and contributes 0 to df(term) for every query token, so skipping entryFields()
  // on non-matching entries produces identical IDF + scores ~30x faster.
  if (uniqueTokens.length <= 64) {
    const anyRe = new RegExp(uniqueTokens.join("|"), "i");
    const df = new Map();
    const candidates = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entryMayContainAny(entry, anyRe)) continue;
      const f = entryFields(entry);
      for (const term of uniqueTokens) {
        if (
          f.idSegs.has(term) ||
          f.tags.has(term) ||
          f.searchTerms.has(term) ||
          f.nameWords.has(term) ||
          f.catWords.has(term) ||
          f.descWords.has(term)
        ) {
          df.set(term, (df.get(term) ?? 0) + 1);
        }
      }
      candidates.push({ entry, f });
    }
    const pseudoIndex = { df, N: entries.length };
    const out = [];
    for (const { entry, f } of candidates) {
      let score = 0;
      const matched = [];
      for (const term of uniqueTokens) {
        const w = termFieldWeight(term, f);
        if (w > 0) {
          score += w * idfBoost(term, pseudoIndex);
          matched.push({ term, w });
        }
      }
      if (score > 0) {
        matched.sort((a, b) => b.w - a.w);
        out.push({ entry, score, reasons: matched.map((m) => m.term) });
      }
    }
    out.sort((a, b) => b.score - a.score || String(a.entry.id).localeCompare(String(b.entry.id)));
    return Number.isFinite(limit) ? out.slice(0, limit) : out;
  }

  const index = buildIndex(entries);
  const out = [];
  for (let i = 0; i < entries.length; i++) {
    const { score, reasons } = scoreEntryAt(i, tokens, index);
    if (score > 0) out.push({ entry: entries[i], score, reasons });
  }
  out.sort((a, b) => b.score - a.score || String(a.entry.id).localeCompare(String(b.entry.id)));
  return Number.isFinite(limit) ? out.slice(0, limit) : out;
}

// ---------------------------------------------------------------------------
// Proactive gate — used ONLY by the omakase-suggest hook.
//
// rank() answers "which entries share words with this text", which is the right
// question for an explicit find_skill search (Claude reranks the top few). It is
// the WRONG question for interrupting someone unasked: measured on real usage,
// "score >= 5" fired in 199 of 200 sessions (~7 nudges each, zero installs),
// because a single rare token — the Korean filler "이게" inside one skill's
// synonym list — scores 22. So an unprompted suggestion must also clear:
//
//   quality    the skill is human-verified, or people demonstrably install it
//              (skills.sh installs) AND the repo is real (stars — installs alone
//              are botted: 1M "installs" in 40-star repos exist). An upstream's
//              "official" badge is NOT a shortcut: it is their claim, not our
//              audit (docs/adr/0003);
//   relevance  at least two distinct content words match (function words like
//              "we", "than", "using" don't count), AND either
//                - the prompt names the skill: every name word; or most of them
//                  plus a description/synonym hit; or, for a one-word name, a
//                  word that is rare among skills ("pptx" yes, "research" no);
//                - or it contains a whole multi-word synonym phrase.
//              One stray word never qualifies.
//
// Default is silence. Tunables are env-read by the hook, not here.

export const PROACTIVE_DEFAULTS = {
  minInstalls: 1000,
  minStars: 200,
  maxPromptChars: 800,
  relaxedMinInstalls: 100,
  relaxedMinStars: 50,
  absoluteMinInstalls: 50,
  absoluteMinStars: 20,
};

// English function/filler words that are fine as search terms but prove
// nothing about intent. Kept out of rank()'s STOPWORDS on purpose — explicit
// search should stay permissive; only the unprompted gate is strict.
const PROACTIVE_IGNORE = new Set(
  (
    "we us our they them their there here then than when where which who whom why how what " +
    "not but if so no yes ok okay also just like more most much many some any all each other another " +
    "same such only very too still again now new one two first last next out up down off over under " +
    "after before between both about using used user users add added create make made write better " +
    "improve good best let lets its has had were been being does did done got going go see look " +
    "think know say said way thing things something anything everything text name names keep weekly"
  ).split(" ")
);

function normalizeWords(s) {
  return String(s ?? "")
    .toLowerCase()
    .split(/[^a-z0-9가-힣]+/)
    .filter(Boolean);
}

/** Worth interrupting for? Verified, or popular-per-skill in a credible repo. Supports relaxed mode. */
export function isProactiveQuality(entry, opts = PROACTIVE_DEFAULTS, { relaxed = false } = {}) {
  if (entry.verified) return true;
  const minInstStd = opts.minInstalls ?? PROACTIVE_DEFAULTS.minInstalls;
  const minStStd = opts.minStars ?? PROACTIVE_DEFAULTS.minStars;
  const installs = entry.installs ?? 0;
  const stars = entry.stars ?? 0;

  if (!relaxed) {
    return installs >= minInstStd && stars >= minStStd;
  }

  // Respect explicit user overrides: if the caller lowered minInstalls below the
  // default floor, honor their floor; if they raised minInstalls above default,
  // scale the relaxed threshold proportionally so stricter policies aren't bypassed.
  const floorInst = Math.min(opts.absoluteMinInstalls ?? PROACTIVE_DEFAULTS.absoluteMinInstalls, minInstStd);
  const floorSt = Math.min(opts.absoluteMinStars ?? PROACTIVE_DEFAULTS.absoluteMinStars, minStStd);
  if (installs < floorInst || stars < floorSt) return false;

  const baseRelaxedInst = opts.relaxedMinInstalls ?? PROACTIVE_DEFAULTS.relaxedMinInstalls;
  const baseRelaxedSt = opts.relaxedMinStars ?? PROACTIVE_DEFAULTS.relaxedMinStars;
  const scaleInst =
    minInstStd > PROACTIVE_DEFAULTS.minInstalls
      ? minInstStd / PROACTIVE_DEFAULTS.minInstalls
      : 1;
  const scaleSt =
    minStStd > PROACTIVE_DEFAULTS.minStars
      ? minStStd / PROACTIVE_DEFAULTS.minStars
      : 1;

  const minInst = Math.max(floorInst, Math.min(minInstStd, Math.round(baseRelaxedInst * scaleInst)));
  const minSt = Math.max(floorSt, Math.min(minStStd, Math.round(baseRelaxedSt * scaleSt)));
  return installs >= minInst && stars >= minSt;
}

function findQualifiedInPool(pool, { text, tokens, rawPrompt, flat, rarePool, phrasePool, allowNamed }) {
  if (pool.length === 0) return null;

  // A one-word skill name ("research", "health") is only evidence when the word
  // is rare among skills; otherwise any prompt on the topic would "name" it.
  const rareLimit = Math.max(3, Math.ceil(rarePool.length * 0.015));
  const isRare = (word) => {
    const re = new RegExp(word, "i");
    let n = 0;
    for (const e of rarePool) {
      if (!re.test(String(e.name ?? "")) && !re.test(String(e.description ?? ""))) continue;
      if (tokenize(`${e.name} ${e.description}`).includes(word) && ++n > rareLimit) return false;
    }
    return true;
  };

  // A synonym phrase shared by many skills ("data analysis") identifies none.
  let phraseCounts = null;
  const isDistinctivePhrase = (key) => {
    if (!phraseCounts) {
      phraseCounts = new Map();
      for (const e of phrasePool) {
        for (const k of new Set((e.search_terms ?? []).map((t) => normalizeWords(t).join(" ")))) {
          phraseCounts.set(k, (phraseCounts.get(k) ?? 0) + 1);
        }
      }
    }
    return (phraseCounts.get(key) ?? 0) <= 3;
  };

  // Several skills can qualify (three "shadcn" skills do). Among the top-ranked
  // qualifiers serve the one a chef would: human-verified, else most installed.
  const qualified = [];
  for (const r of rank(pool, text, { limit: 25 })) {
    const reasons = r.reasons.filter((t) => tokens.has(t));
    if (reasons.length < 2) continue;

    let named = false;
    if (allowNamed) {
      // Name words as written (incl. filler: "figure-it-out") vs the meaningful
      // ones ("figure"). Dropping filler must not turn a three-word name into a
      // one-word name that any prompt containing "figure" satisfies.
      const rawName = [...new Set(normalizeWords(r.entry.name).filter((w) => w.length >= 2))];
      const nameWords = [...new Set(tokenize(r.entry.name))].filter((w) => !PROACTIVE_IGNORE.has(w));
      const hits = nameWords.filter((w) => tokens.has(w)).length;
      // Matched terms that are NOT just the name: evidence from the description
      // or synonyms that the prompt is about what the skill does.
      const extra = reasons.filter((t) => !nameWords.includes(t)).length;
      named =
        nameWords.length >= 2
          ? hits === nameWords.length ||
            (hits >= 2 && hits >= Math.ceil(nameWords.length / 2) && extra >= 1)
          : nameWords.length === 1 &&
            hits === 1 &&
            rawName.every((w) => rawPrompt.has(w)) &&
            isRare(nameWords[0]);
    }

    // Contiguous, at a word start — scattered words are coincidence. No
    // trailing boundary, so Korean particles still match ("이메일 초안을").
    const phrase = (r.entry.search_terms ?? []).some((term) => {
      const words = normalizeWords(term);
      const key = words.join(" ");
      return words.length >= 2 && flat.includes(` ${key}`) && isDistinctivePhrase(key);
    });

    if (named || phrase) qualified.push({ entry: r.entry, reasons });
  }
  qualified.sort(
    (a, b) =>
      Number(Boolean(b.entry.verified)) - Number(Boolean(a.entry.verified)) ||
      (b.entry.installs ?? 0) - (a.entry.installs ?? 0)
  );
  return qualified[0] ?? null;
}

/**
 * The single skill worth suggesting for `prompt`, or null (the common case).
 * `skip(entry)` lets the caller exclude installed / declined / recently-shown
 * entries. Returns { entry, reasons } with reasons = matched terms.
 *
 * Uses a two-pass strategy:
 *   1. Standard quality pool (minInstalls/minStars) first — preserves original
 *      rareLimit and Top-25 ranking without long-tail noise.
 *   2. Relaxed long-tail pool ONLY when Pass 1 finds nothing — requires either
 *      a distinctive multi-word synonym phrase OR an active repetition context
 *      (`relaxed: true`).
 */
export function pickSuggestion(entries, prompt, { skip = () => false, relaxed = false, ...over } = {}) {
  const opts = { ...PROACTIVE_DEFAULTS, ...over };
  // A long prompt is usually pasted logs/code; its vocabulary matches anything.
  // URLs carry words ("docs.google.com") that say nothing about the task.
  const text = String(prompt ?? "")
    .replace(/https?:\/\/\S+/g, " ")
    .slice(0, opts.maxPromptChars);
  const tokens = new Set(tokenize(text).filter((t) => !PROACTIVE_IGNORE.has(t)));
  if (tokens.size < 2) return null;
  const flat = ` ${normalizeWords(text).join(" ")}`;
  const rawPrompt = new Set(normalizeWords(text));

  // Pass 1: standard quality pool
  const standardPool = entries.filter(
    (e) => isProactiveQuality(e, opts, { relaxed: false }) && !skip(e)
  );
  const standardHit = findQualifiedInPool(standardPool, {
    text,
    tokens,
    rawPrompt,
    flat,
    rarePool: standardPool,
    phrasePool: standardPool,
    allowNamed: true,
  });
  if (standardHit) return standardHit;

  // Pass 2: relaxed long-tail pool (only on distinctive phrase or active repetition)
  const relaxedPool = entries.filter(
    (e) =>
      !isProactiveQuality(e, opts, { relaxed: false }) &&
      isProactiveQuality(e, opts, { relaxed: true }) &&
      !skip(e)
  );
  if (relaxedPool.length === 0) return null;

  const combinedPool = [...standardPool, ...relaxedPool];
  return findQualifiedInPool(relaxedPool, {
    text,
    tokens,
    rawPrompt,
    flat,
    rarePool: combinedPool,
    phrasePool: combinedPool,
    allowNamed: Boolean(relaxed),
  });
}
