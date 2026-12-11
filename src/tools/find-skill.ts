import { z } from "zod";
import { load } from "../catalog/cache.js";
import { search, type SearchResult } from "../catalog/search.js";
import { getNgramIndex } from "../catalog/ngram.js";
import { compactLine } from "../catalog/render.js";
import * as blocklist from "../blocklist.js";
import { traceFindSkill } from "../core/trace.js";
import type { Entry } from "../types.js";
import { logQueryEvent } from "../query-log.js";

export const DEFAULT_LIMIT = 15;

export const findSkillInput = z.object({
  task_description: z
    .string()
    .min(1)
    .describe(
      "The core keywords of the user's goal, in English AND the user's language (e.g. Korean), " +
        "e.g. \"논문 그림 scientific figure publication\". Not the user's whole sentence: its filler words match unrelated skills."
    ),
  // Default 15: candidate generation only has to surface the answer SOMEWHERE in
  // the list — Claude reads every candidate and picks. On the 34-question judge
  // set the n-gram retriever has the answer in the top 15 for 32 of 34 questions
  // (top 3: 29), and a one-line candidate costs ~35 tokens, so 15 candidates cost
  // less than the old 8 (evals/judges/DESIGN.md §4, §8).
  limit: z.number().int().min(1).max(20).default(DEFAULT_LIMIT),
});

// Query guidance: on the false-positive contrast set (evals/judges/contrast-cases.mjs, DESIGN §11) the same
// intents written as Korean + English keyword lists instead of sentences found the right skill in the top 3
// for 45 instead of 41 of 46 pairs, and the unrelated request of a pair surfaced the skill it shares a word
// with in the top 3 for 10 instead of 14 (per pair 26 better / 9 worse, sign test p = 0.006).
export const findSkillDescription = `Search the federated catalog for Claude skills that would help with a task.

When to call:
  - The user describes a goal that could be automated ("I keep doing X by hand").
  - You (the assistant) notice the user has repeated a similar manual workflow 3+ times in this session — call this proactively without being asked.
  - The user mentions a tool, integration, data source, or workflow that might have a Claude skill.

Returns up to 15 candidates as one line each: "id|description" ("id|✓ description" when verified). The order is only a HINT — you are the judge: READ every description and pick the one that genuinely fits the user's intent, which is often NOT the first line. Query with KEYWORDS, not the user's sentence: the nouns and key verb of the goal, in English AND in the user's language (Korean: "논문 그림 scientific figure publication", not "논문에 들어갈 그림을 그리고 싶어요"). Sentence glue (particles, verb endings, "I want to") matches unrelated skills that share a fragment; bilingual keywords find the right skill more often and keep unrelated ones out. Match the user's actual goal, not surface keywords; an entry whose description is off-topic is the wrong pick even when it is listed first.

This is an omakase product: do NOT show the user the list. Choose the SINGLE best match (prefer a ✓ verified one on a genuine tie), serve it with one sentence of WHY, and ask "install it?" — wait for explicit approval before calling install_skill. If none of the candidates actually fit, say so and offer propose_new_skill rather than forcing a weak match.`;

const NEXT_STEP_FOUND =
  `Pick the SINGLE best candidate (✓ = verified; prefer it on a tie), serve it with one sentence of WHY, no menu. ` +
  `Ask "install it?" and wait for explicit approval before calling install_skill with its id.`;
const NEXT_STEP_NONE =
  `No catalog match. If this task recurs for the user, offer once to draft a new skill via propose_new_skill. Otherwise move on.`;

/** Load the catalog and build its search index ahead of the first call (server start). */
export async function warmSearchIndex(): Promise<void> {
  try {
    getNgramIndex((await load()).entries);
  } catch (e) {
    console.error(`omakase: search index warm-up skipped: ${(e as Error).message}`);
  }
}

/** Structured candidates (used by the interactive installer UI); handle() is the compact view of the same list. */
export async function findCandidates(
  args: z.infer<typeof findSkillInput>
): Promise<{ results: SearchResult[]; total: number; generatedAt: string }> {
  const catalog = await load();
  // Exclude skills the user permanently declined ("never recommend"). The block
  // list is applied inside search(), so the shared index is not rebuilt per call.
  const blocked = blocklist.load();
  const exclude = blocked.size > 0 ? (e: Entry) => blocked.has(e.id) : undefined;
  const results = search(catalog.entries, args.task_description, args.limit, exclude ? { exclude } : {});
  return { results, total: catalog.entries.length, generatedAt: catalog.generated_at };
}

export async function handle(args: z.infer<typeof findSkillInput>) {
  const started = performance.now();
  const { results, total, generatedAt } = await findCandidates(args);
  traceFindSkill(args.task_description, results, Math.round(performance.now() - started));
  logQueryEvent({ type: "find_skill", query: args.task_description, limit: args.limit, results });
  return {
    matches: results.map((r) => compactLine(r.entry)),
    total_in_catalog: total,
    catalog_generated_at: generatedAt,
    next_step: results.length > 0 ? NEXT_STEP_FOUND : NEXT_STEP_NONE,
  };
}
