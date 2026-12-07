#!/usr/bin/env node
/**
 * Omakase proactive suggester — UserPromptSubmit hook.
 *
 * Thin CLI adapter around hooks/engine.mjs (`evaluatePromptSubmit`) so Claude Code
 * hooks and MCP Prompts share one single source of truth.
 *
 * State: ~/.claude/omakase-state/{suggest,nudges,usage}.json. No network, no telemetry.
 * Tunables: OMAKASE_SUGGEST_MIN_INSTALLS / _MIN_STARS (quality floor),
 *           OMAKASE_SUGGEST_REPEAT_DAYS (default 30),
 *           OMAKASE_NUDGES_PER_SESSION / OMAKASE_NUDGES_PER_DAY (shared budget).
 */

import { readStdin } from "./_shared.mjs";
import { evaluatePromptSubmit } from "./engine.mjs";

function main() {
  let input;
  try {
    input = JSON.parse(readStdin() || "{}");
  } catch {
    process.exit(0);
  }
  // `null` / a bare number is valid JSON but not a hook payload.
  if (!input || typeof input !== "object") process.exit(0);

  const decision = evaluatePromptSubmit({
    prompt: String(input.prompt || ""),
    sessionId: String(input.session_id || "default"),
    commit: true,
  });

  if (decision.shouldNudge && decision.additionalContext) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "UserPromptSubmit",
          additionalContext: decision.additionalContext,
        },
      })
    );
  }
  process.exit(0);
}

main();
