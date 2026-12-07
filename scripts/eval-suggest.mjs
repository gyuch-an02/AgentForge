#!/usr/bin/env node
// Replay real prompts through the proactive suggest gate and report how often it
// would interrupt. The gate is a precision instrument: the number to watch is
// the fire rate (and reading what fired), not recall.
//
//   node scripts/eval-suggest.mjs                       # ~/.claude/history.jsonl
//   node scripts/eval-suggest.mjs --history path.jsonl --catalog catalog.json
//   node scripts/eval-suggest.mjs --no-budget           # raw gate, ignore 1/session + 3/day
//   node scripts/eval-suggest.mjs --ignore-installed    # as if no skills were installed
//
// The output quotes your own prompts — don't paste it into issues or PRs.
//
// Input: JSONL with { display, sessionId, timestamp } per prompt (Claude Code's
// history format). Nothing leaves the machine; nothing is written.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pickSuggestion } from "../hooks/retrieval.mjs";
import { installedSkillNames, isInstalled } from "../hooks/_shared.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const historyPath = opt("--history", join(homedir(), ".claude", "history.jsonl"));
const catalogPath = opt("--catalog", join(repoRoot, "catalog.json"));
const budget = !args.includes("--no-budget");
// Like the hook, never count a skill this machine already has.
const installed = args.includes("--ignore-installed") ? new Set() : installedSkillNames();

const entries = JSON.parse(readFileSync(catalogPath, "utf8")).entries;
const prompts = readFileSync(historyPath, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  })
  .filter(
    (p) =>
      p &&
      typeof p.display === "string" &&
      p.display.trim().length >= 12 &&
      !p.display.trim().startsWith("/") &&
      !p.display.trim().startsWith("!")
  );

const DAY = 24 * 60 * 60 * 1000;
const sessions = new Set();
const nudged = new Set(); // sessions that already got their one nudge
const seen = new Map(); // skill id -> last shown
const log = []; // timestamps, for the rolling daily cap
const fired = [];

for (const p of prompts) {
  const session = p.sessionId ?? "default";
  const ts = Number(p.timestamp) || 0;
  sessions.add(session);
  if (budget && (nudged.has(session) || log.filter((t) => ts - t < DAY).length >= 3)) continue;
  const hit = pickSuggestion(entries, p.display, {
    skip: (e) => isInstalled(e, installed) || (budget && ts - (seen.get(e.id) ?? -Infinity) < 30 * DAY),
  });
  if (!hit) continue;
  fired.push({ prompt: p.display.replace(/\s+/g, " ").slice(0, 90), skill: hit.entry.name, why: hit.reasons.slice(0, 3) });
  nudged.add(session);
  seen.set(hit.entry.id, ts);
  log.push(ts);
}

const firedSessions = budget ? nudged.size : new Set(fired.map((f) => f.session)).size;
console.log(`catalog:  ${entries.length} entries (${catalogPath})`);
console.log(`prompts:  ${prompts.length} across ${sessions.size} sessions`);
console.log(
  `nudges:   ${fired.length} (${((fired.length / Math.max(prompts.length, 1)) * 100).toFixed(2)}% of prompts` +
    (budget ? `, ${firedSessions}/${sessions.size} sessions)` : ", budget off)")
);
for (const f of fired.slice(-40)) console.log(`  [${f.skill}] ${f.why.join(",")}  ←  ${f.prompt}`);
