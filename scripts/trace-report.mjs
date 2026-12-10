#!/usr/bin/env node
// Summarize the opt-in local trace (OMAKASE_TRACE=1, hooks/_shared.mjs `trace`).
//
//   node scripts/trace-report.mjs                        # <CLAUDE_CONFIG_DIR|~/.claude>/omakase-state/trace*.jsonl
//   node scripts/trace-report.mjs --trace path.jsonl     # a specific file (repeatable)
//   node scripts/trace-report.mjs --since 2026-12-10     # only records on/after this date (UTC)
//   node scripts/trace-report.mjs --json                 # machine-readable
//
// Sections: calls and latency per path (hook event x where the hook file was
// loaded from, MCP tool), branch distribution per hook, double registration,
// find_skill queries, and the nudge -> search -> install chain.
//
// Pairing hook and MCP records: by Claude session id when the MCP record has
// one (Claude Code exports CLAUDE_CODE_SESSION_ID to the server), otherwise by
// project (cwd hash) within the time window. Nothing is sent anywhere.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const SEARCH_WINDOW_MS = 15 * 60 * 1000; // nudge -> find_skill / recommend_skills
export const INSTALL_WINDOW_MS = 30 * 60 * 1000; // nudge -> install
const DUP_WINDOW_MS = 10 * 1000;

