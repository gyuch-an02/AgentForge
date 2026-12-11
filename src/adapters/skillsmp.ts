// Adapter for skillsmp.com — the public agent-skills marketplace.
//
// Endpoint (from https://skillsmp.com/openapi.json, verified 2026-06-09):
//   GET /api/v1/skills/search
//     q*       required free-text query
//     category one of the 12 marketplace categories (filter)
//     sortBy   "stars" | "recent"
//     page     1-based
//     limit    page size (max 50 — the API lowered it from 100 and now answers
//              INVALID_LIMIT / HTTP 400 above that; re-check openapi.json if
//              every request starts failing with 400)
//
// Response: { success, data: { skills: [...] }, meta }
// Each hit: { id, name, author, description, githubUrl, skillUrl, stars, updatedAt }
// `category` is a FILTER input — it is NOT echoed per hit, so we tag each entry
// with the category we queried under.
//
// Strategy — QUALITY-RANKED, BOUNDED, CI-EXPANDED:
//   The marketplace indexes ~1.6M SKILL.md FILES across GitHub (forks +
//   personal ~/.claude/skills copies inflate that hugely; it is NOT 1.6M
//   distinct skills). We do NOT mirror it. CI runs a daily bounded federation:
//   primary category seeds plus broad intent/query seeds, sorted by stars. We
//   dedupe by installable SKILL.md source, preserving multi-skill repositories
//   where each tree path is a separate install target.
//
//   `q` is REQUIRED, so per category we pass a broad representative term. This
//   biases results toward that term — mitigated by many CI-side intent seeds.
//   Anonymous limit is tight; set CLAUDE_OMAKASE_SKILLSMP_TOKEN in CI and tune
//   OMAKASE_SKILLSMP_MAX_REQUESTS to expand the pool. End users never need a
//   token because they consume the committed catalog.json.

import type { Entry } from "../types.js";

const BASE = "https://skillsmp.com/api/v1/skills/search";

// The 12 primary marketplace categories, each with a broad representative query
// to satisfy the required `q` param. (category as sent to the API, q seed.)
const CATEGORY_SEEDS: { category: string; q: string }[] = [
  { category: "Tools", q: "tool" },
  { category: "Business", q: "business" },
  { category: "Development", q: "code" },
  { category: "Testing & Security", q: "test" },
  { category: "Data & AI", q: "data" },
  { category: "DevOps", q: "deploy" },
  { category: "Documentation", q: "docs" },
  { category: "Content & Media", q: "content" },
  { category: "Research", q: "research" },
  { category: "Lifestyle", q: "life" },
  { category: "Databases", q: "database" },
  { category: "Blockchain", q: "blockchain" },
];

const PER_PAGE = 50; // marketplace max (was 100 until the API tightened it)
// Anonymous quota is small; a workflow that asks for hundreds of requests with
// no token just draws a wall of 429s. Cap it regardless of the env knob.
const ANON_REQUEST_CAP = 60;
// Once the quota is gone, every further request is a wasted 3-7s sleep.
const MAX_CONSECUTIVE_429 = 3;
// A typo'd env value (Number("garbage") → NaN) would make every loop bound
// false and silently fetch ZERO pages — warn and fall back instead.
function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    console.error(`skillsmp: ignoring invalid ${name}=${JSON.stringify(raw)}; using ${fallback}`);
    return fallback;
  }
  return n;
}
const MAX_PAGES_PER_SEED = envInt("OMAKASE_SKILLSMP_MAX_PAGES_PER_SEED", 2);
const DEFAULT_REQUEST_BUDGET = process.env["CLAUDE_OMAKASE_SKILLSMP_TOKEN"] ? 180 : 36;
const MAX_REQUESTS = process.env["CLAUDE_OMAKASE_SKILLSMP_TOKEN"]
  ? envInt("OMAKASE_SKILLSMP_MAX_REQUESTS", DEFAULT_REQUEST_BUDGET)
  : Math.min(envInt("OMAKASE_SKILLSMP_MAX_REQUESTS", DEFAULT_REQUEST_BUDGET), ANON_REQUEST_CAP);

// Spacing between requests to stay under the documented rate limit (authenticated
// 30/min → 1 per 2s; anonymous 10/min → 1 per 6s). Without this the adapter fires
// faster than the limit and gets 429'd even WITH a token, which is what made the
// token look useless. Tunable for tests / faster endpoints.
// Comfortable margin under the documented limits (authed 30/min, anon 10/min):
// 3s ≈ 20/min, 7s ≈ 8.5/min. Tighter spacing (e.g. 2.1s ≈ 28/min) sat right at
// the authed ceiling and drew intermittent 429s, so we trade a little speed for
// a clean run. Read at call time so tests can set OMAKASE_SKILLSMP_INTERVAL_MS=0.
function requestIntervalMs(): number {
  const override = process.env["OMAKASE_SKILLSMP_INTERVAL_MS"];
  if (override !== undefined) return Number(override);
  return process.env["CLAUDE_OMAKASE_SKILLSMP_TOKEN"] ? 3000 : 7000;
}

