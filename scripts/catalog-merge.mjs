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
 * Keep previous entries that this run did not return.
 *
 * A federation run is a SAMPLE of each upstream (bounded pages, quotas, rate
 * limits), not a census — two healthy runs return different sets. Replacing the
 * catalog with "whatever came back today" churned ~95% of entries between
 * builds, discarding their LLM search_terms and breaking installed ids. It is
 * also what let one bad upstream day propose 3,660 → 8 entries.
 *
 * So an entry stays until there is a reason to drop it:
 *   - its URL dies (the --probe pass prunes it), or
 *   - it has not been re-seen for `maxAgeMs` (source.fetched_at), or
 *   - it is from `handpicked` (the overlay is authoritative: removed means removed), or
 *   - its adapter is a rolling sample (`rolling`: e.g. GitHub code search returns
 *     an arbitrary slice of millions of files — retaining those would grow the
 *     catalog without bound). A rolling adapter's entries ARE kept when the
 *     adapter failed this run, so a 429 doesn't delete its whole contribution.
 * Fresh entries win on id collisions.
 */
export function retainPrevious(
  previousEntries,
  entries,
  { failed = [], rolling = [], maxAgeMs = Infinity, now = Date.now() } = {}
) {
  if (!Array.isArray(previousEntries) || previousEntries.length === 0) return entries;
  const failedSet = new Set(failed);
  const rollingSet = new Set(rolling);
  const byId = new Map(entries.map((e) => [e.id, e]));
  for (const e of previousEntries) {
    if (byId.has(e.id)) continue;
    const adapter = e.source?.adapter;
    if (adapter === "handpicked") continue;
    if (rollingSet.has(adapter) && !failedSet.has(adapter)) continue;
    const seen = Date.parse(e.source?.fetched_at ?? "");
    if (Number.isFinite(seen) && now - seen > maxAgeMs) continue;
    byId.set(e.id, e);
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

const repoOf = (e) => repoPathKey(e.install?.skill_files?.[0]?.source)?.split("/").slice(0, 2).join("/") ?? null;

function absorb(winner, loser, previousIds) {
  const out = { ...winner };
  const sameRepo = repoOf(winner) !== null && repoOf(winner) === repoOf(loser);
  // Receipts and the "never recommend" list are keyed by id. When the copy we
  // keep is new but the copy it replaces is one users may already have, keep
  // serving it under the id they know — but ONLY for the same repo. Across
  // repos (a mirror vs its original) that put one repo's code under another
  // repo's id: "eigent-ai-…-pdf" installed Anthropic's pdf skill, and
  // "figma-mcp-server-guide-…" ids fetched from opencode. (Verified ids are
  // never rewritten.)
  if (sameRepo && !winner.verified && previousIds?.has(loser.id) && !previousIds.has(winner.id)) {
    out.id = loser.id;
  }
  const union = (x, y) => [...new Set([...(x ?? []), ...(y ?? [])])];
  out.tags = union(winner.tags, loser.tags);
  const terms = union(winner.search_terms, loser.search_terms);
  if (terms.length > 0) out.search_terms = terms;
  // installs are per-skill: a mirror's installs are installs of this skill.
  // stars are per-repo: never paint another repo's stars onto the winner.
  const installs = Math.max(winner.installs ?? 0, loser.installs ?? 0);
  if (installs > 0) out.installs = installs;
  if (sameRepo && (loser.stars ?? 0) > (winner.stars ?? 0)) out.stars = loser.stars;
  if (!out.category && loser.category) out.category = loser.category;
  return out;
}

/**
 * Collapse duplicate skills. Two passes:
 *   1. same file — two adapters found the same repo path (branch ignored);
 *   2. same content — identical name + description in a different repo, i.e. a
 *      mirror/registry repo re-hosting someone else's skill. These were 59% of
 *      the catalog and are why one prompt could match 40 copies of "data-analysis".
 * The surviving copy absorbs the loser's tags / search_terms / popularity, and
 * — given `previousIds` (ids in the last published catalog) — its id, when only
 * the loser's id was already published.
 */
export function dedupeEntries(entries, previousIds) {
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
      byKey.set(key, absorb(win, win === prev ? e : prev, previousIds));
    }
    return [...out, ...byKey.values()];
  };
  const norm = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const normAlnum = (s) =>
    String(s ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9가-힣\u4e00-\u9fff]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const wordSet = (s) => new Set(normAlnum(s).split(" ").filter((w) => w.length >= 2));
  const jaccard = (a, b) => {
    if (a.size === 0 || b.size === 0) return 0;
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    return inter / (a.size + b.size - inter);
  };

  const sameFile = pass(entries, (e) => repoPathKey(e.install?.skill_files?.[0]?.source));
  const sameContent = pass(sameFile, (e) => {
    const d = normAlnum(e.description);
    // Short descriptions collide by accident ("A test skill"); only trust long ones.
    return d.length >= 40 ? `${norm(e.name)}\0${d}` : null;
  });

  // Third pass: near-duplicate descriptions within the same skill name (e.g.
  // mirrors/forks that only tweak punctuation, version tags, or 1-2 words).
  // Kept conservative (Jaccard >= 0.85 over >= 8 tokens) so genuinely distinct
  // repo-specific skills sharing a generic name are not collapsed.
  const byName = new Map();
  for (const e of sameContent) {
    const n = norm(e.name);
    if (!byName.has(n)) byName.set(n, []);
    byName.get(n).push(e);
  }
  const nearDeduped = [];
  for (const group of byName.values()) {
    if (group.length < 2) {
      nearDeduped.push(...group);
      continue;
    }
    const clusters = [];
    for (const e of group) {
      const desc = normAlnum(e.description);
      const words = desc.length >= 40 ? wordSet(desc) : null;
      let merged = false;
      if (words && words.size >= 8) {
        for (const c of clusters) {
          if (c.words && c.words.size >= 8 && jaccard(words, c.words) >= 0.85) {
            const win = better(c.entry, e);
            c.entry = absorb(win, win === c.entry ? e : c.entry, previousIds);
            c.words = wordSet(c.entry.description);
            merged = true;
            break;
          }
        }
      }
      if (!merged) clusters.push({ entry: e, words });
    }
    for (const c of clusters) nearDeduped.push(c.entry);
  }

  return nearDeduped.sort((a, b) => a.id.localeCompare(b.id));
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

/**
 * Remove `search_terms` that are nothing but skillsmp seed queries.
 *
 * The skillsmp adapter used to store the query a hit came back under
 * ("file management" for the docx skill) as the entry's only search term. That is
 * a property of the marketplace's fuzzy ranking, not of the skill, and it also
 * kept enrich-catalog (which fills EMPTY terms only) from ever covering the entry.
 * An entry whose terms are ALL seed queries was never enriched, so its terms go;
 * an enriched entry that happens to contain a seed word among its own terms stays.
 * The next enrich run then fills the emptied entries.
 */
export function stripSeedQueryTerms(entries, seedQueries) {
  const seeds = new Set([...seedQueries].map((q) => String(q).toLowerCase()));
  return entries.map((e) => {
    const terms = e.search_terms;
    if (!Array.isArray(terms) || terms.length === 0) return e;
    if (!terms.every((t) => seeds.has(String(t).toLowerCase()))) return e;
    const rest = { ...e };
    delete rest.search_terms;
    return rest;
  });
}

/**
 * Drop every entry whose skill files come from a blocked repo or repo path
 * (handpicked/blocked-repos.json: "owner/repo" or "owner/repo/sub/dir"):
 * leaked vendor prompts, scanner test fixtures, …
 */
export function dropBlockedRepos(entries, blocked) {
  const prefixes = (blocked ?? []).map((r) => String(r).toLowerCase().replace(/\/+$/, ""));
  if (prefixes.length === 0) return entries;
  return entries.filter((e) => {
    const key = repoPathKey(e.install?.skill_files?.[0]?.source);
    return !(key && prefixes.some((p) => key === p || key.startsWith(p + "/")));
  });
}
