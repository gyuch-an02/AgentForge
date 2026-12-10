// Claude Code skills always live at ~/.claude/skills/ on all platforms.

import { homedir, platform } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export type Platform = "darwin" | "win32" | "linux";

export function currentPlatform(): Platform {
  const p = platform();
  if (p === "darwin" || p === "win32" || p === "linux") return p;
  throw new Error(`unsupported platform: ${p}`);
}

export function claudeConfigDir(): string {
  const custom = process.env["CLAUDE_CONFIG_DIR"]?.trim();
  return custom ? custom : join(homedir(), ".claude");
}

export function claudeCodeSkillsDir(): string {
  if (process.env["CLAUDE_OMAKASE_SKILLS_DIR"]) {
    return process.env["CLAUDE_OMAKASE_SKILLS_DIR"];
  }
  return join(claudeConfigDir(), "skills");
}

// Where the hooks keep their state (hooks/_shared.mjs stateDir()): a different
// root than omakaseStateDir(). The opt-in query log lives here too, next to the
// suggest/repetition state it is analysed against.
export function hookStateDir(): string {
  return join(claudeConfigDir(), "omakase-state");
}

export function queryLogPath(): string {
  // Opt-in (CLAUDE_OMAKASE_QUERY_LOG), see src/query-log.ts.
  return join(hookStateDir(), "queries.jsonl");
}

export function omakaseStateDir(): string {
  const base =
    process.env["XDG_DATA_HOME"] ?? join(homedir(), ".local", "share");
  return join(base, "claude-omakase");
}

export function omakaseConfigDir(): string {
  const base =
    process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config");
  return join(base, "claude-omakase");
}

export function omakaseCacheDir(): string {
  const base = process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache");
  return join(base, "claude-omakase");
}

export function installedRecordsDir(): string {
  return join(omakaseStateDir(), "installed");
}

export function profilePath(): string {
  return join(omakaseConfigDir(), "profile.json");
}

export function observationsPath(): string {
  // Patterns Claude detects via the omakase-chef SKILL.md. Rolling window.
  return join(omakaseStateDir(), "observations.jsonl");
}

export function bundledCatalogPath(): string {
  // catalog.json bundled into the npm package, used as offline fallback.
  // Built by scripts/build-catalog.mjs into the package root.
  // fileURLToPath (not .pathname) so this resolves correctly on Windows
  // (/C:/…) and under paths containing spaces (percent-encoded in .pathname).
  return fileURLToPath(new URL("../catalog.json", import.meta.url));
}

export function packageTemplatesDir(): string {
  return fileURLToPath(new URL("../templates", import.meta.url));
}
