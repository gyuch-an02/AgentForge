// Catalog loader. Strategy:
//   1. A cached copy under ~/.cache/claude-omakase/catalog.json newer than the
//      TTL → use it (so a remote is fetched at most once per TTL, not per call).
//   2. Else if CLAUDE_OMAKASE_CATALOG_URL is set → fetch it and cache it. The
//      shipped server defaults this to DEFAULT_CATALOG_URL (catalog.json on
//      the repo's `catalog` branch), which is how the daily refresh reaches
//      users without an npm release or a reinstall. "off" disables it.
//   3. Else (or if the fetch fails) the newer of the stale cache and the
//      catalog.json bundled in the npm package.
//   4. Else fail loud with an EMPTY catalog. A live adapter run is only an
//      explicit opt-in via OMAKASE_ALLOW_LIVE_FETCH=1 (never silent).
//
// This is still "serve a pre-built, CI-gated catalog" — never a live scrape of
// upstream sources from the user's machine.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bundledCatalogPath, omakaseCacheDir } from "../paths.js";
import { sanitizeCatalog } from "./sanitize.js";
import type { Catalog } from "../types.js";

const TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

export const DEFAULT_CATALOG_URL =
  "https://raw.githubusercontent.com/gyuch-an02/claude-omakase/catalog/catalog.json";

function remoteUrl(): string | null {
  const v = process.env["CLAUDE_OMAKASE_CATALOG_URL"]?.trim();
  return v && v.toLowerCase() !== "off" ? v : null;
}

const cachePath = () => join(omakaseCacheDir(), "catalog.json");

// In-memory cache for the parsed & sanitized catalog keyed by (path, mtimeMs, size).
// Avoids re-reading and JSON.parse-ing the ~8 MB catalog.json on every MCP tool call
// while automatically invalidating whenever the file changes on disk or env switches.
let memCache: { path: string; mtimeMs: number; size: number; catalog: Catalog } | null = null;

// Public loader: always returns a sanitized catalog so scraped-tag pollution
// (HTML fragments, markup punctuation) never reaches search/recommend.
export async function load(): Promise<Catalog> {
  return loadRaw();
}

async function loadRaw(): Promise<Catalog> {
  const cached = readFreshCache();
  if (cached) return cached;

  const remote = remoteUrl();
  if (remote) {
    try {
      return await loadRemote(remote);
    } catch (e) {
      console.error(
        `catalog: remote fetch failed, falling back to local catalog: ${(e as Error).message}`
      );
    }
  }

  const bundled = readBundled();
  // Offline with an expired cache: a previously fetched catalog may be newer
  // than the one bundled at publish time (or older, right after an upgrade).
  const stale = remote && existsSync(cachePath()) ? readCatalogFile(cachePath()) : null;
  if (stale && (!bundled || String(stale.generated_at) > String(bundled.generated_at))) {
    return stale;
  }
  if (bundled) {
    // Refresh the XDG cache copy from the bundled catalog. The proactive hooks
    // (hooks/_shared.mjs catalogPath) read ONLY the cache copy or a path
    // relative to their own install dir — they can't see this package's
    // bundled file. Best-effort: serving the catalog never fails over a cache
    // write.
    try {
      // After a failed remote fetch, write it already-expired so the remote is
      // retried on the next call instead of being masked for a whole TTL.
      await writeCache(bundled, { expired: Boolean(remote) });
    } catch (e) {
      console.error(`catalog: could not refresh cache copy for hooks: ${(e as Error).message}`);
    }
    return bundled;
  }

  // No remote, no fresh cache, no bundled catalog. By design the serving path
  // does NOT fetch sources live (see claude-omakase/CLAUDE.md) — federation is a
  // build-time, human-reviewed step. So we fail LOUD with an empty catalog rather
  // than silently turning the stdio server into a slow live web scraper.
  //
  // The live adapter run is kept only as an explicit, opt-in escape hatch behind
  // OMAKASE_ALLOW_LIVE_FETCH (e.g. local dev before the first `build:catalog`).
  if (process.env["OMAKASE_ALLOW_LIVE_FETCH"] !== "1") {
    console.error(
      "catalog: no remote, no fresh cache, and no bundled catalog.json found. " +
        "Serving an EMPTY catalog. Run `npm run build:catalog` (or ship catalog.json) " +
        "to populate it. To allow a one-off live federation instead, set " +
        "OMAKASE_ALLOW_LIVE_FETCH=1 (slow; bypasses the human catalog review gate)."
    );
    return { version: 1, generated_at: new Date().toISOString(), entries: [] };
  }

  console.error(
    "catalog: OMAKASE_ALLOW_LIVE_FETCH=1 — running a live federation as a fallback. " +
      "This is slow and bypasses the human catalog review gate; prefer a built catalog.json."
  );
  const { fetchAll } = await import("../adapters/index.js");
  const entries = await fetchAll();
  const catalog: Catalog = {
    version: 1,
    generated_at: new Date().toISOString(),
    entries,
  };
  await writeCache(catalog);
  return sanitizeCatalog(catalog);
}

