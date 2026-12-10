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
 *           OMAKASE_SUGGEST_PER_SESSION (default 1) for this hook's own allowance,
 *           OMAKASE_NUDGES_PER_SESSION (default 3 over all hooks; 0 = off) /
 *           OMAKASE_NUDGES_PER_DAY (default unlimited) for the shared ceilings
 *           (see the budget block in _shared.mjs); OMAKASE_TRACE=1 for the local trace.
 */

import { readStdin, trace, traceEnabled, promptDigest, cwdHash, hookVia } from "./_shared.mjs";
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

  const prompt = String(input.prompt || "");
  const sessionId = String(input.session_id || "default");
  const started = performance.now();
  const decision = evaluatePromptSubmit({ prompt, sessionId, commit: true, explain: traceEnabled() });
  trace("hook:UserPromptSubmit", {
    session: sessionId,
    cwd: cwdHash(input.cwd),
    via: hookVia(),
    branch: decision.reason,
    nudge: decision.shouldNudge ? decision.type : undefined,
    skill: decision.skillId,
    relaxed: decision.relaxed || undefined,
    ...promptDigest(prompt),
    evalMs: Math.round(performance.now() - started),
    ms: Math.round(performance.now()),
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
