// Content-hash cache for the generated "when would you use this" lines.
//
// Pure helpers only (no network, no model): the generator CLI
// (scripts/generate-when.mjs) and the catalog build both import these. The cache
// is a committed JSON file keyed by a hash of the text the line was written
// from, so
//   - an unchanged entry NEVER costs another model call, even across daily
//     catalog refreshes (the build re-applies the cached line for free);
//   - an entry whose name/description changed gets a new hash, so a stale line
//     is dropped instead of describing the old text.
//
// Cache shape: { "<sha256 hex>": { "en": "...", "ko": "...", "model": "...", "at": "ISO date" } }

import { createHash } from "node:crypto";

/** Bump when the prompt changes in a way that should invalidate every cached line. */
export const WHEN_PROMPT_VERSION = 1;

const MAX_LINE = 160;

/** Hash of exactly the text the line is generated from (+ prompt version). */
export function whenHash(entry) {
  const text = [
    `v${WHEN_PROMPT_VERSION}`,
    String(entry.name ?? "").trim(),
    String(entry.description ?? "").replace(/\s+/g, " ").trim(),
    (entry.tags ?? []).join(","),
  ].join("\u0000");
  return createHash("sha256").update(text).digest("hex");
}

/** A usable line: a non-empty string, one line, within MAX_LINE characters. */
export function cleanLine(value) {
  if (typeof value !== "string") return "";
  const t = value.replace(/\s+/g, " ").trim();
  return t.length >= 6 && t.length <= MAX_LINE ? t : "";
}

/** Parse a model reply into { en, ko }, or null when either line is unusable. */
export function parseWhen(content) {
  if (typeof content !== "string") return null;
  const m = content.match(/\{[\s\S]*?\}/);
  if (!m) return null;
  let obj;
  try {
    obj = JSON.parse(m[0]);
  } catch {
    return null;
  }
  const en = cleanLine(obj?.en);
  const ko = cleanLine(obj?.ko);
  return en && ko ? { en, ko } : null;
}

/**
 * Put cached lines on the entries (a copy; entries are not mutated). An entry keeps
 * a `when` only if its current hash is in the cache — a stale `when` from an older
 * catalog is removed rather than trusted.
 */
export function applyWhenCache(entries, cache) {
  return entries.map((e) => {
    const hit = cache?.[whenHash(e)];
    if (hit?.en && hit?.ko) return { ...e, when: { en: hit.en, ko: hit.ko } };
    if (e.when) {
      const rest = { ...e };
      delete rest.when;
      return rest;
    }
    return e;
  });
}

/** Which entries still need a model call (hash not in the cache), most-installed first. */
export function entriesNeedingWhen(entries, cache, { ids = [], limit = Infinity } = {}) {
  const wanted = ids.length > 0 ? new Set(ids) : null;
  const seen = new Set();
  const todo = [];
  // Most-installed first so the mirror copy that gets the call is the popular one,
  // and a --limit spends itself where users actually look.
  const ordered = [...entries].sort((a, b) => (b.installs ?? 0) - (a.installs ?? 0));
  for (const e of ordered) {
    if (wanted && !wanted.has(e.id)) continue;
    const h = whenHash(e);
    // Entries sharing a hash (mirror copies) need ONE call between them.
    if (cache?.[h] || seen.has(h)) continue;
    seen.add(h);
    todo.push(e);
  }
  return Number.isFinite(limit) ? todo.slice(0, limit) : todo;
}

/**
 * Cost/size estimate WITHOUT calling anything. Token counts are chars/4 — a rough
 * proxy; the real bill depends on the model's tokenizer. Prices are per million
 * tokens and passed in, so a price change is a flag, not a code change.
 */
export function estimateWhenCost(todo, { inPerM = 0.1, outPerM = 0.5, outTokensPerEntry = 90, promptOverheadTokens = 250 } = {}) {
  let inTok = 0;
  for (const e of todo) {
    inTok += promptOverheadTokens + Math.ceil((String(e.name ?? "").length + String(e.description ?? "").length) / 4);
  }
  const outTok = todo.length * outTokensPerEntry;
  const usd = (inTok / 1e6) * inPerM + (outTok / 1e6) * outPerM;
  return { entries: todo.length, inputTokens: inTok, outputTokens: outTok, usd, usdBatch: usd / 2 };
}

export function buildWhenPrompt(entry) {
  return (
    `A user is looking for a Claude skill. Given one skill, write ONE short phrase that says what PURPOSE a ` +
    `person would reach for it for. In English start with "to" or "for" ` +
    `(e.g. "to turn a PDF table into a spreadsheet", "for a stress-tested plan"); do not start with "when". Do not repeat the skill name, ` +
    `do not describe how it works.\n` +
    `Give the sentence in English ("en") and in natural Korean ("ko"), each at most ${MAX_LINE} characters.\n` +
    `Return ONLY a JSON object: {"en": "...", "ko": "..."}. No prose.\n\n` +
    `Skill name: ${entry.name}\n` +
    `Description: ${String(entry.description ?? "").slice(0, 1200)}`
  );
}