async function loadRemote(url: string): Promise<Catalog> {
  // Timeout so a hung remote can't stall the serving path — the loader's catch
  // logs and falls through to the cached/bundled catalog instead.
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`catalog fetch ${url}: ${res.status}`);
  const catalog = normalizeCatalog((await res.json()) as unknown);
  if (!catalog) {
    // Throw (not silently accept) so loadRaw's catch logs it and falls through
    // to the cached/bundled catalog instead of serving an empty one.
    throw new Error(`catalog fetch ${url}: response is not a valid catalog`);
  }
  // An empty or gutted remote would otherwise be cached and served for a whole
  // TTL. The publish step refuses <500 entries; mirror that guard here.
  const bundledCount = readBundled()?.entries.length ?? 0;
  if (catalog.entries.length === 0 || catalog.entries.length < bundledCount / 2) {
    throw new Error(
      `catalog fetch ${url}: only ${catalog.entries.length} valid entries (bundled has ${bundledCount}); refusing`
    );
  }
  await writeCache(catalog);
  return sanitizeCatalog(catalog);
}

function readFreshCache(): Catalog | null {
  const path = cachePath();
  if (!existsSync(path)) return null;
  const st = statSync(path);
  const age = Date.now() - st.mtimeMs;
  if (age > TTL_MS) return null;
  return readCatalogFile(path, st);
}

function readBundled(): Catalog | null {
  const path = bundledCatalogPath();
  if (!existsSync(path)) return null;
  return readCatalogFile(path);
}

// Parse a catalog file, returning null on bad JSON OR a structurally invalid
// catalog (e.g. missing `entries`). Returning null lets the loader fall through
// to the next source rather than crash downstream on `entries.map`.
function readCatalogFile(path: string, preStat?: { mtimeMs: number; size: number }): Catalog | null {
  try {
    const st = preStat ?? statSync(path);
    if (
      memCache &&
      memCache.path === path &&
      memCache.mtimeMs === st.mtimeMs &&
      memCache.size === st.size
    ) {
      return memCache.catalog;
    }
    const normalized = normalizeCatalog(JSON.parse(readFileSync(path, "utf8")) as unknown);
    if (!normalized) return null;
    const sanitized = sanitizeCatalog(normalized);
    memCache = { path, mtimeMs: st.mtimeMs, size: st.size, catalog: sanitized };
    return sanitized;
  } catch {
    return null;
  }
}

function isCatalogShape(x: unknown): x is Catalog {
  return typeof x === "object" && x !== null && Array.isArray((x as { entries?: unknown }).entries);
}

// Drop entries that aren't even entry-shaped: one `null` used to crash every
// catalog tool ("Cannot read properties of null (reading 'tags')").
function normalizeCatalog(x: unknown): Catalog | null {
  if (!isCatalogShape(x)) return null;
  const entries = x.entries.filter(
    (e: unknown) =>
      typeof e === "object" &&
      e !== null &&
      typeof (e as { id?: unknown }).id === "string" &&
      typeof (e as { name?: unknown }).name === "string"
  );
  return { ...x, entries };
}

async function writeCache(catalog: Catalog, opts: { expired?: boolean } = {}): Promise<void> {
  const dir = omakaseCacheDir();
  mkdirSync(dir, { recursive: true });
  const finalPath = cachePath();
  const tmpPath = join(
    dir,
    `.catalog.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  );
  try {
    await writeFile(tmpPath, JSON.stringify(catalog, null, 2) + "\n", "utf8");
    renameSync(tmpPath, finalPath);
    memCache = null;
    if (opts.expired) {
      const old = new Date(Date.now() - TTL_MS - 1000);
      utimesSync(finalPath, old, old);
    }
  } catch (e) {
    rmSync(tmpPath, { force: true });
    throw e;
  }
}
