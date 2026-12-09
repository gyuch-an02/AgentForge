#!/usr/bin/env node
// Federate all adapters → catalog.json at the repo root.
// Run by CI daily (catalog-refresh.yml) and by maintainers locally.
//
//   node scripts/build-catalog.mjs           # fast: no URL probing
//   node scripts/build-catalog.mjs --probe   # also HEAD-checks skill_files URLs
//   node scripts/build-catalog.mjs --adapter handpicked
//   node scripts/build-catalog.mjs --allow-shrink   # accept a >30% drop (deliberate prune)
//
// Self-defence (the catalog once froze for six months behind a green workflow):
//   - previous entries a run did not return are KEPT (a run is a sample, not a
//     census) until their URL dies or they go unseen for a year — so an adapter
//     that fails or returns nothing loses nothing;
//   - the names of failed adapters go to $GITHUB_OUTPUT (`failed`) so the
//     workflow can turn red AFTER still publishing what the healthy ones found;
//   - a result more than 30% smaller than the previous catalog is refused.

import { readFile, writeFile } from "node:fs/promises";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCatalogArgs } from "./catalog-options.mjs";
import {
  mergeSelectedAdapters,
  carryOverEnrichment,
  retainPrevious,
  dedupeEntries,
  dropBlockedRepos,
  repoPathKey,
  stripSeedQueryTerms,
} from "./catalog-merge.mjs";
import { loadDotEnv } from "./enrich-catalog.mjs";
import { applyWhenCache } from "./when-cache.mjs";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

