#!/usr/bin/env node
/**
 * Catalog health report — measures supply-chain freshness, adapter concentration,
 * EN/KO enrichment coverage, proactive-eligible funnel, and optional live URL
 * sample installability.
 *
 * Usage:
 *   node scripts/catalog-health.mjs                   # human-readable summary
 *   node scripts/catalog-health.mjs --json            # machine-readable JSON
 *   node scripts/catalog-health.mjs --probe-sample 20 # HTTP-check 20 sampled entries
 *   node scripts/catalog-health.mjs --catalog path/to/catalog.json
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isProactiveQuality, PROACTIVE_DEFAULTS } from "../hooks/retrieval.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;
const HANGUL_RE = /[가-힣]/;

function pct(part, total) {
  if (!total) return 0;
  return Math.round((part / total) * 1000) / 10;
}

/**
 * Pure offline health computation over a parsed catalog object.
 */
export function computeCatalogHealth(catalog, { now = Date.now() } = {}) {
  const entries = Array.isArray(catalog?.entries) ? catalog.entries : [];
  const total = entries.length;

  let verified = 0;
  let proactiveStandard = 0;
  let proactiveRelaxed = 0;
  let withSearchTerms = 0;
  let withKoreanTerms = 0;
  let proactiveWithKorean = 0;
  let stale30dTotal = 0;
  let stale90dTotal = 0;

  const adapterMap = new Map();

  for (const e of entries) {
    if (e.verified) verified++;
    const isStd = isProactiveQuality(e, PROACTIVE_DEFAULTS, { relaxed: false });
    const isRel = isProactiveQuality(e, PROACTIVE_DEFAULTS, { relaxed: true });
    if (isStd) proactiveStandard++;
    if (isRel) proactiveRelaxed++;

    const terms = Array.isArray(e.search_terms) ? e.search_terms : [];
    if (terms.length > 0) withSearchTerms++;
    const hasKo = terms.some((t) => HANGUL_RE.test(String(t)));
    if (hasKo) {
      withKoreanTerms++;
      if (isStd) proactiveWithKorean++;
    }

    const adapter = String(e.source?.adapter || "unknown");
    let bucket = adapterMap.get(adapter);
    if (!bucket) {
      bucket = {
        adapter,
        count: 0,
        latest_fetched_ms: 0,
        stale_30d: 0,
        stale_90d: 0,
      };
      adapterMap.set(adapter, bucket);
    }
    bucket.count++;

    const fetchedMs = Date.parse(e.source?.fetched_at ?? "");
    if (Number.isFinite(fetchedMs)) {
      if (fetchedMs > bucket.latest_fetched_ms) bucket.latest_fetched_ms = fetchedMs;
      const ageMs = now - fetchedMs;
      if (ageMs > 30 * DAY_MS) {
        bucket.stale_30d++;
        stale30dTotal++;
      }
      if (ageMs > 90 * DAY_MS) {
        bucket.stale_90d++;
        stale90dTotal++;
      }
    }
  }

  const byAdapter = [...adapterMap.values()]
    .sort((a, b) => b.count - a.count || a.adapter.localeCompare(b.adapter))
    .map((b) => ({
      adapter: b.adapter,
      count: b.count,
      share_pct: pct(b.count, total),
      latest_fetched_at: b.latest_fetched_ms ? new Date(b.latest_fetched_ms).toISOString() : null,
      stale_30d: b.stale_30d,
      stale_30d_pct: pct(b.stale_30d, b.count),
      stale_90d: b.stale_90d,
    }));

  return {
    generated_at: catalog?.generated_at ?? null,
    measured_at: new Date(now).toISOString(),
    totals: {
      searchable: total,
      verified,
      proactive_standard: proactiveStandard,
      proactive_standard_pct: pct(proactiveStandard, total),
      proactive_relaxed: proactiveRelaxed,
      proactive_relaxed_pct: pct(proactiveRelaxed, total),
    },
    freshness: {
      stale_30d: stale30dTotal,
      stale_30d_pct: pct(stale30dTotal, total),
      stale_90d: stale90dTotal,
      stale_90d_pct: pct(stale90dTotal, total),
    },
    enrichment: {
      with_search_terms: withSearchTerms,
      with_search_terms_pct: pct(withSearchTerms, total),
      with_korean_terms: withKoreanTerms,
      with_korean_terms_pct: pct(withKoreanTerms, total),
      proactive_with_korean: proactiveWithKorean,
      proactive_with_korean_pct: pct(proactiveWithKorean, proactiveStandard),
    },
    by_adapter: byAdapter,
  };
}

