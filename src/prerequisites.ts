import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { Entry } from "./types.js";

export interface RequirementCheck {
  raw: string;
  type: "bin" | "env" | "unknown";
  name: string;
  satisfied: boolean;
  message?: string;
  installHint?: string;
}

export interface RequirementsStatus {
  satisfied: boolean;
  missing: string[];
  missingBins: string[];
  missingEnv: string[];
  setupHints: string[];
  checks: RequirementCheck[];
}

function isExecutableFile(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) return false;
    if (process.platform === "win32") return true;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Check if an executable binary is present in system PATH. */
export function isBinaryAvailable(binName: string): boolean {
  if (!binName || typeof binName !== "string") return false;
  if (binName.includes("/") || binName.includes("\\")) {
    return isExecutableFile(binName);
  }

  const pathEnv = process.env["PATH"] || "";
  const dirs = pathEnv.split(delimiter);
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];

  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of extensions) {
      const fullPath = join(dir, binName + ext);
      if (isExecutableFile(fullPath)) return true;
    }
  }
  return false;
}

/** Check if an environment variable is set and non-empty. */
export function isEnvAvailable(envName: string): boolean {
  if (!envName || typeof envName !== "string") return false;
  return Boolean(process.env[envName]?.trim());
}

/** Known standard CLI tools commonly needed by skills. */
const COMMON_TOOLS = new Set([
  "python", "python3", "pip", "pip3", "uv", "node", "npm", "npx", "pnpm", "yarn", "bun", "deno",
  "docker", "docker-compose", "git", "gh", "cargo", "rustc", "go", "terraform", "kubectl",
  "playwright", "ffmpeg", "jq", "curl", "wget", "psql", "sqlite3", "aws", "gcloud", "az",
]);

/**
 * Tools whose lowercase name collides with common English words or short
 * abbreviations in prose (e.g., "Go to the dashboard", "from A to Z").
 * Only extracted from free-form markdown when explicitly code-formatted or
 * clearly referenced as a tool/runtime.
 */
const AMBIGUOUS_PROSE_TOOLS = new Set(["go", "az", "uv", "gh"]);

/** Actionable setup hints for commonly missing CLI tools. */
const INSTALL_HINTS: Record<string, string> = {
  playwright: "npx playwright install",
  ffmpeg: "brew install ffmpeg (macOS) or sudo apt install ffmpeg (Linux)",
  jq: "brew install jq (macOS) or sudo apt install jq (Linux)",
  gh: "brew install gh (macOS) or see https://cli.github.com/",
  docker: "Install Docker Desktop or Docker Engine (https://docs.docker.com/get-docker/)",
  "docker-compose": "Install Docker Compose plugin (https://docs.docker.com/compose/install/)",
  uv: "curl -LsSf https://astral.sh/uv/install.sh | sh (or brew install uv)",
  pnpm: "npm install -g pnpm (or corepack enable)",
  yarn: "npm install -g yarn (or corepack enable)",
  bun: "brew install oven-sh/bun/bun (or see https://bun.sh)",
  deno: "brew install deno (or see https://deno.com)",
  terraform: "brew install hashicorp/tap/terraform (or see https://developer.hashicorp.com/terraform)",
  kubectl: "brew install kubectl (or see https://kubernetes.io/docs/tasks/tools/)",
  go: "brew install go (or see https://go.dev/dl/)",
  cargo: "Install Rust toolchain via https://rustup.rs/",
  rustc: "Install Rust toolchain via https://rustup.rs/",
  psql: "brew install libpq (macOS) or sudo apt install postgresql-client (Linux)",
  sqlite3: "brew install sqlite (macOS) or sudo apt install sqlite3 (Linux)",
  aws: "brew install awscli (or see https://aws.amazon.com/cli/)",
  gcloud: "Install Google Cloud CLI (https://cloud.google.com/sdk/docs/install)",
  az: "brew install azure-cli (or see https://learn.microsoft.com/cli/azure/install-azure-cli)",
  python3: "Install Python 3 from https://www.python.org/downloads/ (or brew install python)",
  node: "Install Node.js 20+ from https://nodejs.org/",
};

const PLACEHOLDER_ENV_RE =
  /^(?:YOUR|EXAMPLE|MY|TEST|DUMMY|FAKE|SAMPLE|PLACEHOLDER|REPLACE|FOO|BAR)_/;

const OPTIONAL_LINE_RE = /\b(?:optional|optionally|if\s+needed|only\s+if)\b/i;

