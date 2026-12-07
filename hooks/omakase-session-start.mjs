#!/usr/bin/env node
/**
 * Omakase session-start nudge — SessionStart hook (deterministic onboarding & pruning).
 *
 * Thin CLI adapter around hooks/engine.mjs (`evaluateSessionStart`) so Claude Code
 * hooks and MCP Prompts share one single source of truth.
 *
 * State: ~/.claude/omakase-state/{session,prune,nudges}.json (no network, no telemetry)
 * Tunables: OMAKASE_SESSION_COOLDOWN_HOURS (default 24; set 0 to fire every start)
 */

import { readStdin } from "./_shared.mjs";
import { evaluateSessionStart } from "./engine.mjs";

function main() {
  let input;
  try {
    input = JSON.parse(readStdin() || "{}");
  } catch {
    process.exit(0);
  }
  // `null` / a bare number is valid JSON but not a hook payload.
  if (!input || typeof input !== "object") process.exit(0);

  const decision = evaluateSessionStart({
    source: String(input.source || "startup"),
    sessionId: String(input.session_id || "default"),
    commit: true,
  });

  if (decision.shouldNudge && decision.additionalContext) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext: decision.additionalContext,
        },
      })
    );
  }
  process.exit(0);
}

main();
