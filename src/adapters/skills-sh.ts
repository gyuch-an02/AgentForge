// Adapter for skills.sh — the `npx skills add` install leaderboard.
//
// Why it exists: it is the only source with a PER-SKILL popularity signal
// (install count). skillsmp's `stars` are repo stars, so every skill in a big
// repo inherits the same number. Installs are what the proactive hook gates on.
//
// Endpoint (public JSON, observed 2026-12):
//   GET https://skills.sh/api/skills/all-time/<page>     page is 0-based, 200/page
//   → { skills: [{ source: "owner/repo", skillId, name, installs, isOfficial? }],
//       total, hasMore, page }
//
// The leaderboard does not say WHERE in the repo a skill lives, so per repo we
// list the git tree once (GitHub API) and match `<skillId>/SKILL.md`. That needs
// GITHUB_TOKEN (unauthenticated is 60 req/h); without it the adapter returns []
// and the build carries over the previous entries.
//
// Installs alone are gameable (some 1M+-install skills sit in ~40-star repos),
// so nothing here decides quality — the build fills repo stars and the hook
// requires both signals.

import type { Entry } from "../types.js";
import { parseFrontmatter, readFrontmatterScalar } from "./github-skills.js";

const LEADERBOARD = "https://skills.sh/api/skills/all-time";

function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
// 200 skills per page. 10 pages ≈ the top 2000 skills.
const MAX_PAGES = envInt("OMAKASE_SKILLSSH_MAX_PAGES", 10);
// One GitHub tree call per repo; the Actions GITHUB_TOKEN allows 1000 req/h.
const MAX_REPOS = envInt("OMAKASE_SKILLSSH_MAX_REPOS", 400);
const RAW_CONCURRENCY = 8;

interface Row {
  source?: unknown;
  skillId?: unknown;
  name?: unknown;
  installs?: unknown;
  isOfficial?: unknown;
}
interface Skill {
  repo: string;
  skillId: string;
  installs: number;
  official: boolean;
}

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export async function fetch(): Promise<Entry[]> {
  if (!process.env["GITHUB_TOKEN"]) return [];

  const skills = await leaderboard();
  const byRepo = new Map<string, Skill[]>();
  for (const s of skills) {
    const list = byRepo.get(s.repo) ?? [];
    list.push(s);
    byRepo.set(s.repo, list);
  }
  // The leaderboard is sorted by installs, so Map insertion order is already
  // "repo with the most-installed skill first".
  const repos = [...byRepo.keys()].slice(0, MAX_REPOS);

  const located: { skill: Skill; path: string }[] = [];
  for (const repo of repos) {
    const paths = await skillPaths(repo);
    if (!paths) continue;
    for (const skill of byRepo.get(repo) ?? []) {
      const path = locate(paths, skill.skillId);
      if (path) located.push({ skill, path });
    }
  }

  const entries: Entry[] = [];
  for (let i = 0; i < located.length; i += RAW_CONCURRENCY) {
    const chunk = await Promise.all(
      located.slice(i, i + RAW_CONCURRENCY).map(({ skill, path }) => toEntry(skill, path))
    );
    for (const e of chunk) if (e) entries.push(e);
  }
  return entries;
}

async function leaderboard(): Promise<Skill[]> {
  const out: Skill[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await globalThis.fetch(`${LEADERBOARD}/${page}`, {
      signal: AbortSignal.timeout(20_000),
      headers: { Accept: "application/json", "User-Agent": "claude-omakase-adapter" },
    });
    if (!res.ok) {
      if (page === 0) throw new Error(`skills.sh leaderboard failed: HTTP ${res.status}`);
      break;
    }
    const body = (await res.json()) as { skills?: Row[]; hasMore?: boolean };
    const rows = Array.isArray(body.skills) ? body.skills : [];
    for (const row of rows) {
      const skill = parseRow(row);
      if (skill) out.push(skill);
    }
    if (rows.length === 0 || body.hasMore === false) break;
  }
  return out;
}

