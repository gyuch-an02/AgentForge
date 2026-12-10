// Per-kind nudge budget (hooks/_shared.mjs): suggest and repetition each get
// their own per-session allowance, onboarding/prune share one "start" nudge
// that does not use either up, and OMAKASE_NUDGES_PER_SESSION caps the session
// total (default 3; 0 = every nudge off). See evals/judges/DESIGN.md §14.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  nudgeAllowed,
  nudgeBlocked,
  nudgeGroup,
  nudgeLimits,
  recordNudge,
} from "./_shared.mjs";
import { evaluateSessionStart } from "./engine.mjs";

const SUGGEST = fileURLToPath(new URL("./omakase-suggest.mjs", import.meta.url));
const REPETITION = fileURLToPath(new URL("./omakase-repetition.mjs", import.meta.url));

const ENV_KEYS = [
  "CLAUDE_CONFIG_DIR",
  "XDG_CACHE_HOME",
  "OMAKASE_NUDGES_PER_SESSION",
  "OMAKASE_NUDGES_PER_DAY",
  "OMAKASE_SUGGEST_PER_SESSION",
  "OMAKASE_REPETITION_PER_SESSION",
  "OMAKASE_SESSION_COOLDOWN_HOURS",
];
let saved;
let config;

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  config = mkdtempSync(join(tmpdir(), "omk-budget-"));
  process.env["CLAUDE_CONFIG_DIR"] = config;
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const NOW = 1_800_000_000_000;
const budgetPath = () => join(config, "omakase-state", "nudges.json");

function writeBudget(state) {
  mkdirSync(join(config, "omakase-state"), { recursive: true });
  writeFileSync(budgetPath(), typeof state === "string" ? state : JSON.stringify(state));
}

// A catalog the suggest hook will fire on for PROMPT.
const ENTRY = {
  id: "python-cli",
  name: "Python CLI",
  type: "claude_code_skill",
  description: "Build CLI tools in Python.",
  tags: ["python", "cli", "starter-pack"],
  verified: true,
  author: { name: "test" },
  install: {},
  source: { adapter: "test" },
};
const PROMPT = "help me build a python cli tool";

function makeCache() {
  const cache = mkdtempSync(join(tmpdir(), "omk-budget-cache-"));
  mkdirSync(join(cache, "claude-omakase"), { recursive: true });
  writeFileSync(
    join(cache, "claude-omakase", "catalog.json"),
    JSON.stringify({ version: 1, generated_at: "x", entries: [ENTRY] })
  );
  return cache;
}

// Run a hook as Claude Code would, sharing this test's CLAUDE_CONFIG_DIR.
function hook(file, input, env = {}) {
  return spawnSync("node", [file], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, ...env },
  }).stdout.trim();
}
const suggest = (sessionId, env) =>
  hook(SUGGEST, { prompt: PROMPT, session_id: sessionId }, env) !== "";
const repetition = (sessionId, env) => {
  let out = "";
  for (let i = 0; i < 3; i++) {
    out = hook(REPETITION, { tool_name: "Bash", tool_input: { command: "pytest tests/" }, session_id: sessionId }, env);
  }
  return out !== "";
};

test("defaults: suggest 1, repetition 1, start 1, session total 3, no day cap", () => {
  const l = nudgeLimits();
  assert.equal(l.session, 3);
  assert.equal(l.day, Infinity);
  assert.deepEqual(l.groups, { suggest: 1, repetition: 1, start: 1 });
  assert.equal(nudgeGroup("onboarding"), "start");
  assert.equal(nudgeGroup("prune"), "start");
  assert.equal(nudgeGroup("suggest"), "suggest");
});

test("kinds are independent: repetition still fires after a suggest in the same session", () => {
  recordNudge("s", "suggest", NOW);
  assert.equal(nudgeBlocked("s", "suggest", NOW), "kind");
  assert.equal(nudgeAllowed("s", "repetition", NOW), true);
  recordNudge("s", "repetition", NOW);
  assert.equal(nudgeBlocked("s", "repetition", NOW), "kind");
  assert.equal(nudgeAllowed("other", "suggest", NOW), true, "another session is untouched");
});

test("hooks end to end: a suggest nudge does not silence the repetition hook", () => {
  const env = { XDG_CACHE_HOME: makeCache() };
  assert.equal(suggest("live", env), true, "suggest fires first");
  assert.equal(suggest("live", env), false, "…once");
  assert.equal(repetition("live", env), true, "the repetition hint still gets through");
  const log = JSON.parse(readFileSync(budgetPath(), "utf8")).log;
  assert.deepEqual(log.map((n) => n.kind), ["suggest", "repetition"]);
});

test("onboarding does not block suggest, but start nudges are once per session", () => {
  recordNudge("s", "onboarding", NOW);
  assert.equal(nudgeAllowed("s", "suggest", NOW), true);
  assert.equal(nudgeAllowed("s", "repetition", NOW), true);
  assert.equal(nudgeBlocked("s", "onboarding", NOW), "kind");
  assert.equal(nudgeBlocked("s", "prune", NOW), "kind", "prune shares the start allowance");
  // …and through the real suggest hook (budget check before the catalog parse).
  const env = { XDG_CACHE_HOME: makeCache() };
  recordNudge("live", "onboarding");
  assert.equal(suggest("live", env), true);
});

