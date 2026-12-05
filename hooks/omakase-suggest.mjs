#!/usr/bin/env node
/**
 * Omakase proactive suggester — UserPromptSubmit hook.
 *
 * Distinct from two other paths:
 *   - omakase-repetition.mjs (PostToolUse): nudges after a task REPEATS 3x.
 *   - propose_new_skill (MCP tool): DRAFTS a brand-new skill when nothing exists.
 *
 * This hook reads each user prompt and, only when a well-established skill the
 * user does not have clearly matches what they are asking for, injects a
 * one-shot hint telling Claude it may offer it.
 *
 * Silence is the default. Every guard exists because the first version nudged in
 * 199 of 200 sessions and nobody ever said yes:
 *   - relevance + quality gate (pickSuggestion in retrieval.mjs — read its header)
 *   - one shared nudge budget with the repetition hook: 1 per session, 3 per day
 *   - a skill shown once is not shown again for 30 days
 *   - never an installed skill (by catalog id OR plain name, symlinks included)
 *   - never a skill the user said "never" to
 *
 * State: ~/.claude/omakase-state/{suggest,nudges}.json. No network, no telemetry.
 * Tunables: OMAKASE_SUGGEST_MIN_INSTALLS / _MIN_STARS (quality floor),
 *           OMAKASE_SUGGEST_REPEAT_DAYS (default 30),
 *           OMAKASE_NUDGES_PER_SESSION / OMAKASE_NUDGES_PER_DAY (shared budget).
 */

import { join } from "node:path";
import {
  readStdin,
  stateDir,
  loadCatalogEntries,
  loadJson,
  writeStateAtomic,
  cleanText,
  declinedIds,
  installedSkillNames,
  isInstalled,
  nudgeAllowed,
  recordNudge,
} from "./_shared.mjs";
import { pickSuggestion, PROACTIVE_DEFAULTS } from "./retrieval.mjs";

const MIN_PROMPT_CHARS = 12;
const MAX_SEEN = 500;

function envNum(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}
const REPEAT_MS = envNum("OMAKASE_SUGGEST_REPEAT_DAYS", 30) * 24 * 60 * 60 * 1000;

function main() {
  let input;
  try {
    input = JSON.parse(readStdin() || "{}");
  } catch {
    process.exit(0);
  }

  const prompt = String(input.prompt || "").trim();
  // Slash commands are instructions to the harness, not a description of work.
  if (prompt.length < MIN_PROMPT_CHARS || prompt.startsWith("/")) process.exit(0);

  // Budget first: it is a tiny file, and on most prompts it lets us exit
  // without parsing the multi-megabyte catalog at all.
  const sessionId = String(input.session_id || "default");
  const now = Date.now();
  if (!nudgeAllowed(sessionId, now)) process.exit(0);

  const catalog = loadCatalogEntries();
  if (catalog.length === 0) process.exit(0);

  const file = join(stateDir(), "suggest.json");
  const state = loadJson(file, {});
  // id -> last time we suggested it (any session). Older state shapes are ignored.
  const seen = state.seen && typeof state.seen === "object" ? state.seen : {};

  const installed = installedSkillNames();
  const declined = declinedIds();
  const best = pickSuggestion(catalog, prompt, {
    minInstalls: envNum("OMAKASE_SUGGEST_MIN_INSTALLS", PROACTIVE_DEFAULTS.minInstalls),
    minStars: envNum("OMAKASE_SUGGEST_MIN_STARS", PROACTIVE_DEFAULTS.minStars),
    skip: (e) =>
      isInstalled(e, installed) || declined.has(e.id) || now - (seen[e.id] ?? 0) < REPEAT_MS,
  });
  if (!best) process.exit(0);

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

  const e = best.entry;
  const why = best.reasons.slice(0, 3).join(", ");
  const proof = e.verified
    ? "human-verified"
    : `${e.installs.toLocaleString("en-US")} installs on skills.sh`;
  const context =
    `[omakase suggest] The user's request looks related to: ${why}. ` +
    `An established skill (${proof}) matches and is NOT installed: "${cleanText(e.name)}" (id: ${e.id}) — ${cleanText(e.description)} ` +
    `If it genuinely fits what they're doing right now, mention it in ONE sentence with WHY and ask if they ` +
    `want it installed (omakase.install_skill, ask first). If it does not actually fit, say nothing and carry on. ` +
    `Do not show a list; this is a single optional suggestion and the only one this session.`;

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context },
    })
  );
  process.exit(0);
}

main();
