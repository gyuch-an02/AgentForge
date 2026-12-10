#!/usr/bin/env node
// Replay real prompts through the proactive suggest gate and report how often it
// would interrupt. The gate is a precision instrument: the number to watch is
// the fire rate (and reading what fired), not recall.
//
//   node scripts/eval-suggest.mjs                       # ~/.claude/history.jsonl
//   node scripts/eval-suggest.mjs --history path.jsonl --catalog catalog.json
//   node scripts/eval-suggest.mjs --no-budget           # raw gate, ignore the budget + 30-day repeat
//   node scripts/eval-suggest.mjs --per-session 3 --suggest-per-session 1 --per-day none
//                                                       # budget to replay (these are the defaults)
//   node scripts/eval-suggest.mjs --onboarding          # also replay session-start onboarding
//   node scripts/eval-suggest.mjs --table               # old shared budget vs per-kind budget
//   node scripts/eval-suggest.mjs --table-day           # day cap 3 vs none x shared 1/2/3 per session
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

// Replay the gate under a budget that mirrors hooks/_shared.mjs:
//   perSession        session total over all kinds (OMAKASE_NUDGES_PER_SESSION)
//   suggestPerSession the suggest hook's own allowance (OMAKASE_SUGGEST_PER_SESSION)
//   perDay            optional rolling-24h cap over all kinds (OMAKASE_NUDGES_PER_DAY)
// The old single shared budget of N is { perSession: N, suggestPerSession: N }.
// With `onboarding`, the SessionStart hook is replayed too, worst case: a user
// who never completes the starter pack gets the onboarding nudge at the first
// prompt of a session whenever its 24h cooldown has passed (it spends the start
// allowance and counts toward the session total). The 30-day "don't show the
// same skill again" window applies whenever a budget does. The repetition hook
// draws from the same session total but needs tool events history.jsonl lacks.
function replay({ perSession = 3, suggestPerSession = 1, perDay = Infinity, budgeted = true, onboarding = false } = {}) {
  const sessions = new Set();
  const total = new Map(); // session -> nudges of any kind
  const suggested = new Map(); // session -> suggest nudges
  const seen = new Map(); // skill id -> last shown
  const log = []; // timestamps of every nudge, for the rolling daily cap
  const fired = [];
  let onboarded = 0;
  let lastOnboarding = -Infinity;
  const underDayCap = (ts) => log.filter((t) => ts - t < DAY).length < perDay;
  for (const p of prompts) {
    const session = p.sessionId ?? "default";
    const ts = Number(p.timestamp) || 0;
    if (!sessions.has(session)) {
      sessions.add(session);
      if (budgeted && onboarding && perSession > 0 && ts - lastOnboarding >= DAY && underDayCap(ts)) {
        total.set(session, 1);
        log.push(ts);
        lastOnboarding = ts;
        onboarded++;
      }
    }
    if (budgeted) {
      if ((total.get(session) ?? 0) >= perSession) continue;
      if ((suggested.get(session) ?? 0) >= suggestPerSession) continue;
      if (!underDayCap(ts)) continue;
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
    total.set(session, (total.get(session) ?? 0) + 1);
    suggested.set(session, (suggested.get(session) ?? 0) + 1);
    seen.set(hit.entry.id, ts);
    log.push(ts);
  }
  return { fired, sessions, onboarded };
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

const f1 = (x) => x.toFixed(2);
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

if (args.includes("--table")) {
  // The old single shared budget (N of any kind) vs the per-kind budget
  // (suggest 1 of its own, session total 3), each without and with onboarding
  // replayed. No day cap (the default since job 1410).
  const plans = [
    { label: "shared 1 (old default)", perSession: 1, suggestPerSession: 1 },
    { label: "shared 2", perSession: 2, suggestPerSession: 2 },
    { label: "shared 3", perSession: 3, suggestPerSession: 3 },
    { label: "per-kind: suggest 1, total 3 (new default)", perSession: 3, suggestPerSession: 1 },
    { label: "per-kind: suggest 2, total 3", perSession: 3, suggestPerSession: 2 },
  ];
  const rows = [];
  for (const plan of plans) {
    for (const onboarding of [false, true]) {
      const r = replay({ ...plan, onboarding });
      rows.push({ ...plan, onboarding, onboarded: r.onboarded, ...distribution(r.fired) });
    }
  }
  console.log("");
  console.log("| budget | onboarding | suggest nudges | onboarding nudges | suggest per active day: mean | max (date) | sessions suggested | per session: mean | max |");
  console.log("|---|---|---|---|---|---|---|---|---|");
  for (const r of rows) {
    console.log(
      `| ${r.label} | ${r.onboarding ? "replayed" : "off"} | ${r.total} | ${r.onboarding ? r.onboarded : "-"} | ${f1(r.dayMean)} | ` +
        `${r.dayMax} (${r.busiestDay}) | ${r.sessionsNudged}/${r.sessions} | ${f1(r.sessMean)} | ${r.sessMax} |`
    );
  }
  console.log(`\n(${rows[0].activeDays} active days; "day" = local calendar day, TZ=${tz})`);
} else if (args.includes("--table-day")) {
  // Day cap 3 vs none, shared budget 1/2/3 per session (the job-1410 table).
  const rows = [];
  for (const perDay of [3, Infinity]) {
    for (const perSession of [1, 2, 3]) {
      rows.push({ perDay, perSession, ...distribution(replay({ perSession, suggestPerSession: perSession, perDay }).fired) });
    }
  }
  console.log("");
  console.log("| day cap | per session | nudges | per active day: mean | p90 | max (date) | days > 3 | sessions nudged | per session: mean | max |");
  console.log("|---|---|---|---|---|---|---|---|---|---|");
  for (const r of rows) {
    console.log(
      `| ${r.perDay === Infinity ? "none" : r.perDay} | ${r.perSession} | ${r.total} | ${f1(r.dayMean)} | ${r.dayP90} | ` +
        `${r.dayMax} (${r.busiestDay}) | ${r.daysOver3} | ${r.sessionsNudged}/${r.sessions} | ${f1(r.sessMean)} | ${r.sessMax} |`
    );
  }
  console.log(`\n(${rows[0].activeDays} active days; "day" = local calendar day, TZ=${tz})`);
} else {
  const perSession = Number(opt("--per-session", 3));
  const suggestPerSession = Number(opt("--suggest-per-session", 1));
  const perDayArg = opt("--per-day", "none");
  const perDay = perDayArg === "none" ? Infinity : Number(perDayArg);
  const onboarding = args.includes("--onboarding");
  const { fired, sessions, onboarded } = replay({ perSession, suggestPerSession, perDay, budgeted: budget, onboarding });
  const firedSessions = new Set(fired.map((f) => f.session)).size;
  console.log(
    `nudges:   ${fired.length} (${((fired.length / Math.max(prompts.length, 1)) * 100).toFixed(2)}% of prompts` +
      (budget
        ? `, ${firedSessions}/${sessions.size} sessions; suggest ${suggestPerSession}/session, ` +
          `total ${perSession}/session, day cap ${perDayArg}` +
          (onboarding ? `; ${onboarded} onboarding nudges replayed)` : ")")
        : ", budget off)")
  );
  for (const f of fired.slice(-40)) console.log(`  [${f.skill}] ${f.why.join(",")}  ←  ${f.prompt}`);
}
