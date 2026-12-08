#!/usr/bin/env node
/**
 * Measure real end-to-end hook latency (process spawn + catalog parse + retrieval)
 * on the local catalog snapshot. Reports median and p95 in ms across:
 *   1. UserPromptSubmit (budget available, no match — common worst case)
 *   2. UserPromptSubmit (budget already spent — fast early-exit path)
 *   3. SessionStart (starter pack complete — common returning user)
 *
 * Usage:
 *   node scripts/bench-hooks.mjs
 *   node scripts/bench-hooks.mjs --runs 10 --catalog ~/.cache/claude-omakase/catalog.json
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, copyFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const runs = Math.max(3, Number(opt("--runs", "9")) || 9);
const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const catalogSrc = opt("--catalog", join(repoRoot, "catalog.json"));
const suggestHook = join(repoRoot, "hooks", "omakase-suggest.mjs");
const sessionHook = join(repoRoot, "hooks", "omakase-session-start.mjs");

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  const avg = sorted.reduce((a, b) => a + b, 0) / sorted.length;
  return { median: Math.round(median), p95: Math.round(p95), avg: Math.round(avg) };
}

function measure(hookPath, payload, env) {
  const times = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    spawnSync(process.execPath, [hookPath], {
      input: JSON.stringify(payload),
      encoding: "utf8",
      env,
    });
    times.push(performance.now() - t0);
  }
  return stats(times);
}

const root = mkdtempSync(join(tmpdir(), "omakase-bench-"));
try {
  const cacheDir = join(root, "cache", "claude-omakase");
  mkdirSync(cacheDir, { recursive: true });
  copyFileSync(catalogSrc, join(cacheDir, "catalog.json"));

  const baseEnv = {
    ...process.env,
    HOME: root,
    CLAUDE_CONFIG_DIR: "",
    XDG_CACHE_HOME: join(root, "cache"),
    XDG_DATA_HOME: join(root, "data"),
  };

  // 1a. Cold UserPromptSubmit (first run after catalog update — builds compact hook index)
  const coldStart = performance.now();
  spawnSync(process.execPath, [suggestHook], {
    input: JSON.stringify({
      prompt: "explain why this promise rejected with undefined value",
      session_id: "bench-cold",
    }),
    encoding: "utf8",
    env: baseEnv,
  });
  const suggestColdMs = Math.round(performance.now() - coldStart);

  // 1b. Warm UserPromptSubmit with budget available (uses compact hook index)
  const suggestActive = measure(
    suggestHook,
    { prompt: "explain why this promise rejected with undefined value", session_id: "bench-active" },
    baseEnv
  );

  // 2. Suggest with budget already spent (should exit before reading catalog)
  const stateDir = join(root, ".claude", "omakase-state");
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    join(stateDir, "nudges.json"),
    JSON.stringify({ log: [{ session: "bench-spent", kind: "suggest", ts: Date.now() }] })
  );
  const suggestSpent = measure(
    suggestHook,
    { prompt: "explain why this promise rejected with undefined value", session_id: "bench-spent" },
    baseEnv
  );

  // 3. SessionStart (cooldown active — common returning session)
  writeFileSync(join(stateDir, "session.json"), JSON.stringify({ lastNudgeAt: Date.now() }));
  const sessionCooldown = measure(
    sessionHook,
    { source: "startup", session_id: "bench-s1" },
    baseEnv
  );

  console.log(`Hook Latency Benchmark (${runs} warm runs each, catalog: ${catalogSrc})`);
  console.log(`  UserPromptSubmit (cold index build, 1st run):    ${suggestColdMs}ms`);
  console.log(`  UserPromptSubmit (budget available, warm index): median ${suggestActive.median}ms | p95 ${suggestActive.p95}ms`);
  console.log(`  UserPromptSubmit (budget spent, fast-exit):      median ${suggestSpent.median}ms | p95 ${suggestSpent.p95}ms`);
  console.log(`  SessionStart     (within cooldown, fast-exit):   median ${sessionCooldown.median}ms | p95 ${sessionCooldown.p95}ms`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
