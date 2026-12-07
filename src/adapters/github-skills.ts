// github-skills adapter.
// Source assumptions:
// - Source endpoint: GitHub code search API
//   GET https://api.github.com/search/code?q=filename:SKILL.md+in:path&type=code&per_page=20&page=1
// - Each search result points at a repository blob URL for a SKILL.md file.
//   We derive the raw.githubusercontent.com URL from that blob URL.
// - Entry name/description/tags come from SKILL.md frontmatter when present.
// - Results without a derivable HTTPS raw SKILL.md URL or frontmatter
//   description are skipped.
// - GitHub code search requires GITHUB_TOKEN in some environments. Without
//   a token, the adapter returns no entries so catalog builds stay green.

import type { Entry } from "../types.js";

const SEARCH_QUERY = "filename%3ASKILL.md+in%3Apath";
const PER_PAGE = 100; // GitHub code-search max page size
const MAX_PAGES = 10; // bound: up to 1000 results per build (GitHub caps total at 1000)

// Code search allows 10 requests/minute. Pace pages under that, and on a
// 403/429 wait for the window to reset once before giving up — the daily CI run
// was dying on page 1 with a bare 429 and contributing nothing.
const PAGE_INTERVAL_MS = 6500;
const MAX_RATE_WAIT_MS = 70_000;
// A secondary-limit 429 can say "retry-after: 1" while the window stays shut for
// much longer (the 2026-12-07 run retried after 1s and lost the whole adapter).
const MIN_RATE_WAIT_MS = 30_000;
const RATE_RETRIES = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function rateLimitWaitMs(res: Response): number {
  const retryAfter = Number(res.headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return retryAfter * 1000;
  const reset = Number(res.headers.get("x-ratelimit-reset"));
  if (Number.isFinite(reset) && reset > 0) return Math.max(0, reset * 1000 - Date.now()) + 1000;
  return 60_000;
}

async function searchPage(page: number): Promise<Response> {
  const get = () =>
    globalThis.fetch(searchUrl(page), { signal: AbortSignal.timeout(20_000), headers: buildHeaders() });
  let res = await get();
  for (let attempt = 0; attempt < RATE_RETRIES && (res.status === 429 || res.status === 403); attempt++) {
    const wait = Math.min(Math.max(rateLimitWaitMs(res), MIN_RATE_WAIT_MS), MAX_RATE_WAIT_MS);
    console.error(`github-skills: page ${page} rate-limited (HTTP ${res.status}); retrying in ${Math.round(wait / 1000)}s`);
    await sleep(wait);
    res = await get();
  }
  return res;
}

function searchUrl(page: number): string {
  return `https://api.github.com/search/code?q=${SEARCH_QUERY}&type=code&per_page=${PER_PAGE}&page=${page}`;
}

interface GitHubSearchResponse {
  items?: GitHubCodeSearchItem[];
}

interface GitHubCodeSearchItem {
  name?: string;
  path?: string;
  html_url?: string;
  repository?: {
    full_name?: string;
    html_url?: string;
    default_branch?: string;
    owner?: { login?: string };
  };
}

interface GithubSkillsSkill {
  id: string;
  name: string;
  description: string;
  author?: string;
  skill_md_url?: string;
  homepage?: string;
  tags?: string[];
}

export async function fetch(): Promise<Entry[]> {
  if (!process.env["GITHUB_TOKEN"]) return [];

  const entries: Entry[] = [];
  const seen = new Set<string>();

  // Page through code search (GitHub caps the result set at 1000 total). Stop
  // early on the first short/empty page so we don't burn the secondary rate
  // limit. Code search counts SKILL.md files, so forks/personal copies inflate
  // the apparent total massively — dedupe by entry id (repo+path) collapses the
  // obvious duplicates within a build.
  for (let page = 1; page <= MAX_PAGES; page++) {
    if (page > 1) await sleep(PAGE_INTERVAL_MS);
    const res = await searchPage(page);
    if (!res.ok) {
      if (page === 1) throw new Error(`GitHub code search failed: HTTP ${res.status}`);
      console.error(`github-skills: page ${page} failed (HTTP ${res.status}); stopping`);
      break;
    }

    const body = (await res.json()) as GitHubSearchResponse;
    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0) break;

    for (const item of items) {
      const skill = await skillFromSearchItem(item);
      if (!skill) continue;
      const entry = normalizeGithubSkills(skill);
      if (!entry || seen.has(entry.id)) continue;
      seen.add(entry.id);
      entries.push(entry);
    }

    if (items.length < PER_PAGE) break;
  }

  return entries;
}

export function normalizeGithubSkills(skill: GithubSkillsSkill): Entry | null {
  if (!skill.id || !skill.name || !skill.description || !skill.skill_md_url) {
    return null;
  }
  if (!skill.skill_md_url.startsWith("https://")) return null;

  return {
    id: skill.id,
    name: skill.name,
    type: "claude_code_skill",
    description: skill.description,
    tags: dedupe(skill.tags?.length ? skill.tags : ["github-skills"]),
    verified: false,
    author: { name: skill.author ?? "Unknown" },
    homepage: skill.homepage,
    install: {
      skill_files: [
        {
          source: skill.skill_md_url,
          target: "SKILL.md",
        },
      ],
    },
    source: {
      adapter: "github-skills",
      origin: skill.homepage ?? skill.skill_md_url,
      fetched_at: new Date().toISOString(),
    },
  };
}

