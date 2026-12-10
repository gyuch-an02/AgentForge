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
  appendFileSync,
  renameSync,
  rmSync,
  mkdirSync,
  existsSync,
  readdirSync,
  statSync,
  realpathSync,
} from "node:fs";
import { createHash } from "node:crypto";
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

/** Claude config root: CLAUDE_CONFIG_DIR if set, else ~/.claude. */
export function claudeConfigDir() {
  const custom = process.env["CLAUDE_CONFIG_DIR"]?.trim();
  return custom ? custom : join(homedir(), ".claude");
}

/** Directory all hook state lives in: <CLAUDE_CONFIG_DIR>/omakase-state. */
export function stateDir() {
  return join(claudeConfigDir(), "omakase-state");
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

const HOOK_INDEX_VERSION = 1;
const HOOK_INDEX_MIN_INSTALLS = 50;
const HOOK_INDEX_MIN_STARS = 20;

function projectHookEntry(e) {
  const out = {
    id: e.id,
    name: e.name,
    description: e.description,
  };
  if (Array.isArray(e.tags) && e.tags.length > 0) out.tags = e.tags;
  if (e.category) out.category = e.category;
  if (Array.isArray(e.search_terms) && e.search_terms.length > 0) out.search_terms = e.search_terms;
  if (e.verified) out.verified = true;
  if (typeof e.installs === "number" && e.installs > 0) out.installs = e.installs;
  if (typeof e.stars === "number" && e.stars > 0) out.stars = e.stars;
  return out;
}

/**
 * Load a compact, mtime+size-validated derived index of the catalog for hooks.
 * Contains ONLY starter-pack entries and proactive-eligible entries
 * (verified || installs >= 50 && stars >= 20) with the 9 fields hooks read,
 * cutting per-prompt parse payload by ~15x (~8 MB -> ~500 KB) with identical
 * retrieval results. Falls back cleanly if the index cannot be read/written.
 */
export function loadHookCatalogIndex() {
  const p = catalogPath();
  if (!p) return { starterPack: [], proactive: [] };
  let st;
  try {
    st = statSync(p);
  } catch {
    return { starterPack: [], proactive: [] };
  }

  const idxFile = join(stateDir(), "catalog-hook-index.json");
  const cached = loadJson(idxFile, null);
  if (
    cached &&
    cached.version === HOOK_INDEX_VERSION &&
    cached.sourcePath === p &&
    cached.mtimeMs === st.mtimeMs &&
    cached.size === st.size &&
    Array.isArray(cached.starterPack) &&
    Array.isArray(cached.proactive)
  ) {
    return { starterPack: cached.starterPack, proactive: cached.proactive };
  }

  const entries = loadCatalogEntries();
  const starterPack = [];
  const proactive = [];
  for (const e of entries) {
    if (!e || !e.id) continue;
    const isPack = Array.isArray(e.tags) && e.tags.includes("starter-pack");
    const isProactive =
      Boolean(e.verified) ||
      ((e.installs ?? 0) >= HOOK_INDEX_MIN_INSTALLS && (e.stars ?? 0) >= HOOK_INDEX_MIN_STARS);
    if (isPack) starterPack.push({ id: e.id, name: e.name, tags: e.tags });
    if (isProactive) proactive.push(projectHookEntry(e));
  }

  writeStateAtomic(idxFile, {
    version: HOOK_INDEX_VERSION,
    sourcePath: p,
    mtimeMs: st.mtimeMs,
    size: st.size,
    starterPack,
    proactive,
  });

  return { starterPack, proactive };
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
export function skillsDir() {
  return process.env["CLAUDE_OMAKASE_SKILLS_DIR"] || join(claudeConfigDir(), "skills");
}

export function installedSkillNames() {
  const names = new Set();
  const addDir = (dir) => {
    try {
      for (const n of readdirSync(dir)) if (!n.startsWith(".")) names.add(n.toLowerCase());
    } catch {
      /* missing dir → nothing installed there */
    }
  };
  addDir(skillsDir());
  // Skills that ship inside Claude Code plugins never touch ~/.claude/skills.
  // Without this the hook announced "NOT installed" for skills the user was
  // invoking by slash command (/impeccable, /frontend-design).
  const plugins = loadJson(join(claudeConfigDir(), "plugins", "installed_plugins.json"), null);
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

// Unprompted nudges (session-start, suggest, repetition hooks) are rationed per
// session, BY KIND, under one session-wide ceiling:
//
//   suggest     OMAKASE_SUGGEST_PER_SESSION     (default 1)
//   repetition  OMAKASE_REPETITION_PER_SESSION  (default 1)
//   start       onboarding + prune share 1 per session (the SessionStart hook
//               also has its own 24h cooldown); NOT counted against the
//               suggest/repetition allowances
//   total       OMAKASE_NUDGES_PER_SESSION      (default 3) — every kind counts.
//               0 turns every nudge off (bot profiles); 1 restores the old
//               single shared budget ("first nudge of any kind wins").
//
// One shared budget of 1 let a weak suggestion spend the session's only nudge
// and silence a real repetition signal, and let onboarding crowd out the first
// suggestion for a new user (job 1410/1412 measurements, DESIGN.md §13–14).
// There is no daily cap by default: a day of many short sessions should not go
// silent after the third one (OMAKASE_NUDGES_PER_DAY re-enables a rolling 24h
// cap over all kinds).
//
// nudges.json keeps the format it always had — {log: [{session, kind, ts}]} —
// so a file written by an older version reads fine; entries without a known
// kind still count toward the session total.
const DAY_MS = 24 * 60 * 60 * 1000;
const START_KINDS = new Set(["onboarding", "prune"]);

function envCount(name, fallback) {
  const raw = process.env[name];
  // Unset or blank means "use the default" — Number("") is 0, which would
  // silently turn a blank variable into "never nudge".
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** The budget group a nudge kind is counted in. */
export function nudgeGroup(kind) {
  const k = String(kind ?? "");
  return START_KINDS.has(k) ? "start" : k;
}

/**
 * Effective limits, read from the environment on every call (cheap; lets tests
 * and long-lived processes see changes). Unknown kinds get 1 per session.
 */
export function nudgeLimits() {
  return {
    session: envCount("OMAKASE_NUDGES_PER_SESSION", 3),
    day: envCount("OMAKASE_NUDGES_PER_DAY", Infinity),
    groups: {
      suggest: envCount("OMAKASE_SUGGEST_PER_SESSION", 1),
      repetition: envCount("OMAKASE_REPETITION_PER_SESSION", 1),
      start: 1,
    },
  };
}

const budgetFile = () => join(stateDir(), "nudges.json");

function loadBudget(now) {
  const s = loadJson(budgetFile(), {});
  const log = Array.isArray(s?.log) ? s.log : [];
  // Rolling 24h, so nothing is keyed on a calendar day / timezone. Drop
  // anything that is not a well-formed record instead of failing on it.
  return {
    log: log.filter(
      (n) => n && typeof n === "object" && Number.isFinite(Number(n.ts)) && now - Number(n.ts) < DAY_MS
    ),
  };
}

/**
 * Why a `kind` nudge may not fire for this session right now, or null if it
 * may. Read-only. Reasons: "off" (session total is 0), "day", "session",
 * "kind".
 */
export function nudgeBlocked(sessionId, kind, now = Date.now()) {
  const limits = nudgeLimits();
  if (limits.session <= 0) return "off";
  const group = nudgeGroup(kind);
  const groupLimit = limits.groups[group] ?? 1;
  if (groupLimit <= 0) return "kind";
  const { log } = loadBudget(now);
  if (log.length >= limits.day) return "day";
  const mine = log.filter((n) => n.session === sessionId);
  if (mine.length >= limits.session) return "session";
  if (mine.filter((n) => nudgeGroup(n.kind) === group).length >= groupLimit) return "kind";
  return null;
}

/** May a `kind` nudge fire for this session right now? Read-only. */
export function nudgeAllowed(sessionId, kind, now = Date.now()) {
  return nudgeBlocked(sessionId, kind, now) === null;
}

/** Spend one `kind` nudge from this session's budget. */
export function recordNudge(sessionId, kind, now = Date.now()) {
  const state = loadBudget(now);
  state.log.push({ session: sessionId, kind, ts: now });
  writeStateAtomic(budgetFile(), state);
}

// ---------------------------------------------------------------------------
// Opt-in local trace (OMAKASE_TRACE=1). One JSON object per line in
// <stateDir>/trace.jsonl, recording which hook/tool ran, which branch it ended
// in, and how long it took — so "does the nudge actually reach the user, and
// does it lead anywhere" can be measured on a real machine. Never sent
// anywhere, never written to stdout (hook stdout is Claude's input; the MCP
// server's stdout is the JSON-RPC stream). Prompts are NOT stored: only their
// length and a short hash (promptDigest). See evals/judges/DESIGN.md §13.
// ---------------------------------------------------------------------------

const TRACE_MAX_BYTES_DEFAULT = 2 * 1024 * 1024;

export function traceEnabled() {
  return process.env["OMAKASE_TRACE"] === "1";
}

export function traceFile() {
  return join(stateDir(), "trace.jsonl");
}

/**
 * Append one trace record. No-op unless OMAKASE_TRACE=1. When the file passes
 * OMAKASE_TRACE_MAX_BYTES (default 2 MB) it is rotated to trace.1.jsonl,
 * replacing the previous rotation — at most ~2x the cap on disk. Best-effort:
 * a trace failure never breaks the hook or the tool.
 */
export function trace(event, fields = {}) {
  if (!traceEnabled()) return;
  try {
    const file = traceFile();
    mkdirSync(dirname(file), { recursive: true });
    const max = envCount("OMAKASE_TRACE_MAX_BYTES", TRACE_MAX_BYTES_DEFAULT);
    try {
      if (statSync(file).size >= max) renameSync(file, join(dirname(file), "trace.1.jsonl"));
    } catch {
      /* no file yet */
    }
    const line = JSON.stringify({ ts: new Date().toISOString(), event, pid: process.pid, ...fields });
    appendFileSync(file, line + "\n", "utf8");
  } catch {
    /* best-effort */
  }
}

/**
 * What the trace keeps of a user prompt: its length and the first 16 hex chars
 * of its sha256 (to count repeats / join against the local history.jsonl at
 * report time). Never the text itself.
 */
export function promptDigest(prompt) {
  const text = String(prompt ?? "").trim();
  return {
    promptLen: [...text].length,
    promptHash: createHash("sha256").update(text).digest("hex").slice(0, 16),
  };
}

/** Short hash of a working directory — lets the report pair hook and MCP events of one project. */
export function cwdHash(cwd) {
  if (!cwd) return undefined;
  return createHash("sha256").update(String(cwd)).digest("hex").slice(0, 10);
}

/**
 * Where this hook file was loaded from: "plugin" when it sits under
 * CLAUDE_PLUGIN_ROOT, "manual" for the ~/.claude/hooks/omakase copy written by
 * the installer, else "other" (a checkout, a test). Two lines for one event
 * with different `via` = the hook is registered twice.
 */
export function hookVia(hookUrl = import.meta.url) {
  let file;
  try {
    file = fileURLToPath(hookUrl);
  } catch {
    return "other";
  }
  // import.meta.url is already symlink-resolved; the roots may not be
  // (a plugins dir symlinked into another profile), so resolve them too.
  const norm = (p) => {
    let real = p;
    try {
      real = realpathSync(p);
    } catch {
      /* keep as given */
    }
    return real.replace(/\\/g, "/").replace(/\/+$/, "");
  };
  const here = norm(file);
  const root = process.env["CLAUDE_PLUGIN_ROOT"];
  if (root && here.startsWith(norm(root) + "/")) return "plugin";
  if (here.startsWith(norm(join(claudeConfigDir(), "hooks", "omakase")) + "/")) return "manual";
  return "other";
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

export function usageFile() {
  return join(stateDir(), "usage.json");
}

export function pruneFile() {
  return join(stateDir(), "prune.json");
}

export function loadSkillUsage() {
  const data = loadJson(usageFile(), {});
  return data && typeof data === "object" ? data : {};
}

export function recordSkillUsage(skillId, now = Date.now()) {
  if (!skillId || typeof skillId !== "string") return;
  const id = skillId.toLowerCase().trim();
  if (!id) return;
  const usage = loadSkillUsage();
  usage[id] = now;
  writeStateAtomic(usageFile(), usage);
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Record usage from a UserPromptSubmit prompt:
 * - Slash commands (`/skill` or `/plugin:skill`) match exact command name.
 * - Free-text prompts use word/identifier boundaries so "art" never matches "start".
 */
export function recordPromptSkillUsage(prompt, installed, now = Date.now()) {
  const text = String(prompt ?? "").trim();
  if (!text || !installed || installed.size === 0) return;

  if (text.startsWith("/")) {
    const rawCmd = text.slice(1).split(/\s+/)[0]?.toLowerCase() ?? "";
    if (!rawCmd) return;
    const shortCmd = rawCmd.includes(":") ? rawCmd.split(":").pop() : rawCmd;
    if (installed.has(rawCmd)) recordSkillUsage(rawCmd, now);
    else if (shortCmd && installed.has(shortCmd)) recordSkillUsage(shortCmd, now);
    return;
  }

  const lowerPrompt = text.toLowerCase();
  for (const name of installed) {
    if (name.length < 3) continue;
    const re = new RegExp(`(?:^|[^a-z0-9가-힣_-])${escapeRegex(name)}(?:$|[^a-z0-9가-힣_-])`);
    if (re.test(lowerPrompt)) {
      recordSkillUsage(name, now);
    }
  }
}

/**
 * Record real skill usage from Claude Code PostToolUse events:
 * - `Skill` tool calls capture natural-language auto-triggered skills accurately.
 * - `Read` calls against `<skillsDir>/<id>/SKILL.md` capture manual reads.
 */
export function recordToolSkillUsage(toolName, toolInput, now = Date.now()) {
  if (!toolInput || typeof toolInput !== "object") return false;

  if (toolName === "Skill") {
    const raw = String(toolInput.skill ?? "").trim().toLowerCase();
    if (!raw) return false;
    recordSkillUsage(raw, now);
    if (raw.includes(":")) {
      const shortName = raw.split(":").pop();
      if (shortName) recordSkillUsage(shortName, now);
    }
    return true;
  }

  if (toolName === "Read") {
    const filePath = String(toolInput.file_path ?? toolInput.path ?? "").replace(/\\/g, "/");
    if (!filePath) return false;
    const root = skillsDir().replace(/\\/g, "/").replace(/\/+$/, "");
    let rel = "";
    if (filePath.startsWith(`${root}/`)) {
      rel = filePath.slice(root.length + 1);
    } else {
      const marker = "/.claude/skills/";
      const idx = filePath.indexOf(marker);
      if (idx >= 0) rel = filePath.slice(idx + marker.length);
    }
    const id = rel.split("/")[0]?.trim();
    if (id && !id.startsWith(".")) {
      recordSkillUsage(id, now);
      return true;
    }
  }

  return false;
}

/** Clean up usage & prune tracking entries for a skill that was uninstalled. */
export function removeSkillUsageState(skillId) {
  if (!skillId || typeof skillId !== "string") return;
  const id = skillId.toLowerCase().trim();
  if (!id) return;

  const usage = loadSkillUsage();
  if (id in usage) {
    delete usage[id];
    writeStateAtomic(usageFile(), usage);
  }
  const prune = loadJson(pruneFile(), {});
  if (prune && typeof prune === "object" && id in prune) {
    delete prune[id];
    writeStateAtomic(pruneFile(), prune);
  }
}

/** True when PostToolUse recently detected a recurring workflow pattern. */
export function hasRecentRepetition(now = Date.now(), windowMs = 15 * 60 * 1000) {
  const rep = loadJson(join(stateDir(), "repetition.json"), null);
  const ts = Number(rep?.lastRepetitionAt) || 0;
  return ts > 0 && now - ts >= 0 && now - ts <= windowMs;
}

export function installedReceiptsDir() {
  const base = process.env["XDG_DATA_HOME"] ?? join(homedir(), ".local", "share");
  return join(base, "claude-omakase", "installed");
}

export function findPrunableSkills(now = Date.now(), thresholdDays = 30, options = {}) {
  const thresholdMs = thresholdDays * 24 * 60 * 60 * 1000;
  const receiptsDir = installedReceiptsDir();
  const rootSkillsDir = skillsDir();
  const usage = loadSkillUsage();
  const starterPackIds =
    options.starterPackIds ??
    new Set(
      loadCatalogEntries()
        .filter((e) => (e.tags ?? []).includes("starter-pack"))
        .map((e) => String(e.id).toLowerCase())
    );
  const prunable = [];
  // Usage is only recorded where the hooks run, and only since 0.9.0. With no
  // record at all, "unused" and "untracked" look the same, so offer nothing; and
  // never call a skill idle for longer than we have been watching.
  const tracked = Object.values(usage).map(Number).filter((t) => t > 0);
  if (tracked.length === 0) return [];
  const watchingSince = Math.min(...tracked);

  try {
    if (!existsSync(receiptsDir)) return [];
    const files = readdirSync(receiptsDir);
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const receiptPath = join(receiptsDir, file);
      const receipt = loadJson(receiptPath, null);
      if (!receipt || !receipt.id || receipt.id === "omakase-chef") continue;

      const lowerId = String(receipt.id).toLowerCase();
      // Never suggest pruning starter-pack staples (would cause an uninstall → onboarding loop).
      if (starterPackIds.has(lowerId)) continue;
      // Only suggest pruning skills that still exist on disk (skip orphaned receipts).
      if (!existsSync(join(rootSkillsDir, receipt.id))) continue;

      const installedAt = new Date(receipt.installed_at || 0).getTime();
      if (!installedAt || now - installedAt < thresholdMs) continue;

      const snapshotName = String(receipt.entry_snapshot?.name ?? "").toLowerCase();
      const lastUsedAt = Math.max(
        installedAt,
        watchingSince,
        Number(usage[lowerId]) || 0,
        snapshotName ? Number(usage[snapshotName]) || 0 : 0
      );
      const inactiveMs = now - lastUsedAt;
      if (inactiveMs >= thresholdMs) {
        prunable.push({
          id: receipt.id,
          installed_at: receipt.installed_at,
          last_used_at: new Date(lastUsedAt).toISOString(),
          inactive_days: Math.floor(inactiveMs / (24 * 60 * 60 * 1000)),
        });
      }
    }
  } catch {
    /* best-effort */
  }

  return prunable;
}
