import { test } from "node:test";
import assert from "node:assert/strict";
import { computeCatalogHealth, probeSampleInstallability } from "./catalog-health.mjs";

const NOW = Date.parse("2026-12-08T00:00:00.000Z");

test("computeCatalogHealth: reports funnel, adapter shares, staleness, and EN/KO enrichment", () => {
  const catalog = {
    version: 1,
    generated_at: "2026-12-08T00:00:00.000Z",
    entries: [
      {
        id: "verified-one",
        name: "Verified",
        description: "Audited skill.",
        verified: true,
        search_terms: ["slides", "파워포인트"],
        source: { adapter: "handpicked", fetched_at: "2026-12-07T00:00:00.000Z" },
      },
      {
        id: "popular-en",
        name: "Popular",
        description: "Popular community skill.",
        verified: false,
        installs: 5000,
        stars: 400,
        search_terms: ["excel", "spreadsheet"],
        source: { adapter: "skills-sh", fetched_at: "2026-12-01T00:00:00.000Z" },
      },
      {
        id: "stale-niche",
        name: "Stale",
        description: "Old unenriched entry.",
        verified: false,
        installs: 150,
        stars: 60,
        source: { adapter: "skillsmp", fetched_at: "2026-08-01T00:00:00.000Z" },
      },
    ],
  };

  const report = computeCatalogHealth(catalog, { now: NOW });
  assert.equal(report.totals.searchable, 3);
  assert.equal(report.totals.verified, 1);
  assert.equal(report.totals.proactive_standard, 2);
  assert.equal(report.totals.proactive_relaxed, 3);
  assert.equal(report.freshness.stale_30d, 1);
  assert.equal(report.freshness.stale_90d, 1);
  assert.equal(report.enrichment.with_search_terms, 2);
  assert.equal(report.enrichment.with_korean_terms, 1);
  assert.equal(report.enrichment.proactive_with_korean, 1);
  assert.equal(report.by_adapter.length, 3);
});

test("probeSampleInstallability: measures live URL success rate and falls back from 405 HEAD to GET", async () => {
  const entries = [
    { id: "ok-head", verified: true, install: { skill_files: [{ source: "https://example.com/ok" }] } },
    { id: "ok-get", verified: false, install: { skill_files: [{ source: "https://example.com/get-only" }] } },
    { id: "dead", verified: false, install: { skill_files: [{ source: "https://example.com/dead" }] } },
  ];

  const fakeFetch = async (url, opts) => {
    if (url.endsWith("/ok")) return { ok: true, status: 200 };
    if (url.endsWith("/get-only")) {
      return opts.method === "HEAD" ? { ok: false, status: 405 } : { ok: true, status: 200 };
    }
    return { ok: false, status: 404 };
  };

  const res = await probeSampleInstallability(entries, 3, fakeFetch);
  assert.equal(res.checked, 3);
  assert.equal(res.ok, 2);
  assert.equal(res.failed, 1);
  assert.equal(res.failures[0].id, "dead");
});
