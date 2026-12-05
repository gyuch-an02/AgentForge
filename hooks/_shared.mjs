/**
 * Shared helpers for the omakase hooks (suggest, repetition, session-start).
 *
 * The hooks were originally standalone single files that copy-pasted readStdin,
 * the catalog-path lookup, and a best-effort state write. That duplication drifted
 * (only some had atomic writes / pruning). This module is the single source for
 * those three concerns. See docs/adr/ for why the hooks now share a lib.
 *
 * No network, no telemetry, no non-builtin deps — hooks must run as bare .mjs.
 */

import {
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
  mkdirSync,
  existsSync,
  readdirSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** Read the hook's JSON payload from stdin. Returns "" if stdin is unreadable. */
export function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

/** Directory all hook state lives in: ~/.claude/omakase-state. */
export function stateDir() {
  return join(homedir(), ".claude", "omakase-state");
}

/**
 * Resolve the catalog file the hooks read: the XDG cache copy first (kept fresh
 * by the MCP server), else the bundled copy shipped next to the package (../ from
 * hooks/). Returns null when neither exists.
 */
export function catalogPath() {
  const base = process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache");
  const cached = join(base, "claude-omakase", "catalog.json");
  if (existsSync(cached)) return cached;
  const bundled = join(dirname(fileURLToPath(import.meta.url)), "..", "catalog.json");
  return existsSync(bundled) ? bundled : null;
}

/** Parse the catalog and return its entries array, or [] on any failure. */
export function loadCatalogEntries() {
  const p = catalogPath();
  if (!p) return [];
  try {
    const data = JSON.parse(readFileSync(p, "utf8"));
    return Array.isArray(data.entries) ? data.entries : [];
  } catch {
    return [];
  }
}

/**
 * Skill ids the user permanently declined ("never recommend again"). Written by
 * the MCP server's offer_skill tool to $XDG_DATA_HOME/claude-omakase/declined.json
 * (~/.local/share by default — a DIFFERENT root than stateDir()). Hooks must
 * honor it too: a proactive nudge for an explicitly declined skill breaks the
 * "never" promise the user was given.
 */
export function declinedIds() {
  const base = process.env["XDG_DATA_HOME"] ?? join(homedir(), ".local", "share");
  const data = loadJson(join(base, "claude-omakase", "declined.json"), null);
  return new Set(Array.isArray(data?.declined) ? data.declined : []);
}

/**
 * Lowercased names of every skill on this machine: the skills dir plus skills
 * bundled in installed plugins. Symlinks count: skills
 * installed by other tools (`npx skills add`, plugins' sync dirs) are symlinks,
 * and a Dirent for a symlink-to-directory reports isDirectory() === false — the
 * old check missed 37 of 58 skills on a real machine and re-offered them.
 */
export function installedSkillNames() {
  const names = new Set();
  const addDir = (dir) => {
    try {
      for (const n of readdirSync(dir)) if (!n.startsWith(".")) names.add(n.toLowerCase());
    } catch {
      /* missing dir → nothing installed there */
    }
  };
  addDir(process.env["CLAUDE_OMAKASE_SKILLS_DIR"] || join(homedir(), ".claude", "skills"));
  // Skills that ship inside Claude Code plugins never touch ~/.claude/skills.
  // Without this the hook announced "NOT installed" for skills the user was
  // invoking by slash command (/impeccable, /frontend-design).
  const plugins = loadJson(join(homedir(), ".claude", "plugins", "installed_plugins.json"), null);
  for (const installs of Object.values(plugins?.plugins ?? {})) {
    for (const p of Array.isArray(installs) ? installs : []) {
      if (typeof p?.installPath !== "string") continue;
      addDir(join(p.installPath, "skills")); // the plugin default layout
      // Some plugins keep skills at their root; only dirs with a SKILL.md count
      // (otherwise "docs" or "scripts" would read as installed skills).
      try {
        for (const n of readdirSync(p.installPath)) {
          if (existsSync(join(p.installPath, n, "SKILL.md"))) names.add(n.toLowerCase());
        }
      } catch {
        /* unreadable plugin dir */
      }
    }
  }
  return names;
}

/** Installed under its catalog id, or under its plain name by another installer. */
export function isInstalled(entry, names) {
  return (
    names.has(String(entry.id).toLowerCase()) || names.has(String(entry.name ?? "").toLowerCase())
  );
}

// ONE budget for every unprompted nudge (suggest + repetition hooks). Each hook
// used to pace itself, so together they still interrupted ~7 times a session.
// An omakase chef taps your shoulder once.
const NUDGES_PER_SESSION = envCount("OMAKASE_NUDGES_PER_SESSION", 1);
const NUDGES_PER_DAY = envCount("OMAKASE_NUDGES_PER_DAY", 3);
const DAY_MS = 24 * 60 * 60 * 1000;

function envCount(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const budgetFile = () => join(stateDir(), "nudges.json");

function loadBudget(now) {
  const s = loadJson(budgetFile(), {});
  const log = Array.isArray(s.log) ? s.log : [];
  // Rolling 24h, so nothing is keyed on a calendar day / timezone.
  return { log: log.filter((n) => n && now - n.ts < DAY_MS) };
}

/** May a proactive nudge fire for this session right now? Read-only. */
export function nudgeAllowed(sessionId, now = Date.now()) {
  const { log } = loadBudget(now);
  if (log.length >= NUDGES_PER_DAY) return false;
  return log.filter((n) => n.session === sessionId).length < NUDGES_PER_SESSION;
}

/** Spend one nudge from the shared budget. */
export function recordNudge(sessionId, kind, now = Date.now()) {
  const state = loadBudget(now);
  state.log.push({ session: sessionId, kind, ts: now });
  writeStateAtomic(budgetFile(), state);
}

/** Read + JSON.parse a state file, returning `fallback` on any failure. */
export function loadJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

/**
 * Atomically persist state: write to a unique temp file, then rename over the
 * target (rename is atomic on the same filesystem). Prevents a crash or a
 * concurrent hook run from leaving a half-written, unparseable state file.
 * Best-effort: cleans up the temp file and swallows errors so a hook never fails
 * the user's action over a state write.
 */
export function writeStateAtomic(file, state) {
  try {
    const dir = dirname(file);
    mkdirSync(dir, { recursive: true });
    const tmp = join(
      dir,
      `.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
    );
    try {
      writeFileSync(tmp, JSON.stringify(state), "utf8");
      renameSync(tmp, file);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
  } catch {
    /* best-effort */
  }
}

/**
 * Strip control characters and collapse whitespace in catalog-derived text
 * before it goes into an injected nudge. Defensive against scraped name/
 * description fields that carry markup or newlines.
 */
export function cleanText(s) {
  let out = "";
  for (const ch of String(s ?? "")) {
    const code = ch.codePointAt(0);
    // Drop C0 controls (0x00-0x1f) and DEL (0x7f); keep everything else.
    out += code <= 0x1f || code === 0x7f ? " " : ch;
  }
  return out.replace(/\s+/g, " ").trim();
}