// Load .env (gitignored) so a maintainer can keep CLAUDE_OMAKASE_SKILLSMP_TOKEN
// / GITHUB_TOKEN there and have adapters pick them up — they read process.env.
// Real env vars win. (CI passes tokens as real env, so this is a no-op there.)
const envPath = join(repoRoot, ".env");
if (existsSync(envPath)) {
  for (const [k, v] of Object.entries(loadDotEnv(readFileSync(envPath, "utf8")))) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

const { probe, adapterNames, allowShrink } = parseCatalogArgs(process.argv.slice(2));
const MAX_SHRINK = 0.3;
// See retainPrevious(): a run is a sample, so unseen entries stay for a year.
const RETAIN_MS = 365 * 24 * 60 * 60 * 1000;
// Adapters whose result is an arbitrary slice of a huge space; their unseen
// entries are NOT retained (the catalog would grow without bound).
const ROLLING_SAMPLE_ADAPTERS = ["github-skills"];

// Build the TS first so we can import adapter logic from dist/.
const { fetchAllDetailed } = await import(join(repoRoot, "dist", "adapters", "index.js"));
const { INTENT_SEEDS } = await import(join(repoRoot, "dist", "adapters", "skillsmp.js"));

if (adapterNames.length > 0) {
  console.log(`Fetching from selected adapter(s): ${adapterNames.join(", ")} …`);
} else {
  console.log("Fetching from all adapters …");
}
let refreshedEntries;
let failedAdapters;
try {
  ({ entries: refreshedEntries, failed: failedAdapters } = await fetchAllDetailed(adapterNames));
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exit(1);
}
const outPath = join(repoRoot, "catalog.json");
const previous = await readPreviousCatalog(outPath);
const previousEntries = Array.isArray(previous?.entries) ? previous.entries : null;
const merged =
  adapterNames.length > 0 && previousEntries
    ? mergeSelectedAdapters(previousEntries, refreshedEntries, adapterNames)
    : refreshedEntries;
// Adapters never emit search_terms (LLM enrichment is a separate maintainer
// step) — restore the previous catalog's terms so a refresh can't wipe them.
const withCarried = retainPrevious(previousEntries, merged, {
  failed: failedAdapters,
  rolling: ROLLING_SAMPLE_ADAPTERS,
  maxAgeMs: RETAIN_MS,
});
console.log(
  `Fetched ${merged.length} entries; retained ${withCarried.length - merged.length} previous entries not returned this run.`
);
if (failedAdapters.length > 0) {
  console.error(
    `\n⚠️  adapter(s) produced nothing: ${failedAdapters.join(", ")} — their previous entries were kept.`
  );
}
// The previous (published) catalog may still hold seed-query-only terms from the
// old skillsmp adapter; carrying them forward would bring the pollution back.
const enriched = stripSeedQueryTerms(carryOverEnrichment(previousEntries, withCarried), INTENT_SEEDS);
// Re-apply cached "when would you use this" lines (free; keyed by a hash of the entry
// text, so a changed description loses its stale line). See scripts/generate-when.mjs.
const whenCachePath = join(repoRoot, "scripts", "when-cache.json");
const whenCache = existsSync(whenCachePath) ? JSON.parse(readFileSync(whenCachePath, "utf8")) : {};
const withWhen = applyWhenCache(enriched, whenCache);
const starred = await fillRepoStars(withWhen);
const deduped = dedupeEntries(starred, new Set((previousEntries ?? []).map((e) => e.id)));
console.log(`Deduped mirrors/duplicates: ${starred.length} → ${deduped.length}`);
const blockedRepos = JSON.parse(await readFile(new URL("./blocked-repos.json", import.meta.url), "utf8")).repos;
const entries = dropBlockedRepos(deduped, blockedRepos);
console.log(`Dropped blocked repos: ${deduped.length} → ${entries.length}`);

let finalEntries = entries;
if (probe) {
  console.log(`\nProbing skill_files URLs (${entries.length} entries) …`);
  finalEntries = await probeEntries(entries);
}

if (
  previousEntries &&
  !allowShrink &&
  finalEntries.length < previousEntries.length * (1 - MAX_SHRINK)
) {
  console.error(
    `\nRefusing to write: catalog would shrink ${previousEntries.length} → ${finalEntries.length} ` +
      `(more than ${MAX_SHRINK * 100}%). This almost always means upstream breakage, not a real change. ` +
      `Pass --allow-shrink if the drop is deliberate.`
  );
  reportToActions(failedAdapters, previousEntries.length);
  process.exit(2);
}

const previousGeneratedAtValid = typeof previous?.generated_at === "string";
const entriesChanged =
  !previous ||
  previous?.version !== 1 ||
  !previousEntries ||
  !previousGeneratedAtValid ||
  JSON.stringify(stableEntries(previousEntries)) !==
    JSON.stringify(stableEntries(finalEntries));
const catalogEntries = entriesChanged ? finalEntries : previousEntries;

const catalog = {
  version: 1,
  generated_at: entriesChanged ? new Date().toISOString() : previous.generated_at,
  entries: catalogEntries,
};

await writeFile(outPath, JSON.stringify(catalog, null, 2) + "\n");

if (entriesChanged) {
  console.log(`Wrote ${finalEntries.length} entries to ${outPath}`);
} else {
  console.log(
    `Catalog entries unchanged; preserved generated_at and wrote ${finalEntries.length} entries to ${outPath}`
  );
}

reportToActions(failedAdapters, finalEntries.length);

// ---------------------------------------------------------------------------

// Step outputs for catalog-refresh.yml. No-op outside GitHub Actions.
function reportToActions(failed, count) {
  const out = process.env.GITHUB_OUTPUT;
  if (!out) return;
  appendFileSync(out, `failed=${failed.join(",")}\ncount=${count}\n`);
}

// Fill `stars` for entries that lack it (github-skills and skills-sh don't
// report any) with ONE batched GraphQL query per 100 repos. Stars are a
// repo-level signal, but paired with installs they are what exposes botted
// leaderboard entries (1M "installs" in a 40-star repo). Best-effort: no
// token or a failed query leaves entries untouched.
async function fillRepoStars(entries) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return entries;
  const repoOf = (e) => {
    const key = repoPathKey(e.install?.skill_files?.[0]?.source);
    return key ? key.split("/").slice(0, 2).join("/") : null;
  };
  const repos = [
    ...new Set(entries.filter((e) => typeof e.stars !== "number").map(repoOf).filter(Boolean)),
  ];
  if (repos.length === 0) return entries;
  const stars = new Map();
  for (let i = 0; i < repos.length; i += 100) {
    const chunk = repos.slice(i, i + 100);
    const query =
      "{" +
      chunk
        .map((r, j) => {
          const [owner, name] = r.split("/");
          return `r${j}:repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){stargazerCount}`;
        })
        .join(" ") +
      "}";
    try {
      const res = await fetch("https://api.github.com/graphql", {
        method: "POST",
        signal: AbortSignal.timeout(30_000),
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "User-Agent": "claude-omakase-build",
        },
        body: JSON.stringify({ query }),
      });
      // A missing repo makes GraphQL return 200 with `errors` AND partial data.
      const data = (await res.json())?.data ?? {};
      chunk.forEach((r, j) => {
        const n = data[`r${j}`]?.stargazerCount;
        if (typeof n === "number") stars.set(r, n);
      });
    } catch (e) {
      console.error(`stars: batch ${i / 100} failed: ${e.message}`);
    }
  }
  console.log(`Filled repo stars for ${stars.size}/${repos.length} repos`);
  return entries.map((e) => {
    if (typeof e.stars === "number") return e;
    const n = stars.get(repoOf(e));
    return typeof n === "number" ? { ...e, stars: n } : e;
  });
}