const sleep = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

// Exported so the catalog build can strip these from entries that carry ONLY a
// seed query as `search_terms` (see stripSeedQueryTerms in scripts/catalog-merge.mjs).
export const INTENT_SEEDS = [
  "browser automation",
  "code review",
  "pull request",
  "debugging",
  "testing",
  "security audit",
  "documentation",
  "api integration",
  "database",
  "sql",
  "postgres",
  "data analysis",
  "data visualization",
  "machine learning",
  "llm",
  "prompt engineering",
  "research",
  "web scraping",
  "file management",
  "git workflow",
  "github",
  "deployment",
  "docker",
  "kubernetes",
  "aws",
  "terraform",
  "monitoring",
  "logs",
  "notion",
  "slack",
  "jira",
  "figma",
  "excel",
  "csv",
  "pdf",
  "image",
  "video",
  "writing",
  "translation",
  "summarization",
  "meeting notes",
  "email",
  "calendar",
  "finance",
  "blockchain",
  "smart contract",
  "mobile",
  "frontend",
  "backend",
  "devops",
];

interface SeedJob {
  q: string;
  category?: string;
}

interface SkillsmpHit {
  id?: string;
  name?: string;
  author?: string;
  description?: string;
  githubUrl?: string;   // tree URL: github.com/owner/repo/tree/branch/path
  skillUrl?: string;    // canonical skillsmp.com page
  stars?: number;
  updatedAt?: string;
}

interface SkillsmpResponse {
  success?: boolean;
  data?: { skills?: SkillsmpHit[] } | SkillsmpHit[];
  results?: SkillsmpHit[];
  skills?: SkillsmpHit[];
  meta?: unknown;
}

export async function fetch(): Promise<Entry[]> {
  const headers = buildHeaders();
  const bySource = new Map<string, Entry>();
  let requests = 0;
  let consecutive429 = 0;

  seeds: for (const seed of seedJobs()) {
    for (let page = 1; page <= MAX_PAGES_PER_SEED && requests < MAX_REQUESTS; page++) {
      let hits: SkillsmpHit[];
      try {
        if (requests > 0) await sleep(requestIntervalMs());
        requests++;
        hits = await searchOnce(seed.q, seed.category, page, headers);
        consecutive429 = 0;
      } catch (e) {
        if ((e as Error).message === "HTTP 429" && ++consecutive429 >= MAX_CONSECUTIVE_429) {
          console.error(
            `skillsmp: ${MAX_CONSECUTIVE_429} consecutive 429s after ${requests} requests — quota exhausted, stopping early with ${bySource.size} skills`
          );
          break seeds;
        }
        console.error(
          `skillsmp: ${seed.category ?? "all"} p${page} ("${seed.q}") failed: ${
            (e as Error).message
          }`
        );
        break; // stop this seed; move on
      }
      if (hits.length === 0) break;

      for (const hit of hits) {
        const entry = normalize(hit, seed.category);
        if (!entry) continue;
        keepBest(bySource, skillSourceKey(entry), entry);
      }

      if (hits.length < PER_PAGE) break; // last page for this category
    }
  }

  return [...bySource.values()];
}

// Keep the higher-starred entry per installable skill source.
function keepBest(map: Map<string, Entry>, key: string, entry: Entry): void {
  const existing = map.get(key);
  if (!existing) {
    map.set(key, entry);
    return;
  }

  const primary = (entry.stars ?? 0) > (existing.stars ?? 0) ? entry : existing;
  const secondary = primary === entry ? existing : entry;
  map.set(key, mergeEntry(primary, secondary));
}

function skillSourceKey(entry: Entry): string {
  return entry.install.skill_files?.[0]?.source.toLowerCase() ?? entry.id;
}

function mergeEntry(primary: Entry, secondary: Entry): Entry {
  return {
    ...secondary,
    ...primary,
    tags: dedupe([...(primary.tags ?? []), ...(secondary.tags ?? [])]),
  };
}