/**
 * Deterministically sample N entries (stratified: verified + top proactive +
 * evenly spaced across remaining entries) and probe their primary SKILL.md URL.
 */
export async function probeSampleInstallability(entries, sampleSize, fetchImpl = globalThis.fetch) {
  const n = Math.max(0, Math.min(sampleSize, entries.length));
  if (n === 0) return null;

  const picked = [];
  const seen = new Set();
  const add = (e) => {
    if (!e || seen.has(e.id) || picked.length >= n) return;
    seen.add(e.id);
    picked.push(e);
  };

  for (const e of entries.filter((x) => x.verified)) add(e);
  const step = Math.max(1, Math.floor(entries.length / Math.max(1, n - picked.length)));
  for (let i = 0; i < entries.length && picked.length < n; i += step) {
    add(entries[i]);
  }

  let ok = 0;
  const failures = [];
  for (const e of picked) {
    const url = e.install?.skill_files?.[0]?.source;
    if (!url) {
      failures.push({ id: e.id, status: "no-url" });
      continue;
    }
    try {
      let res = await fetchImpl(url, { method: "HEAD", signal: AbortSignal.timeout(10_000) });
      if (res.status === 405) {
        res = await fetchImpl(url, { method: "GET", signal: AbortSignal.timeout(10_000) });
      }
      if (res.ok) ok++;
      else failures.push({ id: e.id, status: res.status });
    } catch (err) {
      failures.push({ id: e.id, status: err instanceof Error ? err.message : String(err) });
    }
  }

  return {
    checked: picked.length,
    ok,
    failed: failures.length,
    rate_pct: pct(ok, picked.length),
    failures: failures.slice(0, 10),
  };
}

function formatReport(report) {
  const lines = [
    `Catalog Health Report (generated_at: ${report.generated_at ?? "unknown"})`,
    `  Searchable entries:    ${report.totals.searchable}`,
    `  Human-verified:        ${report.totals.verified}`,
    `  Proactive (standard):  ${report.totals.proactive_standard} (${report.totals.proactive_standard_pct}%)`,
    `  Proactive (relaxed):   ${report.totals.proactive_relaxed} (${report.totals.proactive_relaxed_pct}%)`,
    `  Stale (>30d / >90d):   ${report.freshness.stale_30d} (${report.freshness.stale_30d_pct}%) / ${report.freshness.stale_90d} (${report.freshness.stale_90d_pct}%)`,
    `  Enriched (any / KO):   ${report.enrichment.with_search_terms} (${report.enrichment.with_search_terms_pct}%) / ${report.enrichment.with_korean_terms} (${report.enrichment.with_korean_terms_pct}%)`,
    `  Proactive with KO:     ${report.enrichment.proactive_with_korean}/${report.totals.proactive_standard} (${report.enrichment.proactive_with_korean_pct}%)`,
    "",
    "By adapter:",
  ];
  for (const a of report.by_adapter) {
    lines.push(
      `  - ${a.adapter.padEnd(16)} ${String(a.count).padStart(5)} (${String(a.share_pct).padStart(5)}%) | latest: ${a.latest_fetched_at ?? "n/a"} | >30d stale: ${a.stale_30d} (${a.stale_30d_pct}%)`
    );
  }
  if (report.sample_installability) {
    const s = report.sample_installability;
    lines.push(
      "",
      `Sample installability: ${s.ok}/${s.checked} OK (${s.rate_pct}%)` +
        (s.failures.length ? ` — failures: ${s.failures.map((f) => `${f.id}(${f.status})`).join(", ")}` : "")
    );
  }
  return lines.join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (flag, fallback) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const catalogPath = opt("--catalog", join(repoRoot, "catalog.json"));
  const probeSample = Number(opt("--probe-sample", "0")) || 0;
  const asJson = args.includes("--json");

  const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
  const report = computeCatalogHealth(catalog);
  if (probeSample > 0) {
    report.sample_installability = await probeSampleInstallability(catalog.entries ?? [], probeSample);
  }

  console.log(asJson ? JSON.stringify(report, null, 2) : formatReport(report));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
