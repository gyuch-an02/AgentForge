// Types for the shared relevance engine (hooks/retrieval.mjs), so the TypeScript
// MCP search tools can import the same pure-JS engine the .mjs hooks use.

export interface RankableEntry {
  id: string;
  name: string;
  description: string;
  tags?: string[];
  category?: string;
  search_terms?: string[];
}

export interface RetrievalIndex<T extends RankableEntry = RankableEntry> {
  entries: T[];
  fields: unknown[];
  df: Map<string, number>;
  N: number;
}

export interface ScoredEntry<T extends RankableEntry = RankableEntry> {
  entry: T;
  score: number;
  reasons: string[];
}

export const STOPWORDS: Set<string>;
export const FIELD_WEIGHTS: Record<string, number>;

export function tokenize(text: string): string[];
export function buildIndex<T extends RankableEntry>(entries: T[]): RetrievalIndex<T>;
export function scoreEntryAt(
  i: number,
  queryTokens: string[],
  index: RetrievalIndex
): { score: number; reasons: string[] };
export function rank<T extends RankableEntry>(
  entries: T[],
  query: string,
  opts?: { limit?: number }
): ScoredEntry<T>[];

export interface ProactiveOptions {
  minInstalls: number;
  minStars: number;
  maxPromptChars: number;
  relaxedMinInstalls: number;
  relaxedMinStars: number;
  absoluteMinInstalls: number;
  absoluteMinStars: number;
}
export interface ProactiveEntry extends RankableEntry {
  verified?: boolean;
  installs?: number;
  stars?: number;
  source_trust?: string;
}
export const PROACTIVE_DEFAULTS: ProactiveOptions;
export function isProactiveQuality(
  entry: ProactiveEntry,
  opts?: Partial<ProactiveOptions>,
  mode?: { relaxed?: boolean }
): boolean;
export function pickSuggestion<T extends ProactiveEntry>(
  entries: T[],
  prompt: string,
  opts?: Partial<ProactiveOptions> & { skip?: (entry: T) => boolean; relaxed?: boolean }
): { entry: T; reasons: string[] } | null;