// Only a definitive "not there" prunes an entry.
function isGone(status) {
  return status === 404 || status === 410;
}

async function probeEntries(entries) {
  // Probe EVERY skill_file, not just the first — a skill whose SKILL.md resolves
  // but whose later assets 404 is still broken at install time. Flatten to one
  // probe per (entry, file).
  const targets = [];
  for (const e of entries) {
    for (const f of e.install?.skill_files ?? []) {
      if (f?.source) targets.push({ id: e.id, url: f.source, target: f.target });
    }
  }
  const withUrls = new Set(targets.map((t) => t.id));
  console.log(
    `  ${withUrls.size} entries / ${targets.length} skill_files to probe`
  );

  const CONCURRENCY = 20;
  let ok = 0;
  let dead = 0;
  let unknown = 0;
  const deadList = [];

  for (let i = 0; i < targets.length; i += CONCURRENCY) {
    const chunk = targets.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async ({ id, url, target }) => {
        try {
          const res = await fetch(url, {
            method: "HEAD",
            signal: AbortSignal.timeout(6000),
            headers: { "User-Agent": "claude-omakase-probe" },
          });
          if (res.ok) {
            ok++;
          } else if (isGone(res.status)) {
            dead++;
            deadList.push({ id, url, target, status: res.status });
          } else {
            // 429 / 5xx say nothing about the file: raw.githubusercontent.com
            // rate-limits bursts (one run pruned 58 live microsoft/vscode skills
            // on 429). Keep the entry; a real removal shows up as 404 later.
            unknown++;
          }
        } catch {
          unknown++;
        }
      })
    );
  }

  const deadEntries = new Set(deadList.map((d) => d.id));
  console.log(`\nHealth report:`);
  console.log(`  ✅ reachable files: ${ok}`);
  console.log(`  ❌ dead files (404/410): ${dead}`);
  console.log(`  ❔ not checked (rate limit, 5xx, network) — kept: ${unknown}`);
  if (deadEntries.size > 0) {
    console.log(`  ⚠️  ${deadEntries.size} entr${deadEntries.size === 1 ? "y has" : "ies have"} at least one dead file`);
    console.log(`\nDead files (first 20):`);
    for (const d of deadList.slice(0, 20)) {
      console.log(`  ${d.id} [${d.target}]: ${d.status} — ${d.url}`);
    }
  }

  // Drop entries with any dead skill_file. An entry that declares skill_files but
  // can't fetch one of them is uninstallable — keeping it only pollutes search
  // and 404s at install time. Entries WITHOUT skill_files are kept (they install
  // a SKILL.md stub, which is a valid, intentional state).
  const survivors = entries.filter((e) => !deadEntries.has(e.id));
  console.log(
    `\nPruned ${deadEntries.size} uninstallable entr${
      deadEntries.size === 1 ? "y" : "ies"
    }: ${entries.length} → ${survivors.length}`
  );
  return survivors;
}

async function readPreviousCatalog(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

function stableEntries(entries) {
  return entries.map((entry) => {
    if (!entry.source?.fetched_at) return entry;
    return {
      ...entry,
      source: { ...entry.source, fetched_at: undefined },
    };
  });
}
