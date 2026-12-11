export function readStdin(): string;
export function claudeConfigDir(): string;
export function stateDir(): string;
export function skillsDir(): string;
export function catalogPath(): string | null;
export function loadCatalogEntries(): Array<{
  id: string;
  name: string;
  description: string;
  tags?: string[];
  verified?: boolean;
  installs?: number;
  stars?: number;
  [key: string]: unknown;
}>;
export function loadHookCatalogIndex(): {
  starterPack: Array<{ id: string; name: string; tags?: string[] }>;
  proactive: Array<{
    id: string;
    name: string;
    description: string;
    tags?: string[];
    category?: string;
    search_terms?: string[];
    verified?: boolean;
    installs?: number;
    stars?: number;
  }>;
};
export function loadJson<T>(file: string, fallback: T): T;
export function writeStateAtomic(file: string, state: unknown): void;
export function cleanText(s: unknown): string;
export function declinedIds(): Set<string>;
export function installedSkillNames(): Set<string>;
export function isInstalled(
  entry: { id: string; name?: string },
  names: Set<string>
): boolean;
export type NudgeKind = "suggest" | "repetition" | "onboarding" | "prune" | (string & {});
export function nudgeGroup(kind: NudgeKind): string;
export function nudgeLimits(): {
  session: number;
  day: number;
  groups: Record<string, number>;
};
export function nudgeBlocked(
  sessionId: string,
  kind: NudgeKind,
  now?: number
): "off" | "day" | "session" | "kind" | null;
export function nudgeAllowed(sessionId: string, kind: NudgeKind, now?: number): boolean;
export function recordNudge(sessionId: string, kind: NudgeKind, now?: number): void;
export function usageFile(): string;
export function pruneFile(): string;
export function loadSkillUsage(): Record<string, number>;
export function recordSkillUsage(skillId: string, now?: number): void;
export function recordPromptSkillUsage(
  prompt: string,
  installed: Set<string>,
  now?: number
): void;
export function recordToolSkillUsage(
  toolName: string,
  toolInput: Record<string, unknown> | undefined,
  now?: number
): boolean;
export function removeSkillUsageState(skillId: string): void;
export function hasRecentRepetition(now?: number, windowMs?: number): boolean;
export function installedReceiptsDir(): string;
export interface PrunableSkill {
  id: string;
  installed_at?: string;
  last_used_at?: string;
  inactive_days: number;
}
export function findPrunableSkills(
  now?: number,
  thresholdDays?: number,
  options?: { starterPackIds?: Set<string> }
): PrunableSkill[];
export function traceEnabled(): boolean;
export function traceFile(): string;
export function trace(event: string, fields?: Record<string, unknown>): void;
export function promptDigest(prompt: unknown): { promptLen: number; promptHash: string };
export function cwdHash(cwd: unknown): string | undefined;
export function hookVia(hookUrl?: string): "plugin" | "manual" | "other";
