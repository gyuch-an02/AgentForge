import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mergeSelectedAdapters,
  carryOverEnrichment,
  retainPrevious,
  dedupeEntries,
  repoPathKey,
  dropBlockedRepos,
  stripSeedQueryTerms,
} from "./catalog-merge.mjs";

const skill = (id, repoPath, extra = {}) => ({
  id,
  name: id,
  description: "",
  tags: [],
  verified: false,
  install: { skill_files: [{ source: `https://raw.githubusercontent.com/${repoPath}`, target: "SKILL.md" }] },
  source: { adapter: "skillsmp" },
  ...extra,
});

const DAY = 24 * 60 * 60 * 1000;
const seen = (id, adapter, daysAgo, now) => ({
  ...entry(id, adapter),
  source: { adapter, fetched_at: new Date(now - daysAgo * DAY).toISOString() },
});

test("retainPrevious: entries a healthy run did not return are kept until they age out", () => {
  const now = Date.parse("2026-12-05T00:00:00Z");
  const previous = [
    seen("smp-recent", "skillsmp", 10, now),
    seen("smp-ancient", "skillsmp", 400, now),
    seen("smp-refetched", "skillsmp", 10, now),
    seen("hp-removed", "handpicked", 1, now),
  ];
  const fresh = [entry("smp-refetched", "skillsmp"), entry("smp-new", "skillsmp")];
  assert.deepEqual(
    retainPrevious(previous, fresh, { maxAgeMs: 365 * DAY, now }).map((e) => e.id),
    ["smp-new", "smp-recent", "smp-refetched"]
  );
});

test("retainPrevious: a rolling-sample adapter is only carried over when it failed", () => {
  const now = Date.now();
  const previous = [seen("gh-old", "github-skills", 1, now)];
  const opts = { rolling: ["github-skills"], maxAgeMs: 365 * DAY, now };
  assert.deepEqual(retainPrevious(previous, [entry("gh-new", "github-skills")], opts).map((e) => e.id), ["gh-new"]);
  assert.deepEqual(
    retainPrevious(previous, [], { ...opts, failed: ["github-skills"] }).map((e) => e.id),
    ["gh-old"]
  );
});

test("dedupeEntries: the surviving copy keeps an id that was already published", () => {
  const out = dedupeEntries(
    [
      skill("old-published-id", "o/r/main/tdd/SKILL.md", { stars: 5 }),
      skill("o-r-tdd", "o/r/HEAD/tdd/SKILL.md", { installs: 900 }),
    ],
    new Set(["old-published-id"])
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "old-published-id");
  assert.equal(out[0].installs, 900, "…but carries the winner's data");
});

test("repoPathKey: ignores the branch so HEAD and main are the same file", () => {
  assert.equal(
    repoPathKey("https://raw.githubusercontent.com/A/B/HEAD/skills/x/SKILL.md"),
    repoPathKey("https://raw.githubusercontent.com/a/b/main/skills/x/SKILL.md")
  );
  assert.equal(repoPathKey("https://example.com/SKILL.md"), null);
});

