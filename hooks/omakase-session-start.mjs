#!/usr/bin/env node
/**
 * Omakase session-start nudge — SessionStart hook (deterministic onboarding & pruning).
 *
 * Thin CLI adapter around hooks/engine.mjs (`evaluateSessionStart`) so Claude Code
 * hooks and MCP Prompts share one single source of truth.
 *
 * State: ~/.claude/omakase-state/{session,prune,nudges}.json (no network, no telemetry)
 * Tunables: OMAKASE_SESSION_COOLDOWN_HOURS (default 24; set 0 to fire every start)
 * Budget:   onboarding and prune share one "start" nudge per session that does not
 *           use up the suggest/repetition allowances; it still counts toward
 *           OMAKASE_NUDGES_PER_SESSION (default 3, 0 = every nudge off).
 */

import { readStdin, trace, cwdHash, hookVia } from "./_shared.mjs";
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

  const source = String(input.source || "startup");
  const sessionId = String(input.session_id || "default");
  const started = performance.now();
  const decision = evaluateSessionStart({ source, sessionId, commit: true });
  trace("hook:SessionStart", {
    session: sessionId,
    cwd: cwdHash(input.cwd),
    via: hookVia(),
    source,
    branch: decision.reason,
    nudge: decision.shouldNudge ? decision.type : undefined,
    skill: decision.skillId,
    evalMs: Math.round(performance.now() - started),
    ms: Math.round(performance.now()),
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
