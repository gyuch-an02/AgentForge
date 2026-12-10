#!/usr/bin/env node
// Replay real prompts through the proactive suggest gate and report how often it
// would interrupt. The gate is a precision instrument: the number to watch is
// the fire rate (and reading what fired), not recall.
//
//   node scripts/eval-suggest.mjs                       # ~/.claude/history.jsonl
//   node scripts/eval-suggest.mjs --history path.jsonl --catalog catalog.json
//   node scripts/eval-suggest.mjs --no-budget           # raw gate, ignore the budget + 30-day repeat
//   node scripts/eval-suggest.mjs --per-session 2 --per-day 3   # budget to replay (default 1, none)
//   node scripts/eval-suggest.mjs --table               # day cap 3 vs none x 1/2/3 per session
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

// Replay the gate under a budget. perSession / perDay mirror the hook's shared
// budget (hooks/_shared.mjs: per session, and an optional rolling-24h cap);
// the 30-day "don't show the same skill again" window applies whenever a
// budget does. Only the suggest hook is replayed: repetition and session-start
// draw from the same budget but need tool/session events history.jsonl lacks.
function replay({ perSession = 1, perDay = Infinity, budgeted = true } = {}) {
  const sessions = new Set();
  const perSessionCount = new Map();
  const seen = new Map(); // skill id -> last shown
  const log = []; // timestamps, for the rolling daily cap
  const fired = [];
  for (const p of prompts) {
    const session = p.sessionId ?? "default";
    const ts = Number(p.timestamp) || 0;
    sessions.add(session);
    if (budgeted) {
      if ((perSessionCount.get(session) ?? 0) >= perSession) continue;
      if (log.filter((t) => ts - t < DAY).length >= perDay) continue;
    }
    const hit = pickSuggestion(entries, p.display, {
      skip: (e) => isInstalled(e, installed) || (budgeted && ts - (seen.get(e.id) ?? -Infinity) < 30 * DAY),
    });
    if (!hit) continue;
    fired.push({
      session,
      ts,
      prompt: p.display.replace(/\s+/g, " ").slice(0, 90),
      skill: hit.entry.name,
      why: hit.reasons.slice(0, 3),
    });
    perSessionCount.set(session, (perSessionCount.get(session) ?? 0) + 1);
    seen.set(hit.entry.id, ts);
    log.push(ts);
  }
  return { fired, sessions };
}

// Local calendar day (set TZ to choose the zone), for per-day counts.
const dayOf = (ts) => new Date(ts).toLocaleDateString("sv-SE");

/** Nudges per active day and per session for one replay. */
function distribution(fired) {
  const days = new Map();
  for (const p of prompts) days.set(dayOf(Number(p.timestamp) || 0), 0);
  for (const f of fired) days.set(dayOf(f.ts), days.get(dayOf(f.ts)) + 1);
  const sessions = new Map();
  for (const p of prompts) sessions.set(p.sessionId ?? "default", 0);
  for (const f of fired) sessions.set(f.session, sessions.get(f.session) + 1);
  const dayCounts = [...days.values()];
  const sessCounts = [...sessions.values()];
  const [busiestDay, busiest] = [...days.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? ["-", 0];
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / Math.max(xs.length, 1);
  const pct = (xs, q) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))] ?? 0;
  return {
    total: fired.length,
    activeDays: dayCounts.length,
    dayMean: mean(dayCounts),
    dayP90: pct(dayCounts, 0.9),
    dayMax: busiest,
    busiestDay,
    daysOver3: dayCounts.filter((n) => n > 3).length,
    sessions: sessCounts.length,
    sessionsNudged: sessCounts.filter((n) => n > 0).length,
    sessMean: mean(sessCounts),
    sessMax: Math.max(0, ...sessCounts),
  };
}

const first = prompts.reduce((m, p) => Math.min(m, Number(p.timestamp) || Infinity), Infinity);
const last = prompts.reduce((m, p) => Math.max(m, Number(p.timestamp) || 0), 0);
console.log(`catalog:  ${entries.length} entries (${catalogPath})`);
console.log(
  `prompts:  ${prompts.length} across ${new Set(prompts.map((p) => p.sessionId ?? "default")).size} sessions` +
    (prompts.length ? `, ${dayOf(first)} .. ${dayOf(last)}` : "")
);

if (args.includes("--table")) {
  // Day cap off (the new default) vs the old 3/day, per-session cap 1/2/3.
  const rows = [];
  for (const perDay of [3, Infinity]) {
    for (const perSession of [1, 2, 3]) {
      rows.push({ perDay, perSession, ...distribution(replay({ perSession, perDay }).fired) });
    }
  }
  const f1 = (x) => x.toFixed(2);
  console.log("");
  console.log("| day cap | per session | nudges | per active day: mean | p90 | max (date) | days > 3 | sessions nudged | per session: mean | max |");
  console.log("|---|---|---|---|---|---|---|---|---|---|");
  for (const r of rows) {
    console.log(
      `| ${r.perDay === Infinity ? "none" : r.perDay} | ${r.perSession} | ${r.total} | ${f1(r.dayMean)} | ${r.dayP90} | ` +
        `${r.dayMax} (${r.busiestDay}) | ${r.daysOver3} | ${r.sessionsNudged}/${r.sessions} | ${f1(r.sessMean)} | ${r.sessMax} |`
    );
  }
  console.log(`\n(${rows[0].activeDays} active days; "day" = local calendar day, TZ=${Intl.DateTimeFormat().resolvedOptions().timeZone})`);
} else {
  const perSession = Number(opt("--per-session", 1));
  const perDayArg = opt("--per-day", "none");
  const perDay = perDayArg === "none" ? Infinity : Number(perDayArg);
  const { fired, sessions } = replay({ perSession, perDay, budgeted: budget });
  const firedSessions = new Set(fired.map((f) => f.session)).size;
  console.log(
    `nudges:   ${fired.length} (${((fired.length / Math.max(prompts.length, 1)) * 100).toFixed(2)}% of prompts` +
      (budget
        ? `, ${firedSessions}/${sessions.size} sessions; ${perSession}/session, day cap ${perDayArg})`
        : ", budget off)")
  );
  for (const f of fired.slice(-40)) console.log(`  [${f.skill}] ${f.why.join(",")}  ←  ${f.prompt}`);
}