test("dedupeEntries: same repo path from two adapters collapses, signals merge", () => {
  const out = dedupeEntries([
    skill("smp-long-id-for-tdd", "o/r/main/tdd/SKILL.md", { stars: 50, search_terms: ["테스트"] }),
    skill("o-r-tdd", "o/r/HEAD/tdd/SKILL.md", { installs: 900 }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "o-r-tdd"); // installs beat stars
  assert.equal(out[0].stars, 50);
  assert.deepEqual(out[0].search_terms, ["테스트"]);
});

test("dedupeEntries: a mirror repo with identical name+description collapses into the stronger copy", () => {
  const description = "Summarize a pull request diff into a reviewer-friendly changelog entry.";
  const out = dedupeEntries([
    skill("mirror-registry-pr-summary", "mirror/registry/main/a/SKILL.md", { name: "pr-summary", description }),
    skill("orig-pr-summary", "orig/skills/main/pr-summary/SKILL.md", { name: "pr-summary", description, stars: 900 }),
    skill("other", "x/y/main/SKILL.md", { name: "pr-summary", description: "short" }),
  ]);
  assert.deepEqual(out.map((e) => e.id), ["orig-pr-summary", "other"]);
});

test("dedupeEntries: a verified entry always survives", () => {
  const description = "Interview the user relentlessly about a plan until it is airtight.";
  const out = dedupeEntries([
    skill("grill-me", "me/omakase/main/skills/grill-me/SKILL.md", { name: "grill-me", description, verified: true }),
    skill("big-grill-me", "big/skills/HEAD/grill-me/SKILL.md", { name: "grill-me", description, installs: 1e6 }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "grill-me");
  assert.equal(out[0].installs, 1e6);
});

test("mergeSelectedAdapters: default mode returns refreshed entries", () => {
  const refreshed = [entry("new", "handpicked")];
  assert.deepEqual(mergeSelectedAdapters([entry("old", "handpicked")], refreshed, []), refreshed);
});

test("mergeSelectedAdapters: selected mode replaces only selected adapter entries", () => {
  const previous = [
    entry("old-handpicked", "handpicked"),
    entry("remote", "skillsmp"),
    entry("awesome", "awesome-mcp"),
  ];
  const refreshed = [entry("new-handpicked", "handpicked")];

  assert.deepEqual(
    mergeSelectedAdapters(previous, refreshed, ["handpicked"]).map((e) => e.id),
    ["awesome", "new-handpicked", "remote"]
  );
});

test("mergeSelectedAdapters: duplicate id across adapters keeps the preserved entry", () => {
  // Previous catalog owns "shared" via handpicked (non-selected). A skillsmp
  // partial refresh now also produces "shared" — the preserved entry must win
  // and the id must appear exactly once.
  const previous = [entry("shared", "handpicked"), entry("skillsmp-only", "skillsmp")];
  const refreshed = [entry("shared", "skillsmp"), entry("fresh", "skillsmp")];

  const merged = mergeSelectedAdapters(previous, refreshed, ["skillsmp"]);
  assert.deepEqual(
    merged.map((e) => e.id),
    ["fresh", "shared"]
  );
  assert.equal(merged.find((e) => e.id === "shared").source.adapter, "handpicked");
});

test("carryOverEnrichment: a full refresh restores previous search_terms", () => {
  const previous = [
    { ...entry("enriched", "skillsmp"), search_terms: ["crawl", "spider"] },
    entry("plain", "skillsmp"),
  ];
  // Fresh adapter output never carries search_terms.
  const refreshed = [entry("enriched", "skillsmp"), entry("plain", "skillsmp")];

  const out = carryOverEnrichment(previous, refreshed);
  assert.deepEqual(out.find((e) => e.id === "enriched").search_terms, ["crawl", "spider"]);
  assert.equal(out.find((e) => e.id === "plain").search_terms, undefined);
});

test("carryOverEnrichment: refreshed entry's own terms win over previous", () => {
  const previous = [{ ...entry("x", "skillsmp"), search_terms: ["old"] }];
  const refreshed = [{ ...entry("x", "skillsmp"), search_terms: ["new"] }];
  assert.deepEqual(carryOverEnrichment(previous, refreshed)[0].search_terms, ["new"]);
});

test("carryOverEnrichment: no previous catalog is a no-op", () => {
  const refreshed = [entry("x", "skillsmp")];
  assert.equal(carryOverEnrichment(null, refreshed), refreshed);
  assert.equal(carryOverEnrichment([], refreshed), refreshed);
});

function entry(id, adapter) {
  return {
    id,
    name: id,
    type: "claude_code_skill",
    description: id,
    tags: [],
    verified: false,
    author: { name: "test" },
    install: {},
    source: { adapter },
  };
}

const skillAt = (id, url, extra = {}) => ({
  id,
  name: "pdf",
  description: "Comprehensive PDF manipulation toolkit for extracting text and tables.",
  tags: [],
  verified: false,
  install: { skill_files: [{ source: url, target: "SKILL.md" }] },
  ...extra,
});

test("dedupeEntries: a mirror's published id is not kept for another repo's content", () => {
  const mirror = skillAt("eigent-ai-pdf", "https://raw.githubusercontent.com/eigent-ai/eigent/main/skills/pdf/SKILL.md", { stars: 200000 });
  const official = skillAt("anthropics-skills-pdf", "https://raw.githubusercontent.com/anthropics/skills/main/skills/pdf/SKILL.md", { installs: 246000, stars: 9000 });
  const [kept] = dedupeEntries([mirror, official], new Set(["eigent-ai-pdf"]));
  assert.equal(kept.id, "anthropics-skills-pdf", "id follows the repo whose files are installed");
  assert.equal(kept.stars, 9000, "the mirror's stars are not painted onto the original");
  assert.equal(kept.installs, 246000);
});

test("dedupeEntries: collapses near-duplicate descriptions under the same name", () => {
  const a = skillAt("repo-a-pr", "https://raw.githubusercontent.com/org-a/kit-node/main/skills/pr/SKILL.md", {
    name: "pull-request",
    description:
      "Use this whenever the user asks to open a PR, ship this branch, create a pull request, or review staged changes before merging.",
    installs: 200,
  });
  const b = skillAt("repo-b-pr", "https://raw.githubusercontent.com/org-a/kit-vue/main/skills/pr/SKILL.md", {
    name: "pull-request",
    description:
      "Use this whenever the user asks to open a PR, ship this branch, create a pull request, or review staged changes before merging!",
    installs: 50,
  });
  const distinct = skillAt("repo-c-pr", "https://raw.githubusercontent.com/other/repo/main/skills/pr/SKILL.md", {
    name: "pull-request",
    description:
      "Automated release notes generator and changelog formatter for enterprise monorepo pull request templates.",
    installs: 80,
  });
  const out = dedupeEntries([a, b, distinct]);
  assert.deepEqual(out.map((e) => e.id).sort(), ["repo-a-pr", "repo-c-pr"]);
});

test("dropBlockedRepos: drops a blocked repo or repo path, keeps the rest", () => {
  const a = skillAt("a", "https://raw.githubusercontent.com/asgeirtj/system_prompts_leaks/main/x/SKILL.md");
  const b = skillAt("b", "https://raw.githubusercontent.com/cisco-ai-defense/skill-scanner/main/evals/skills/y/SKILL.md");
  const c = skillAt("c", "https://raw.githubusercontent.com/cisco-ai-defense/skill-scanner/main/skills/real/SKILL.md");
  const out = dropBlockedRepos([a, b, c], ["asgeirtj/system_prompts_leaks", "cisco-ai-defense/skill-scanner/evals"]);
  assert.deepEqual(out.map((e) => e.id), ["c"]);
});

test("stripSeedQueryTerms: drops terms that are only skillsmp seed queries, keeps real enrichment", () => {
  const seeds = ["file management", "sql", "browser automation"];
  const out = stripSeedQueryTerms(
    [
      { id: "docx", search_terms: ["file management"] },
      { id: "two", search_terms: ["SQL", "file management"] },
      { id: "enriched", search_terms: ["sql", "database", "쿼리"] },
      { id: "plain" },
    ],
    seeds
  );
  assert.equal("search_terms" in out[0], false, "seed-only entry loses its terms");
  assert.equal("search_terms" in out[1], false, "case-insensitive, all terms are seeds");
  assert.deepEqual(out[2].search_terms, ["sql", "database", "쿼리"], "a seed word among real terms stays");
  assert.deepEqual(out[3], { id: "plain" });
});

test("stripSeedQueryTerms: carrying the old published terms forward does not bring them back", () => {
  const previous = [{ ...skill("x", "o/r/x"), search_terms: ["file management"] }];
  const refreshed = [skill("x", "o/r/x")];
  const out = stripSeedQueryTerms(carryOverEnrichment(previous, refreshed), ["file management"]);
  assert.equal(out[0].search_terms, undefined);
});