// The response is untrusted. Only GitHub `owner/repo` sources are installable
// here (the leaderboard also lists skills hosted on arbitrary domains).
export function parseRow(row: Row): Skill | null {
  if (!row || typeof row !== "object") return null;
  const { source, skillId, installs } = row;
  if (typeof source !== "string" || !REPO_RE.test(source)) return null;
  if (typeof skillId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(skillId)) return null;
  if (typeof installs !== "number" || !Number.isFinite(installs) || installs < 0) return null;
  return { repo: source, skillId, installs, official: row.isOfficial === true };
}

// Every SKILL.md path in the repo's default branch, or null if the tree can't
// be listed (repo gone, rate-limited). A truncated tree (huge repo) still
// returns what GitHub sent — a partial list beats skipping the repo.
async function skillPaths(repo: string): Promise<string[] | null> {
  try {
    const res = await globalThis.fetch(
      `https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`,
      {
        signal: AbortSignal.timeout(20_000),
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "claude-omakase-adapter",
          Authorization: `Bearer ${process.env["GITHUB_TOKEN"]}`,
        },
      }
    );
    if (!res.ok) {
      console.error(`skills-sh: tree ${repo}: HTTP ${res.status}`);
      return null;
    }
    const body = (await res.json()) as { tree?: { path?: string; type?: string }[] };
    return (body.tree ?? [])
      .filter((n) => n.type === "blob" && typeof n.path === "string")
      .map((n) => n.path as string)
      .filter((p) => p === "SKILL.md" || p.endsWith("/SKILL.md"));
  } catch (e) {
    console.error(`skills-sh: tree ${repo}: ${(e as Error).message}`);
    return null;
  }
}

// Find the SKILL.md for `skillId`: the one whose directory is named skillId
// (shallowest wins when a repo mirrors it in several places), else the repo's
// only SKILL.md. Anything more ambiguous is skipped rather than guessed.
export function locate(paths: string[], skillId: string): string | null {
  const want = skillId.toLowerCase();
  const hits = paths.filter((p) => {
    const dir = p.split("/").slice(0, -1).pop();
    return dir !== undefined && dir.toLowerCase() === want;
  });
  if (hits.length > 0) {
    return hits.sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))[0]!;
  }
  return paths.length === 1 ? paths[0]! : null;
}

async function toEntry(skill: Skill, path: string): Promise<Entry | null> {
  // HEAD resolves to the default branch on raw.githubusercontent.com, so we
  // never have to learn (or go stale on) the branch name.
  const rawUrl = `https://raw.githubusercontent.com/${skill.repo}/HEAD/${path}`;
  let body: string;
  try {
    const res = await globalThis.fetch(rawUrl, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return null;
    body = await res.text();
  } catch {
    return null;
  }
  const fm = parseFrontmatter(body);
  return normalize(skill, rawUrl, readFrontmatterScalar(fm, "description"), readFrontmatterScalar(fm, "name"));
}

export function normalize(
  skill: Skill,
  rawUrl: string,
  description: string | null,
  name: string | null
): Entry | null {
  if (!description) return null;
  const [owner] = skill.repo.split("/");
  const homepage = `https://skills.sh/${skill.repo}/${skill.skillId}`;
  const entry: Entry = {
    // Stable across leaderboard reshuffles: an installed receipt keyed by a
    // bare "pdf" could silently point at a different repo's skill tomorrow.
    id: slugify(`${skill.repo}-${skill.skillId}`),
    name: name ?? skill.skillId,
    type: "claude_code_skill",
    description,
    tags: ["skills-sh"],
    verified: false,
    author: { name: owner ?? "skills.sh community" },
    homepage,
    installs: skill.installs,
    install: { skill_files: [{ source: rawUrl, target: "SKILL.md" }] },
    source: { adapter: "skills-sh", origin: homepage, fetched_at: new Date().toISOString() },
  };
  if (skill.official) entry.source_trust = "official";
  return entry;
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}