/** Return a human-actionable install/setup hint for a normalized requirement. */
export function getInstallHint(type: "bin" | "env" | "unknown", name: string): string | undefined {
  if (type === "bin") {
    return INSTALL_HINTS[name.toLowerCase()];
  }
  if (type === "env") {
    return `export ${name}="<value>" (in your shell profile or project .env)`;
  }
  return undefined;
}

/** Normalize raw requirement string into structured type and name. */
export function normalizeRequirement(raw: string): { type: "bin" | "env" | "unknown"; name: string } {
  const trimmed = raw.trim();
  if (trimmed.startsWith("bin:")) {
    return { type: "bin", name: trimmed.slice(4).trim() };
  }
  if (trimmed.startsWith("env:")) {
    return { type: "env", name: trimmed.slice(4).trim() };
  }
  // Check if looks like an env var (ALL_CAPS_WITH_UNDERSCORE)
  if (/^[A-Z][A-Z0-9_]{2,}$/.test(trimmed)) {
    return { type: "env", name: trimmed };
  }
  // Check if matches known common tool
  const lower = trimmed.toLowerCase();
  if (COMMON_TOOLS.has(lower)) {
    return { type: "bin", name: lower };
  }
  return { type: "unknown", name: trimmed };
}

/** Check a single requirement string. */
export function checkRequirement(raw: string): RequirementCheck {
  const norm = normalizeRequirement(raw);
  if (norm.type === "bin") {
    const ok = isBinaryAvailable(norm.name);
    const installHint = ok ? undefined : getInstallHint("bin", norm.name);
    return {
      raw,
      type: "bin",
      name: norm.name,
      satisfied: ok,
      message: ok ? undefined : `Binary "${norm.name}" not found in PATH`,
      ...(installHint ? { installHint } : {}),
    };
  }
  if (norm.type === "env") {
    const ok = isEnvAvailable(norm.name);
    const installHint = ok ? undefined : getInstallHint("env", norm.name);
    return {
      raw,
      type: "env",
      name: norm.name,
      satisfied: ok,
      message: ok ? undefined : `Environment variable "${norm.name}" is not set`,
      ...(installHint ? { installHint } : {}),
    };
  }
  // Unknown requirement type: assume satisfied but keep raw note
  return {
    raw,
    type: "unknown",
    name: norm.name,
    satisfied: true,
  };
}

