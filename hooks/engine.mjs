/**
 * Shared cross-agent hook evaluation engine — single source of truth for BOTH:
 *   - Claude Code CLI hooks (hooks/omakase-session-start.mjs, hooks/omakase-suggest.mjs)
 *   - Standard MCP Prompts (src/core/hooks.ts → src/server.ts)
 *
 * Pure ESM, zero non-builtin deps (must run as bare .mjs from ~/.claude/hooks/omakase/).
 */

import { join } from "node:path";
import {
  stateDir,
  loadJson,
  writeStateAtomic,
  loadCatalogEntries,
  loadHookCatalogIndex,
  cleanText,
  declinedIds,
  installedSkillNames,
  isInstalled,
  findPrunableSkills,
  pruneFile,
  nudgeAllowed,
  recordNudge,
  recordPromptSkillUsage,
  hasRecentRepetition,
} from "./_shared.mjs";
import { pickSuggestion, PROACTIVE_DEFAULTS } from "./retrieval.mjs";

const FRESH_SOURCES = new Set(["startup", "clear"]);
const MIN_PROMPT_CHARS = 12;
const MAX_SEEN = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

function envNum(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function loadSessionState(file) {
  const s = loadJson(file, {});
  return { lastNudgeAt: Number(s.lastNudgeAt) || 0 };
}

/**
 * Evaluate SessionStart onboarding & stale-skill pruning.
 * When `commit` is true (default), persists cooldown / prune / nudge state atomically.
 */
export function evaluateSessionStart(ctx = {}) {
  const source = String(ctx.source ?? "startup");
  if (!FRESH_SOURCES.has(source)) {
    return { shouldNudge: false, reason: "not-fresh-source" };
  }

  const now = ctx.now ?? Date.now();
  const sessionId = String(ctx.sessionId || "default");
  const commit = ctx.commit !== false;
  const cooldownHours =
    ctx.cooldownHours !== undefined
      ? Math.max(0, Number(ctx.cooldownHours) || 0)
      : envNum("OMAKASE_SESSION_COOLDOWN_HOURS", 24);
  const cooldownMs = cooldownHours * 60 * 60 * 1000;

  const sessionFile = join(stateDir(), "session.json");
  const sessionState = loadSessionState(sessionFile);

  // Cooldown applies consistently to BOTH onboarding and pruning nudges.
  if (cooldownMs > 0 && now - sessionState.lastNudgeAt < cooldownMs) {
    return { shouldNudge: false, reason: "cooldown" };
  }

  const { starterPack: pack } = loadHookCatalogIndex();
  const names = installedSkillNames();
  // A staple the user chose "never recommend" for is done, not missing
  // (recommend_skills excludes it too) — otherwise onboarding never ends.
  const declined = declinedIds();
  const packComplete =
    pack.length > 0 && pack.every((e) => isInstalled(e, names) || declined.has(String(e.id)));

  // Clearing the plates does not wait for a complete starter pack: someone who
  // skipped a staple still accumulates skills they stopped using. A brand-new
  // user has no 30-day-old installs, so onboarding still comes first for them.
  const starterPackIds = new Set(pack.map((e) => String(e.id).toLowerCase()));
  // No starter pack in sight (catalog unreadable) means staples can't be told
  // apart, and one must never be offered for removal.
  const prunable = pack.length > 0 ? findPrunableSkills(now, 30, { starterPackIds }) : [];
  const pFile = pruneFile();
  const pruneState = loadJson(pFile, {});
  const candidate = prunable.find((p) => {
    const lastOffered = Number(pruneState[p.id]) || 0;
    return now - lastOffered >= 30 * DAY_MS;
  });

  if (candidate && nudgeAllowed(sessionId, "prune", now)) {
    const additionalContext =
      `[omakase session-start] Prune check: The skill "${candidate.id}" was installed over 30 days ago ` +
      `and has been inactive for ${candidate.inactive_days} days. Before other work, ask the user in one gentle sentence: ` +
      `"You haven't used the '${candidate.id}' skill in over a month. Would you like to uninstall it (omakase.uninstall_skill id='${candidate.id}') ` +
      `to keep your workspace clean, or keep it?" If they choose to keep it, do nothing. Serve at most one nudge.`;

    if (commit) {
      pruneState[candidate.id] = now;
      writeStateAtomic(pFile, pruneState);
      sessionState.lastNudgeAt = now;
      writeStateAtomic(sessionFile, sessionState);
      recordNudge(sessionId, "prune", now);
    }

    return {
      shouldNudge: true,
      reason: "prune",
      type: "prune",
      skillId: candidate.id,
      additionalContext,
    };
  }

  if (packComplete) {
    return { shouldNudge: false, reason: "pack-complete" };
  }
  if (!nudgeAllowed(sessionId, "onboarding", now)) {
    return { shouldNudge: false, reason: "budget" };
  }

  const additionalContext =
    "[omakase session-start] A new session just started. If the user's first message already " +
    "asks for a specific skill or describes a recurring manual workflow (e.g., 'every week I...', " +
    "'I always have to...', 'I keep doing X by hand'), skip starter pack onboarding for now and " +
    "handle that specific workflow directly (call omakase.find_skill with core keywords in English and the user's language, and " +
    "serve one matching pick). Otherwise, run the omakase-chef skill's *Session start* routine ONCE: " +
    "call omakase.list_installed_skills and follow its `next_step` field (for a brand-new user or " +
    "starter-pack gap, call omakase.recommend_skills with NO context). Serve at most one nudge; " +
    "never a menu beyond the starter-pack checklist; install nothing without explicit approval.";

  if (commit) {
    sessionState.lastNudgeAt = now;
    writeStateAtomic(sessionFile, sessionState);
    recordNudge(sessionId, "onboarding", now);
  }

  return {
    shouldNudge: true,
    reason: "onboarding",
    type: "onboarding",
    additionalContext,
  };
}

/**
 * Evaluate UserPromptSubmit: track skill usage and optionally emit one proactive
 * skill suggestion when an uninstalled, non-declined catalog skill clearly fits.
 */
export function evaluatePromptSubmit(ctx = {}) {
  const prompt = String(ctx.prompt ?? "").trim();
  const sessionId = String(ctx.sessionId || "default");
  const now = ctx.now ?? Date.now();
  const commit = ctx.commit !== false;
  const installed = installedSkillNames();

  if (commit) {
    recordPromptSkillUsage(prompt, installed, now);
  }

  // Slash commands and `!` shell pass-throughs are instructions to the harness, not a description of work.
  if (prompt.length < MIN_PROMPT_CHARS) {
    return { shouldNudge: false, reason: "too-short" };
  }
  if (prompt.startsWith("/") || prompt.startsWith("!")) {
    return { shouldNudge: false, reason: "command" };
  }

  // Budget first: tiny file lets us skip parsing the multi-MB catalog on most
  // prompts. Only the suggest allowance (and the session total) matter here —
  // an onboarding or repetition nudge earlier in the session does not block it.
  if (!nudgeAllowed(sessionId, "suggest", now)) {
    return { shouldNudge: false, reason: "budget" };
  }

  const minInstalls = envNum("OMAKASE_SUGGEST_MIN_INSTALLS", PROACTIVE_DEFAULTS.minInstalls);
  const minStars = envNum("OMAKASE_SUGGEST_MIN_STARS", PROACTIVE_DEFAULTS.minStars);
  const useCompactIndex =
    minInstalls >= PROACTIVE_DEFAULTS.absoluteMinInstalls &&
    minStars >= PROACTIVE_DEFAULTS.absoluteMinStars;
  const catalog = useCompactIndex ? loadHookCatalogIndex().proactive : loadCatalogEntries();
  if (catalog.length === 0) {
    return { shouldNudge: false, reason: "no-catalog" };
  }

  const repeatMs = envNum("OMAKASE_SUGGEST_REPEAT_DAYS", 30) * DAY_MS;
  const file = join(stateDir(), "suggest.json");
  const state = loadJson(file, {});
  const seen = state.seen && typeof state.seen === "object" ? state.seen : {};
  const declined = declinedIds();
  const relaxed = ctx.relaxed !== undefined ? Boolean(ctx.relaxed) : hasRecentRepetition(now);

  const gate = { minInstalls, minStars, relaxed };
  const best = pickSuggestion(catalog, prompt, {
    ...gate,
    skip: (e) =>
      isInstalled(e, installed) || declined.has(e.id) || now - (seen[e.id] ?? 0) < repeatMs,
  });
  if (!best) {
    // "below-gate": nothing in the catalog cleared the quality floor + phrase
    // match. "skipped": something did, but it is installed, declined, or was
    // shown within the repeat window. Telling them apart costs a second pass,
    // so only when someone is tracing.
    const skipped = ctx.explain === true && pickSuggestion(catalog, prompt, gate) !== null;
    return { shouldNudge: false, reason: skipped ? "skipped" : "below-gate", relaxed };
  }

  if (commit) {
    seen[best.entry.id] = now;
    const ids = Object.keys(seen);
    if (ids.length > MAX_SEEN) {
      ids
        .sort((a, b) => seen[a] - seen[b])
        .slice(0, ids.length - MAX_SEEN)
        .forEach((id) => delete seen[id]);
    }
    writeStateAtomic(file, { seen });
    recordNudge(sessionId, "suggest", now);
  }

  const e = best.entry;
  const why = best.reasons.slice(0, 3).join(", ");
  const proof = e.verified
    ? "human-verified"
    : `${(e.installs ?? 0).toLocaleString("en-US")} installs on skills.sh`;
  const additionalContext =
    `[omakase suggest] The user's request looks related to: ${why}. ` +
    `An established skill (${proof}) matches and is NOT installed: "${cleanText(e.name)}" (id: ${e.id}) — ${cleanText(e.description)} ` +
    `If it genuinely fits what they're doing right now, mention it in ONE sentence with WHY and ask if they ` +
    `want it installed (omakase.install_skill, ask first). If it does not actually fit, say nothing and carry on. ` +
    `Do not show a list; this is a single optional suggestion and the only one this session.`;

  return {
    shouldNudge: true,
    reason: "suggest",
    relaxed,
    type: "suggest",
    skillId: e.id,
    additionalContext,
  };
}
