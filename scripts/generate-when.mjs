#!/usr/bin/env node
// Build-time generator for each entry's bilingual "when would you use this" line
// (Entry.when). A MAINTAINER step like enrich-catalog.mjs: the model never runs on a
// user's machine, only its cached output ships inside catalog.json.
//
// SAFE BY DEFAULT — with no flag this makes NO model call and spends nothing:
//
//   node scripts/generate-when.mjs                 # plan: how many entries need a line, estimated cost
//   node scripts/generate-when.mjs --apply-cache   # free: write cached lines into catalog.json
//   node scripts/generate-when.mjs --run --limit 100       # PAID: generate 100 lines (needs ANTHROPIC_API_KEY)
//   node scripts/generate-when.mjs --run --ids a,b         # PAID: only these ids
//   node scripts/generate-when.mjs --run                   # PAID: everything still uncached
//
// The cache (scripts/when-cache.json, committed) is keyed by a hash of the entry's text
// (scripts/when-cache.mjs), so re-runs and daily catalog refreshes only pay for NEW or
// CHANGED entries. Design and cost estimate: evals/judges/DESIGN.md §3. The recommended
// order is --run --limit 100, read the lines, then the full run — after a human OK.

import { readFile, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyWhenCache,
  buildWhenPrompt,
  entriesNeedingWhen,
  estimateWhenCost,
  parseWhen,
  whenHash,
} from "./when-cache.mjs";

const MODEL = process.env.OMAKASE_ANTHROPIC_MODEL || "claude-haiku-5-5";
const CONCURRENCY = 4;
const TIMEOUT_MS = 30_000;
const SYSTEM = "You output only a JSON object. No prose, no markdown.";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cachePath = join(root, "scripts", "when-cache.json");
const catalogPath = join(root, "catalog.json");

function readCache() {
  return existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, "utf8")) : {};
}

async function askClaude(client, entry) {
  const res = await client.messages.create(
    {
      model: MODEL,
      max_tokens: 400,
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
      system: SYSTEM,
      messages: [{ role: "user", content: buildWhenPrompt(entry) }],
    },
    { timeout: TIMEOUT_MS }
  );
  return res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
}

async function main() {
  const args = process.argv.slice(2);
  const run = args.includes("--run");
  const applyOnly = args.includes("--apply-cache");
  const limitIdx = args.indexOf("--limit");
  const limit = limitIdx >= 0 ? Number(args[limitIdx + 1]) : Infinity;
  const idsIdx = args.indexOf("--ids");
  const ids = idsIdx >= 0 && args[idsIdx + 1] ? args[idsIdx + 1].split(",") : [];

  const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
  const cache = readCache();
  const todo = entriesNeedingWhen(catalog.entries, cache, { ids, limit });

  if (!run) {
    const est = estimateWhenCost(todo);
    const have = catalog.entries.filter((e) => cache[whenHash(e)]).length;
    console.log(`catalog: ${catalog.entries.length} entries; ${have} already covered by the cache; ${todo.length} unique texts would be generated (mirror copies share one call)`);
    console.log(
      `estimate (no call made): ~${(est.inputTokens / 1e6).toFixed(2)}M input + ~${(est.outputTokens / 1e6).toFixed(2)}M output tokens ` +
        `≈ $${est.usd.toFixed(2)} (batch ≈ $${est.usdBatch.toFixed(2)}) at Haiku-class prices`
    );
    if (applyOnly) {
      const next = { ...catalog, entries: applyWhenCache(catalog.entries, cache) };
      await writeFile(catalogPath, JSON.stringify(next, null, 2) + "\n");
      console.log(`--apply-cache: wrote cached lines into ${catalogPath}`);
    } else {
      console.log("Nothing written. Use --apply-cache (free) or --run (paid, needs ANTHROPIC_API_KEY).");
    }
    return;
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    console.error("generate-when: --run needs ANTHROPIC_API_KEY. Nothing was called.");
    process.exit(1);
  }
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic();
  console.log(`Generating ${todo.length} line(s) via ${MODEL} …`);

  let ok = 0;
  let failed = 0;
  for (let i = 0; i < todo.length; i += CONCURRENCY) {
    await Promise.all(
      todo.slice(i, i + CONCURRENCY).map(async (entry) => {
        try {
          const when = parseWhen(await askClaude(client, entry));
          if (!when) throw new Error("unusable reply");
          cache[whenHash(entry)] = { ...when, model: MODEL, at: new Date().toISOString().slice(0, 10) };
          ok++;
        } catch (e) {
          failed++;
          console.error(`  failed ${entry.id}: ${e.message}`);
        }
      })
    );
    // Persist as we go: an interrupted paid run keeps what it already bought.
    await writeFile(cachePath, JSON.stringify(cache, null, 1) + "\n");
    process.stderr.write(`  ${Math.min(i + CONCURRENCY, todo.length)}/${todo.length}\r`);
  }
  process.stderr.write("\n");
  console.log(`\n  ok: ${ok}\n  failed: ${failed}\n  cache: ${cachePath}`);
  const next = { ...catalog, entries: applyWhenCache(catalog.entries, cache) };
  await writeFile(catalogPath, JSON.stringify(next, null, 2) + "\n");
  console.log(`  catalog.json updated with cached lines`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