function seedJobs(): SeedJob[] {
  const jobs: SeedJob[] = [
    ...CATEGORY_SEEDS.map((seed) => ({ ...seed })),
    ...INTENT_SEEDS.map((q) => ({ q })),
  ];
  const seen = new Set<string>();
  const unique = jobs.filter((job) => {
    const key = `${job.category ?? ""}\0${job.q}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // The authenticated quota (50 requests/day, resets 00:00 UTC) covers fewer
  // seeds than exist. Start each day where yesterday's budget ran out, so the
  // whole seed list is walked over a few days; retainPrevious keeps what
  // earlier days found.
  const perDay = Math.max(1, Math.floor(MAX_REQUESTS / MAX_PAGES_PER_SEED));
  const offset = (Math.floor(Date.now() / 86_400_000) * perDay) % unique.length;
  return [...unique.slice(offset), ...unique.slice(0, offset)];
}

async function searchOnce(
  query: string,
  category: string | undefined,
  page: number,
  headers: Record<string, string>
): Promise<SkillsmpHit[]> {
  const url =
    `${BASE}?q=${encodeURIComponent(query)}` +
    (category ? `&category=${encodeURIComponent(category)}` : "") +
    `&sortBy=stars&page=${page}&limit=${PER_PAGE}`;
  const res = await globalThis.fetch(url, {
    signal: AbortSignal.timeout(20_000),
    headers,
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const body = (await res.json()) as SkillsmpResponse;

  // Handle nested shape: { data: { skills: [...] } }  (current API as of 2026-06)
  if (body.data && !Array.isArray(body.data) && Array.isArray((body.data as { skills?: unknown }).skills)) {
    return (body.data as { skills: SkillsmpHit[] }).skills;
  }
  // Legacy / alternate shapes
  const hits = Array.isArray(body.data) ? body.data
    : Array.isArray(body.results) ? body.results
    : Array.isArray(body.skills) ? body.skills
    : [];
  return hits;
}

function buildHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "claude-omakase-adapter (+https://github.com/gyuch-an02/claude-omakase)",
  };
  // skillsmp authenticates via HTTP Bearer (openapi.json securityScheme
  // `bearerAuth`, scheme: bearer). Verified against the live spec 2026-06-10.
  const token = process.env["CLAUDE_OMAKASE_SKILLSMP_TOKEN"];
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return headers;
}

// Map a skillsmp hit to our Entry shape. `category` is the marketplace category
// we queried under (skillsmp does not echo it per hit), used for the tier-1
// hierarchy. Returns null when id, description, or a derivable SKILL.md URL is
// missing.
export function normalize(hit: SkillsmpHit, category?: string): Entry | null {
  // The API response is untrusted: a null/non-object element in the skills
  // array must not throw mid-page (the throw would abort the whole adapter).
  if (!hit || typeof hit !== "object") return null;

  const rawName = typeof hit.name === "string" ? hit.name : "";
  let id = (typeof hit.id === "string" ? hit.id : slugify(rawName)).trim();
  // The id becomes the install directory under ~/.claude/skills/. The installer
  // rejects traversal at its own choke point, but a slash/odd-char id would
  // still install to a nested path Claude Code never loads — slugify it here so
  // the catalog only ever carries flat, loadable ids.
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) id = slugify(id);
  if (!id) return null;

  const name = (rawName || id).trim();
  const description = (typeof hit.description === "string" ? hit.description : "").trim();
  if (!description) return null;

  const skillMdUrl = deriveSkillMdUrl(hit);
  if (!skillMdUrl) return null;

  const homepage = typeof hit.skillUrl === "string" && hit.skillUrl ? hit.skillUrl : skillMdUrl;
  const catTag = category ? slugify(category) : null;

  const entry: Entry = {
    id,
    name,
    type: "claude_code_skill",
    description,
    tags: catTag ? ["skillsmp", catTag] : ["skillsmp"],
    verified: false,
    author: { name: typeof hit.author === "string" && hit.author ? hit.author : "skillsmp community" },
    homepage,
    install: {
      skill_files: [{ source: skillMdUrl, target: "SKILL.md" }],
    },
    source: {
      adapter: "skillsmp",
      origin: homepage,
      fetched_at: new Date().toISOString(),
    },
  };

  if (category) entry.category = category;
  if (typeof hit.stars === "number" && Number.isFinite(hit.stars)) {
    entry.stars = hit.stars;
  }
  // No search_terms here, on purpose. This used to store the SEED QUERY the hit
  // came back under ("file management" for the docx skill): that is a property of
  // the search engine's fuzzy ranking, not of the skill, and 1,769 entries ended up
  // with one wrong term that also kept the LLM enrichment (fills empty only) away.
  // search_terms come from scripts/enrich-catalog.mjs alone.

  return entry;
}

// Convert a GitHub tree URL to a raw SKILL.md URL.
// Input:  https://github.com/owner/repo/tree/branch/some/path
// Output: https://raw.githubusercontent.com/owner/repo/branch/some/path/SKILL.md
function deriveSkillMdUrl(hit: SkillsmpHit): string | null {
  const url = hit.githubUrl;
  if (!url || typeof url !== "string") return null;

  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/tree\/([^/]+)\/(.+)$/.exec(url);
  if (m) {
    const [, owner, repo, branch, path] = m;
    return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${path}/SKILL.md`;
  }

  // Plain repo URL (no path) — look for SKILL.md at root
  const repoM = /^https:\/\/github\.com\/([^/]+)\/([^/#?]+)$/.exec(url);
  if (repoM) {
    return `https://raw.githubusercontent.com/${repoM[1]}/${repoM[2]}/main/SKILL.md`;
  }

  return null;
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}

function dedupe(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}