test("evaluateSessionStart: onboarding fires once per session and then the suggest hook still can", () => {
  process.env["XDG_CACHE_HOME"] = makeCache();
  process.env["OMAKASE_SESSION_COOLDOWN_HOURS"] = "0";
  const skillsDir = mkdtempSync(join(tmpdir(), "omk-budget-skills-"));
  const prevSkills = process.env["CLAUDE_OMAKASE_SKILLS_DIR"];
  process.env["CLAUDE_OMAKASE_SKILLS_DIR"] = skillsDir;
  try {
    const first = evaluateSessionStart({ sessionId: "new-user", now: NOW });
    assert.equal(first.reason, "onboarding");
    const again = evaluateSessionStart({ sessionId: "new-user", source: "clear", now: NOW + 1 });
    assert.equal(again.reason, "budget", "a /clear in the same session does not re-onboard");
    assert.equal(nudgeAllowed("new-user", "suggest", NOW + 2), true);
  } finally {
    if (prevSkills === undefined) delete process.env["CLAUDE_OMAKASE_SKILLS_DIR"];
    else process.env["CLAUDE_OMAKASE_SKILLS_DIR"] = prevSkills;
  }
});

test("the session total (default 3) caps every kind together", () => {
  process.env["OMAKASE_SUGGEST_PER_SESSION"] = "5";
  process.env["OMAKASE_REPETITION_PER_SESSION"] = "5";
  recordNudge("s", "onboarding", NOW);
  recordNudge("s", "suggest", NOW);
  recordNudge("s", "suggest", NOW);
  assert.equal(nudgeBlocked("s", "suggest", NOW), "session");
  assert.equal(nudgeBlocked("s", "repetition", NOW), "session");
  process.env["OMAKASE_NUDGES_PER_SESSION"] = "4";
  assert.equal(nudgeAllowed("s", "repetition", NOW), true, "raising the total lifts it");
});

test("OMAKASE_NUDGES_PER_SESSION=0 blocks every kind (bot profiles)", () => {
  process.env["OMAKASE_NUDGES_PER_SESSION"] = "0";
  process.env["OMAKASE_SUGGEST_PER_SESSION"] = "5"; // per-kind settings cannot override "off"
  for (const kind of ["suggest", "repetition", "onboarding", "prune", "something-new"]) {
    assert.equal(nudgeBlocked("s", kind, NOW), "off", kind);
  }
  const env = { XDG_CACHE_HOME: makeCache() };
  assert.equal(suggest("bot", env), false, "suggest hook stays silent");
  assert.equal(repetition("bot", env), false, "repetition hook stays silent");
  process.env["OMAKASE_SESSION_COOLDOWN_HOURS"] = "0";
  assert.equal(evaluateSessionStart({ sessionId: "bot", now: NOW }).shouldNudge, false);
});

test("OMAKASE_NUDGES_PER_SESSION=1 restores the old single shared budget", () => {
  process.env["OMAKASE_NUDGES_PER_SESSION"] = "1";
  recordNudge("s", "suggest", NOW);
  assert.equal(nudgeBlocked("s", "repetition", NOW), "session");
  assert.equal(nudgeBlocked("s", "onboarding", NOW), "session");
});

test("a per-kind allowance of 0 turns just that kind off", () => {
  process.env["OMAKASE_SUGGEST_PER_SESSION"] = "0";
  assert.equal(nudgeBlocked("s", "suggest", NOW), "kind");
  assert.equal(nudgeAllowed("s", "repetition", NOW), true);
});

test("OMAKASE_NUDGES_PER_DAY still caps all kinds over a rolling 24h", () => {
  process.env["OMAKASE_NUDGES_PER_DAY"] = "2";
  recordNudge("a", "suggest", NOW);
  recordNudge("b", "repetition", NOW);
  assert.equal(nudgeBlocked("c", "onboarding", NOW), "day");
  assert.equal(nudgeAllowed("c", "onboarding", NOW + 24 * 60 * 60 * 1000), true, "rolls off after 24h");
});

test("an old nudges.json (single shared budget era) still reads and is kept in the same shape", () => {
  // Written by <= 0.9.x: every kind in one log. Under the old rule this session
  // was out of budget after onboarding; now suggest and repetition remain.
  writeBudget({
    log: [
      { session: "s", kind: "onboarding", ts: NOW - 1000 },
      { session: "s", ts: NOW - 900 }, // no kind: counts toward the total only
      { session: "x", kind: "suggest", ts: NOW - 2 * 24 * 60 * 60 * 1000 }, // older than 24h
      null,
      "junk",
      { session: "s", kind: "suggest", ts: "not-a-number" },
    ],
  });
  assert.equal(nudgeAllowed("s", "suggest", NOW), true);
  assert.equal(nudgeBlocked("s", "onboarding", NOW), "kind");
  recordNudge("s", "suggest", NOW);
  assert.equal(nudgeBlocked("s", "repetition", NOW), "session", "onboarding + unknown + suggest = 3");
  const saved = JSON.parse(readFileSync(budgetPath(), "utf8"));
  assert.deepEqual(Object.keys(saved), ["log"]);
  assert.deepEqual(saved.log.map((n) => n.kind), ["onboarding", undefined, "suggest"]);
});

test("unreadable or oddly shaped nudges.json falls back to an empty budget", () => {
  for (const bad of ["{not json", "null", "[]", JSON.stringify({ log: "nope" }), JSON.stringify({ day: "2026-12-01", count: 3 })]) {
    writeBudget(bad);
    assert.equal(nudgeAllowed("s", "suggest", NOW), true, bad);
  }
});
