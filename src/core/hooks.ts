// Cross-agent hook evaluation facade.
// Delegates directly to the zero-dep shared engine in hooks/engine.mjs so
// Claude Code CLI hooks and MCP Prompts always execute identical logic and
// honor the same cooldown, budget, decline, and install filters.

export {
  evaluateSessionStart,
  evaluatePromptSubmit,
  type HookEventContext,
  type HookDecision,
} from "../../hooks/engine.mjs";
