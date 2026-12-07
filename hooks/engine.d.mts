export interface HookEventContext {
  eventName?: "SessionStart" | "UserPromptSubmit" | "PostToolUse";
  prompt?: string;
  toolName?: string;
  toolInput?: Record<string, unknown>;
  sessionId?: string;
  source?: string;
  now?: number;
  commit?: boolean;
  cooldownHours?: number;
  relaxed?: boolean;
}

export interface HookDecision {
  shouldNudge: boolean;
  type?: "onboarding" | "prune" | "suggest" | "repetition";
  additionalContext?: string;
  skillId?: string;
}

export function evaluateSessionStart(ctx?: Partial<HookEventContext>): HookDecision;
export function evaluatePromptSubmit(ctx?: Partial<HookEventContext>): HookDecision;