export function parseTrace(text) {
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r.event === "string") out.push({ ...r, t: Date.parse(r.ts) || 0 });
    } catch {
      /* a torn line from a crash — skip */
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

function quantile(xs, q) {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

const isHook = (r) => r.event.startsWith("hook:");
const isMcp = (r) => r.event.startsWith("mcp:");

/** Calls and latency per path: hook event x via, MCP tool. */
export function pathStats(records) {
  const groups = new Map();
  for (const r of records) {
    const key = isHook(r) ? `${r.event} [${r.via ?? "?"}]` : r.event;
    if (!groups.has(key)) groups.set(key, { calls: 0, ms: [], sessions: new Set() });
    const g = groups.get(key);
    g.calls++;
    if (Number.isFinite(r.ms)) g.ms.push(r.ms);
    if (r.session) g.sessions.add(r.session);
  }
  return [...groups.entries()]
    .map(([path, g]) => ({
      path,
      calls: g.calls,
      sessions: g.sessions.size,
      msP50: quantile(g.ms, 0.5),
      msP90: quantile(g.ms, 0.9),
      msMax: g.ms.length ? Math.max(...g.ms) : null,
    }))
    .sort((a, b) => b.calls - a.calls);
}

/** Branch counts per hook event. */
export function branchStats(records) {
  const out = {};
  for (const r of records.filter(isHook)) {
    const b = r.nudge ? `${r.branch} (nudge: ${r.nudge})` : String(r.branch);
    (out[r.event] ??= {})[b] = (out[r.event][b] ?? 0) + 1;
  }
  return out;
}

/**
 * The same hook event seen twice for one trigger = the hook is registered
 * twice (plugin + manual snippet). A trigger is (event, session, tool_use_id |
 * prompt hash | source) within a few seconds.
 */
export function duplicates(records) {
  const byKey = new Map();
  for (const r of records.filter(isHook)) {
    const key = [r.event, r.session, r.toolUseId ?? r.promptHash ?? r.source ?? ""].join("|");
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(r);
  }
  const dups = [];
  for (const rs of byKey.values()) {
    for (let i = 1; i < rs.length; i++) {
      if (rs[i].t - rs[i - 1].t <= DUP_WINDOW_MS && rs[i].pid !== rs[i - 1].pid) {
        dups.push({ event: rs[i].event, via: [rs[i - 1].via, rs[i].via].join("+") });
      }
    }
  }
  return dups;
}

/** Does MCP record `m` belong to the same conversation as hook record `h`? */
function sameConversation(h, m) {
  if (m.session && h.session) return m.session === h.session;
  return Boolean(m.cwd) && m.cwd === h.cwd;
}

const isSearch = (r) => r.event === "mcp:find_skill" || r.event === "mcp:recommend_skills";
const isInstall = (r) =>
  (r.event === "mcp:install_skill" && r.ok === true) ||
  (r.event === "mcp:offer_skill" && r.mode === "installed") ||
  (r.event === "mcp:recommend_skills" && Array.isArray(r.installed) && r.installed.length > 0);

/** Nudge -> search -> install, per nudge kind. */
export function chains(records) {
  const nudges = records.filter((r) => isHook(r) && r.nudge);
  const mcp = records.filter(isMcp);
  const byKind = {};
  const claimed = new Set();
  for (const n of nudges) {
    const k = (byKind[n.nudge] ??= { nudges: 0, searched: 0, installed: 0, installedSuggested: 0 });
    k.nudges++;
    const after = mcp.filter((m) => m.t >= n.t && sameConversation(n, m));
    const search = after.find((m) => isSearch(m) && m.t - n.t <= SEARCH_WINDOW_MS);
    if (search) {
      k.searched++;
      claimed.add(search);
    }
    const install = after.find((m) => isInstall(m) && m.t - n.t <= INSTALL_WINDOW_MS);
    if (install) {
      k.installed++;
      if (n.skill && (install.id === n.skill || (install.installed ?? []).includes(n.skill))) k.installedSuggested++;
    }
  }
  const searches = mcp.filter(isSearch);
  return {
    byKind,
    searches: searches.length,
    unpromptedSearches: searches.filter((s) => !claimed.has(s)).length,
    installs: mcp.filter(isInstall).length,
  };
}

export function findSkillQueries(records) {
  return records
    .filter((r) => r.event === "mcp:find_skill")
    .map((r) => ({ ts: r.ts, query: r.query, n: r.n, top: (r.top ?? []).slice(0, 3) }));
}

export function report(records) {
  return {
    records: records.length,
    from: records[0]?.ts ?? null,
    to: records.at(-1)?.ts ?? null,
    paths: pathStats(records),
    branches: branchStats(records),
    duplicates: duplicates(records),
    chains: chains(records),
    queries: findSkillQueries(records),
  };
}

const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(0)}%` : "-");

function printText(r) {
  console.log(`trace: ${r.records} records, ${r.from ?? "-"} .. ${r.to ?? "-"}`);
  console.log("\n## Calls per path (ms = whole hook process / tool call)\n");
  console.log("| path | calls | sessions | ms p50 | p90 | max |");
  console.log("|---|---|---|---|---|---|");
  for (const p of r.paths) {
    console.log(`| ${p.path} | ${p.calls} | ${p.sessions} | ${p.msP50 ?? "-"} | ${p.msP90 ?? "-"} | ${p.msMax ?? "-"} |`);
  }
  console.log("\n## Branches\n");
  for (const [event, counts] of Object.entries(r.branches)) {
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    console.log(`${event} (${total})`);
    for (const [b, n] of Object.entries(counts).sort((x, y) => y[1] - x[1])) {
      console.log(`  ${String(n).padStart(5)}  ${pct(n, total).padStart(4)}  ${b}`);
    }
  }
  console.log("\n## Double registration\n");
  if (r.duplicates.length === 0) console.log("none: every trigger ran each hook once");
  else {
    const c = {};
    for (const d of r.duplicates) c[`${d.event} ${d.via}`] = (c[`${d.event} ${d.via}`] ?? 0) + 1;
    for (const [k, n] of Object.entries(c)) console.log(`  ${n}x  ${k}`);
  }
  console.log("\n## Nudge -> search -> install\n");
  console.log("| nudge kind | nudges | -> find_skill/recommend (15 min) | -> install (30 min) | installed the suggested skill |");
  console.log("|---|---|---|---|---|");
  for (const [kind, k] of Object.entries(r.chains.byKind)) {
    console.log(
      `| ${kind} | ${k.nudges} | ${k.searched} (${pct(k.searched, k.nudges)}) | ${k.installed} (${pct(k.installed, k.nudges)}) | ${k.installedSuggested} |`
    );
  }
  console.log(
    `\nsearches: ${r.chains.searches} (${r.chains.unpromptedSearches} not preceded by a nudge), installs: ${r.chains.installs}`
  );
  console.log("\n## find_skill queries\n");
  for (const q of r.queries.slice(-50)) {
    const top = q.top.map((t) => `${t.id}:${t.score}`).join(", ");
    console.log(`  ${q.ts}  "${q.query}"  (${q.n})  ${top}`);
  }
}

function main() {
  const args = process.argv.slice(2);
  const files = [];
  for (let i = 0; i < args.length; i++) if (args[i] === "--trace") files.push(args[++i]);
  if (files.length === 0) {
    const cfg = process.env["CLAUDE_CONFIG_DIR"]?.trim() || join(homedir(), ".claude");
    const dir = join(cfg, "omakase-state");
    for (const f of ["trace.1.jsonl", "trace.jsonl"]) if (existsSync(join(dir, f))) files.push(join(dir, f));
  }
  if (files.length === 0) {
    console.error("no trace found — run Claude Code with OMAKASE_TRACE=1 first (see README, 'Measuring it')");
    process.exit(1);
  }
  let records = parseTrace(files.map((f) => readFileSync(f, "utf8")).join("\n"));
  const si = args.indexOf("--since");
  if (si >= 0) {
    const since = Date.parse(args[si + 1]);
    records = records.filter((r) => r.t >= since);
  }
  const r = report(records);
  if (args.includes("--json")) console.log(JSON.stringify(r, null, 2));
  else printText(r);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
