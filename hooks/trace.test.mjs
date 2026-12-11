// The opt-in local trace (OMAKASE_TRACE=1): off by default, one JSON line per
// hook call naming the branch it ended in, no prompt text, bounded on disk,
// and never on stdout (stdout is the hook's answer to Claude).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const hook = (name) => fileURLToPath(new URL(`./${name}`, import.meta.url));
const SUGGEST = hook("omakase-suggest.mjs");
const SESSION = hook("omakase-session-start.mjs");
const REPETITION = hook("omakase-repetition.mjs");

const ENTRY = {
  id: "python-cli",
  name: "Python CLI",
  type: "claude_code_skill",
  description: "Build CLI tools in Python.",
  tags: ["python", "cli"],
  verified: true,
  author: { name: "test" },
  install: {},
  source: { adapter: "test" },
};
const PROMPT = "please set up the python cli helper for this repo";

function sandbox(entries = [ENTRY]) {
  const home = mkdtempSync(join(tmpdir(), "omk-trace-"));
  const cache = join(home, "cache");
  mkdirSync(join(cache, "claude-omakase"), { recursive: true });
  writeFileSync(
    join(cache, "claude-omakase", "catalog.json"),
    JSON.stringify({ version: 1, generated_at: "x", entries })
  );
  return { home, cache };
}

function run(script, input, { home, cache }, env = {}) {
  return spawnSync("node", [script], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: {
      ...process.env,
      CLAUDE_CONFIG_DIR: "",
      CLAUDE_PLUGIN_ROOT: "",
      OMAKASE_TRACE: "1",
      HOME: home,
      XDG_CACHE_HOME: cache,
      XDG_DATA_HOME: join(home, "data"),
      ...env,
    },
  });
}

const traceOf = (home) => join(home, ".claude", "omakase-state", "trace.jsonl");
const lines = (home) =>
  readFileSync(traceOf(home), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

test("off by default: no trace file is written", () => {
  const box = sandbox();
  run(SUGGEST, { prompt: PROMPT, session_id: "s1" }, box, { OMAKASE_TRACE: "" });
  assert.equal(existsSync(traceOf(box.home)), false);
});

test("suggest: records the branch and a digest of the prompt, never its text", () => {
  const box = sandbox();
  const fired = run(SUGGEST, { prompt: PROMPT, session_id: "s1", cwd: "/work/repo" }, box);
  assert.match(fired.stdout, /omakase suggest/, "stdout still carries only the hook answer");
  run(SUGGEST, { prompt: "and now the python cli helper again please", session_id: "s1" }, box);
  run(SUGGEST, { prompt: "short", session_id: "s1" }, box);
  run(SUGGEST, { prompt: "/compact keep the details", session_id: "s1" }, box);
  run(SUGGEST, { prompt: "rename this variable across the file", session_id: "s2" }, box);

  const raw = readFileSync(traceOf(box.home), "utf8");
  assert.doesNotMatch(raw, /python cli helper|rename this variable/, "prompt text is not stored");
  const t = lines(box.home);
  assert.deepEqual(
    t.map((r) => r.branch),
    ["suggest", "budget", "too-short", "command", "below-gate"]
  );
  const first = t[0];
  assert.equal(first.event, "hook:UserPromptSubmit");
  assert.equal(first.session, "s1");
  assert.equal(first.nudge, "suggest");
  assert.equal(first.skill, "python-cli");
  assert.equal(first.promptLen, PROMPT.length);
  assert.match(first.promptHash, /^[0-9a-f]{16}$/);
  assert.match(first.cwd, /^[0-9a-f]{10}$/);
  assert.equal(first.via, "other", "run from a checkout, not a plugin or the manual copy");
  assert.ok(Number.isFinite(first.ms) && Number.isFinite(first.evalMs));
});

test("suggest: a match that was already shown is 'skipped', not 'below-gate'", () => {
  const box = sandbox();
  run(SUGGEST, { prompt: PROMPT, session_id: "a" }, box);
  run(SUGGEST, { prompt: PROMPT, session_id: "b" }, box);
  assert.deepEqual(
    lines(box.home).map((r) => r.branch),
    ["suggest", "skipped"]
  );
});

test("session-start: records onboarding, cooldown and continuation branches", () => {
  const box = sandbox();
  run(SESSION, { session_id: "s1", source: "startup" }, box);
  run(SESSION, { session_id: "s2", source: "startup" }, box);
  run(SESSION, { session_id: "s2", source: "resume" }, box);
  assert.deepEqual(
    lines(box.home).map((r) => [r.event, r.branch, r.nudge]),
    [
      ["hook:SessionStart", "onboarding", "onboarding"],
      ["hook:SessionStart", "cooldown", undefined],
      ["hook:SessionStart", "not-fresh-source", undefined],
    ]
  );
});

test("repetition: names each exit branch and keeps the tool_use_id", () => {
  const box = sandbox();
  const bash = (command, i) => ({
    tool_name: "Bash",
    tool_input: { command },
    session_id: "s1",
    tool_use_id: `toolu_${i}`,
  });
  run(REPETITION, { tool_name: "Read", tool_input: { file_path: "/x/.claude/skills/pdf/SKILL.md" } }, box);
  run(REPETITION, { tool_name: "Glob", tool_input: {} }, box);
  run(REPETITION, bash("ls -la", 0), box);
  for (let i = 1; i <= 3; i++) run(REPETITION, bash("pytest tests/", i), box);
  run(REPETITION, bash("pytest tests/", 4), box);

  const t = lines(box.home);
  assert.deepEqual(
    t.map((r) => r.branch),
    ["usage-tracked", "other-tool", "no-signature", "below-threshold", "below-threshold", "nudge", "already-nudged"]
  );
  const nudge = t[5];
  assert.equal(nudge.event, "hook:PostToolUse");
  assert.equal(nudge.nudge, "repetition");
  assert.equal(nudge.pattern, "single");
  assert.equal(nudge.toolUseId, "toolu_3");
});

test("via: a hook under CLAUDE_PLUGIN_ROOT (even through a symlink) reports 'plugin'", () => {
  const box = sandbox();
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));
  const link = join(box.home, "plugin-link");
  symlinkSync(repoRoot, link);
  run(join(link, "hooks", "omakase-suggest.mjs"), { prompt: PROMPT, session_id: "p" }, box, {
    CLAUDE_PLUGIN_ROOT: link,
  });
  assert.equal(lines(box.home)[0].via, "plugin");
});

test("the trace rotates at OMAKASE_TRACE_MAX_BYTES instead of growing without bound", () => {
  const box = sandbox();
  const env = { OMAKASE_TRACE_MAX_BYTES: "600" };
  for (let i = 0; i < 12; i++) run(SUGGEST, { prompt: `tiny ${i}`, session_id: `s${i}` }, box, env);
  const dir = join(box.home, ".claude", "omakase-state");
  assert.ok(existsSync(join(dir, "trace.1.jsonl")), "older lines moved to trace.1.jsonl");
  assert.ok(statSync(join(dir, "trace.jsonl")).size < 600 + 400, "live file stays near the cap");
  assert.ok(statSync(join(dir, "trace.1.jsonl")).size < 600 + 400, "only one rotation is kept");
});