async function skillFromSearchItem(item: GitHubCodeSearchItem): Promise<GithubSkillsSkill | null> {
  const rawUrl = rawSkillMdUrl(item);
  if (!rawUrl) return null;

  const res = await globalThis.fetch(rawUrl, {
    signal: AbortSignal.timeout(20_000),
    headers: buildHeaders(),
  });
  if (!res.ok) {
    // Leave a trace: a skill whose SKILL.md 404s (renamed branch, moved path)
    // would otherwise vanish from the catalog with no signal in the build log.
    console.error(`github-skills: skipping ${rawUrl}: HTTP ${res.status}`);
    return null;
  }

  const body = await res.text();
  const frontmatter = parseFrontmatter(body);
  const description = readFrontmatterScalar(frontmatter, "description");
  if (!description) return null;

  const name = readFrontmatterScalar(frontmatter, "name") ?? fallbackName(item);
  const triggers = readFrontmatterList(frontmatter, "triggers");
  const owner = item.repository?.owner?.login ?? item.repository?.full_name?.split("/")[0];

  return {
    id: entryId(item),
    name,
    description,
    author: owner ?? "GitHub community",
    skill_md_url: rawUrl,
    homepage: item.html_url,
    tags: dedupe(["github-skills", ...triggers.map((trigger) => slugify(trigger)).filter(Boolean)]),
  };
}

function rawSkillMdUrl(item: GitHubCodeSearchItem): string | null {
  const htmlUrl = item.html_url;
  if (!htmlUrl) return null;

  const defaultBranch = item.repository?.default_branch;
  if (defaultBranch) {
    const prefix = `https://github.com/${item.repository?.full_name}/blob/${defaultBranch}/`;
    if (htmlUrl.startsWith(prefix) && htmlUrl.endsWith("SKILL.md")) {
      const path = htmlUrl.slice(prefix.length);
      return `https://raw.githubusercontent.com/${item.repository?.full_name}/${defaultBranch}/${path}`;
    }
  }

  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+\/)?SKILL\.md$/.exec(htmlUrl);
  if (!match) return null;
  const [, owner, repo, branch, dir = ""] = match;
  return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${dir}SKILL.md`;
}

function entryId(item: GitHubCodeSearchItem): string {
  const repo = item.repository?.full_name ?? "github/skill";
  const pathBase = (item.path ?? "SKILL.md").replace(/\/?SKILL\.md$/, "");
  return slugify(`${repo}-${pathBase || "root"}`);
}

function fallbackName(item: GitHubCodeSearchItem): string {
  const path = (item.path ?? "").replace(/\/?SKILL\.md$/, "");
  if (path) return path.split("/").pop() ?? path;
  return item.repository?.full_name?.split("/")[1] ?? "GitHub Skill";
}

export function parseFrontmatter(body: string): string {
  const match = body.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  return match?.[1] ?? "";
}

export function readFrontmatterScalar(frontmatter: string, key: string): string | null {
  const match = frontmatter.match(new RegExp(`^${escapeRegExp(key)}:[ \\t]*(.+?)[ \\t]*$`, "m"));
  if (!match?.[1]) return null;
  const value = match[1].trim();
  // YAML block scalar (`description: |` / `>-` …): the text is the indented
  // lines that follow. Reading the indicator itself gave 327 entries a
  // description of "|" or ">".
  if (/^[|>][+-]?\d*$/.test(value)) {
    const after = frontmatter.slice((match.index ?? 0) + match[0].length).split(/\r?\n/).slice(1);
    const body: string[] = [];
    for (const line of after) {
      if (line.trim() === "") { body.push(""); continue; }
      if (!/^[ \t]/.test(line)) break;
      body.push(line.trim());
    }
    const text = body.join(" ").replace(/\s+/g, " ").trim();
    return text || null;
  }
  return stripYamlQuotes(value);
}

function readFrontmatterList(frontmatter: string, key: string): string[] {
  const inline = frontmatter.match(new RegExp(`^${escapeRegExp(key)}:\\s*\\[(.*?)\\]\\s*$`, "m"));
  if (inline?.[1]) {
    return inline[1]
      .split(",")
      .map((item) => stripYamlQuotes(item.trim()))
      .filter(Boolean);
  }

  const block = frontmatter.match(new RegExp(`^${escapeRegExp(key)}:\\s*\\r?\\n((?:\\s+-\\s+.+\\r?\\n?)+)`, "m"));
  if (!block?.[1]) return [];

  return block[1]
    .split(/\r?\n/)
    .map((line) => line.match(/^\s+-\s+(.+?)\s*$/)?.[1])
    .filter((item): item is string => Boolean(item))
    .map((item) => stripYamlQuotes(item));
}

function stripYamlQuotes(value: string): string {
  return value.replace(/^["']|["']$/g, "");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "claude-omakase-adapter (+https://github.com/gyuch-an02/claude-omakase)",
  };
  const token = process.env["GITHUB_TOKEN"];
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return headers;
}

function dedupe(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}
