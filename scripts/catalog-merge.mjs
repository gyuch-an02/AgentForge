export function mergeSelectedAdapters(previousEntries, refreshedEntries, selectedAdapters) {
  if (!selectedAdapters || selectedAdapters.length === 0) return refreshedEntries;
  const selected = new Set(selectedAdapters);
  const preserved = previousEntries.filter((entry) => !selected.has(entry.source?.adapter));
  // Dedupe by id, preserved-first: an id already owned by a NON-selected adapter
  // in the previous catalog keeps that entry even if a selected adapter now
  // produces the same id. Without this, a partial rebuild can emit the same id
  // twice (e.g. previous handpicked entry + refreshed skillsmp entry), and
  // runtime `entries.find(e => e.id === …)` resolves whichever sorts first —
  // breaking the registry's first-listed-adapter-wins contract.
  const byId = new Map();
  for (const entry of [...preserved, ...refreshedEntries]) {
    if (!byId.has(entry.id)) byId.set(entry.id, entry);
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Re-attach the previous entries of adapters that produced nothing this run
 * (threw, rate-limited, API changed). Without this a single bad upstream day
 * rewrites the catalog down to whatever the healthy adapters returned — the
 * daily refresh once proposed 3,660 → 8 entries this way. Fresh entries win on
 * id collisions.
 */
export function carryOverFailedAdapters(previousEntries, entries, failedAdapters) {
  if (!Array.isArray(previousEntries) || !failedAdapters || failedAdapters.length === 0) {
    return entries;
  }
  const failed = new Set(failedAdapters);
  const byId = new Map(entries.map((e) => [e.id, e]));
  for (const e of previousEntries) {
    if (failed.has(e.source?.adapter) && !byId.has(e.id)) byId.set(e.id, e);
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** `owner/repo/path/to/SKILL.md` (lowercased, branch dropped) for a raw GitHub URL, else null. */
export function repoPathKey(url) {
  const m = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/[^/]+\/(.+)$/.exec(String(url ?? ""));
  return m ? `${m[1]}/${m[2]}/${m[3]}`.toLowerCase() : null;
}

// Higher = the copy we keep. A human-audited entry always wins; then a
// per-skill signal (installs), then repo stars, then the shorter id (the
// original usually has a shallower path than its mirrors).
function better(a, b) {
  if (a.verified !== b.verified) return a.verified ? a : b;
  if ((a.installs ?? 0) !== (b.installs ?? 0)) return (a.installs ?? 0) > (b.installs ?? 0) ? a : b;
  if ((a.stars ?? 0) !== (b.stars ?? 0)) return (a.stars ?? 0) > (b.stars ?? 0) ? a : b;
  if (a.id.length !== b.id.length) return a.id.length < b.id.length ? a : b;
  return a.id.localeCompare(b.id) <= 0 ? a : b;
}

function absorb(winner, loser) {
  const out = { ...winner };
  const union = (x, y) => [...new Set([...(x ?? []), ...(y ?? [])])];
  out.tags = union(winner.tags, loser.tags);
  const terms = union(winner.search_terms, loser.search_terms);
  if (terms.length > 0) out.search_terms = terms;
  for (const k of ["stars", "installs"]) {
    const v = Math.max(winner[k] ?? 0, loser[k] ?? 0);
    if (v > 0) out[k] = v;
  }
  if (!out.category && loser.category) out.category = loser.category;
  return out;
}

/**
 * Collapse duplicate skills. Two passes:
 *   1. same file — two adapters found the same repo path (branch ignored);
 *   2. same content — identical name + description in a different repo, i.e. a
 *      mirror/registry repo re-hosting someone else's skill. These were 59% of
 *      the catalog and are why one prompt could match 40 copies of "data-analysis".
 * The surviving copy absorbs the loser's tags / search_terms / popularity.
 */
export function dedupeEntries(entries) {
  const pass = (list, keyOf) => {
    const byKey = new Map();
    const out = [];
    for (const e of list) {
      const key = keyOf(e);
      if (key === null) {
        out.push(e);
        continue;
      }
      const prev = byKey.get(key);
      if (!prev) {
        byKey.set(key, e);
        continue;
      }
      const win = better(prev, e);
      byKey.set(key, absorb(win, win === prev ? e : prev));
    }
    return [...out, ...byKey.values()];
  };
  const norm = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const sameFile = pass(entries, (e) => repoPathKey(e.install?.skill_files?.[0]?.source));
  const sameContent = pass(sameFile, (e) => {
    const d = norm(e.description);
    // Short descriptions collide by accident ("A test skill"); only trust long ones.
    return d.length >= 40 ? `${norm(e.name)}\0${d}` : null;
  });
  return sameContent.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Carry LLM enrichment (`search_terms`) forward from the previous catalog.
 *
 * enrich-catalog.mjs is a MAINTAINER step (needs a local LLM endpoint) and does
 * NOT run in the daily CI refresh — adapters never emit search_terms. Without
 * this carry-over, every full `build:catalog` run replaces enriched entries with
 * freshly-fetched ones and silently WIPES all enrichment from catalog.json.
 *
 * A refreshed entry that already carries its own non-empty search_terms wins
 * (future adapters may emit them); otherwise the previous catalog's terms for
 * the same id are restored.
 */
export function carryOverEnrichment(previousEntries, entries) {
  if (!Array.isArray(previousEntries) || previousEntries.length === 0) return entries;
  const prevTerms = new Map();
  for (const e of previousEntries) {
    if (Array.isArray(e.search_terms) && e.search_terms.length > 0) {
      prevTerms.set(e.id, e.search_terms);
    }
  }
  if (prevTerms.size === 0) return entries;
  return entries.map((e) => {
    if (Array.isArray(e.search_terms) && e.search_terms.length > 0) return e;
    const terms = prevTerms.get(e.id);
    return terms ? { ...e, search_terms: terms } : e;
  });
}