/** Check all requirements for an entry/skill. */
export function checkRequirements(reqs: string[]): RequirementsStatus {
  // Deduplicate by normalized type:name so "node" and "bin:node" are only checked once.
  const seen = new Set<string>();
  const uniqueReqs: string[] = [];
  for (const r of reqs) {
    const norm = normalizeRequirement(r);
    const key = `${norm.type}:${norm.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueReqs.push(r);
  }

  const checks = uniqueReqs.map(checkRequirement);
  const missingChecks = checks.filter((c) => !c.satisfied);
  const missing = missingChecks.map((c) => c.message || c.raw);
  const missingBins = missingChecks.filter((c) => c.type === "bin").map((c) => c.name);
  const missingEnv = missingChecks.filter((c) => c.type === "env").map((c) => c.name);
  const setupHints = missingChecks
    .filter((c) => Boolean(c.installHint))
    .map((c) => `${c.name}: ${c.installHint}`);

  return {
    satisfied: missing.length === 0,
    missing,
    missingBins,
    missingEnv,
    setupHints,
    checks,
  };
}

function parseYamlInlineList(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim().replace(/^['"]|['"]$/g, ""))
    .filter(Boolean);
}

function parseYamlListField(yaml: string, key: string): string[] {
  const results: string[] = [];
  // Inline array: `key: [a, b]`
  const inlineRe = new RegExp(`^[ \\t]*${key}:[ \\t]*\\[([^\\]]*)\\]`, "m");
  const inlineMatch = yaml.match(inlineRe);
  if (inlineMatch?.[1]) {
    results.push(...parseYamlInlineList(inlineMatch[1]));
  }
  // Block list: `key:\n  - a\n  - b`
  const blockRe = new RegExp(`^([ \\t]*)${key}:[ \\t]*\\r?\\n((?:\\1[ \\t]+-[ \\t]*.+(?:\\r?\\n|$))+)`, "m");
  const blockMatch = yaml.match(blockRe);
  if (blockMatch?.[2]) {
    for (const line of blockMatch[2].split(/\r?\n/)) {
      const cleaned = line.replace(/^\s*-\s*/, "").trim().replace(/^['"]|['"]$/g, "");
      if (cleaned) results.push(cleaned);
    }
  }
  return results;
}

function addNormalized(reqs: Set<string>, raw: string, forcedPrefix?: "bin" | "env"): void {
  const trimmed = raw.trim();
  if (!trimmed) return;
  if (forcedPrefix && !trimmed.startsWith("bin:") && !trimmed.startsWith("env:")) {
    reqs.add(`${forcedPrefix}:${trimmed}`);
    return;
  }
  reqs.add(trimmed);
}

/**
 * Extract requirements from:
 * 1. entry.requirements
 * 2. SKILL.md frontmatter (`requirements: [...]`, `requirements:\n  - ...`, or nested `requires: { bins, env }`)
 * 3. SKILL.md markdown section (`## Prerequisites` / `## Requirements`)
 */
export function extractRequirements(entry?: Partial<Entry> | null, skillMdContent?: string): string[] {
  const reqs = new Set<string>();

  if (entry?.requirements && Array.isArray(entry.requirements)) {
    for (const r of entry.requirements) {
      if (typeof r === "string" && r.trim()) reqs.add(r.trim());
    }
  }

  if (!skillMdContent) return [...reqs];

  // 1. Check YAML frontmatter
  const frontmatterMatch = skillMdContent.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (frontmatterMatch?.[1]) {
    const frontmatter = frontmatterMatch[1];
    for (const item of parseYamlListField(frontmatter, "requirements")) {
      addNormalized(reqs, item);
    }
    // Nested standard: `requires:` with `bins:` and `env:` sublists
    if (/^[ \t]*requires:\s*$/m.test(frontmatter)) {
      for (const bin of parseYamlListField(frontmatter, "bins")) {
        addNormalized(reqs, bin, "bin");
      }
      for (const env of parseYamlListField(frontmatter, "env")) {
        addNormalized(reqs, env, "env");
      }
    }
  }

  // 2. Check markdown section (## Prerequisites, ## Requirements)
  // End at the next "## " heading or the true end of input — with the m flag a bare $ matched the
  // first line end, so the section was always just its heading (the test never ran: see package.json).
  const sectionMatch = skillMdContent.match(/^##\s+(?:Prerequisites|Requirements)\b[\s\S]*?(?=\n##\s|$(?![\s\S]))/im);
  if (sectionMatch) {
    const lines = sectionMatch[0].split(/\r?\n/);
    for (const line of lines) {
      const itemMatch = line.match(/^\s*[-*]\s+(.*)/);
      if (!itemMatch?.[1]) continue;
      const text = itemMatch[1].trim();
      if (OPTIONAL_LINE_RE.test(text)) continue;

      // Strip URLs before scanning prose so `https://.../go/...` doesn't false-match
      const textWithoutUrls = text.replace(/https?:\/\/\S+/g, " ");

      // 2a. Always trust backtick-formatted tool names (`go`, `playwright`, `jq`, etc.)
      const backtickTokens = [...textWithoutUrls.matchAll(/`([^`]+)`/g)].map((m) =>
        (m[1] ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? ""
      );
      for (const tok of backtickTokens) {
        if (COMMON_TOOLS.has(tok)) {
          reqs.add(`bin:${tok}`);
        }
      }

      // 2b. Scan plain text for unambiguous tools; for ambiguous words ("go", "az", "uv", "gh"),
      // require explicit tool/version context (e.g. "Go 1.22", "Golang", "gh CLI", "install go").
      for (const tool of COMMON_TOOLS) {
        if (AMBIGUOUS_PROSE_TOOLS.has(tool)) {
          const explicitRe =
            tool === "go"
              ? /\b(?:golang|go\s+1\.\d+|go\s+(?:cli|binary|compiler|toolchain)|install\s+go)\b/i
              : new RegExp(`\\b(?:${tool}\\s+(?:cli|binary|tool)|install\\s+${tool})\\b`, "i");
          if (explicitRe.test(textWithoutUrls)) {
            reqs.add(`bin:${tool}`);
          }
          continue;
        }
        const toolRegex = new RegExp(`\\b${tool}\\b`, "i");
        if (toolRegex.test(textWithoutUrls)) {
          reqs.add(`bin:${tool}`);
        }
      }

      // 2c. Look for env vars (e.g. `OPENAI_API_KEY`, `GITHUB_TOKEN`), ignoring placeholders
      const envMatches = textWithoutUrls.match(/\b[A-Z][A-Z0-9_]{3,}_(?:KEY|TOKEN|SECRET|URL|PATH|ID)\b/g);
      if (envMatches) {
        for (const env of envMatches) {
          if (!PLACEHOLDER_ENV_RE.test(env)) {
            reqs.add(`env:${env}`);
          }
        }
      }
    }
  }

  return [...reqs];
}
