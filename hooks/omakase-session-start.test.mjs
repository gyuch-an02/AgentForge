import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("./omakase-session-start.mjs", import.meta.url));

// Run the hook as a subprocess (it reads stdin, writes stdout) with an isolated
// HOME so state writes never touch the real ~/.claude/omakase-state.
function run(input, env = {}) {
  const res = spawnSync("node", [HOOK], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: "", ...env },
  });
  return res.stdout.trim();
}

function freshHome() {
  return mkdtempSync(join(tmpdir(), "omk-session-"));
}

test("fires on a fresh startup and injects SessionStart onboarding context", () => {
  const out = run(
    { session_id: "s1", source: "startup" },
    { HOME: freshHome(), OMAKASE_SESSION_COOLDOWN_HOURS: "0" }
  );
  const json = JSON.parse(out);
  assert.equal(json.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(json.hookSpecificOutput.additionalContext, /list_installed_skills/);
  assert.match(json.hookSpecificOutput.additionalContext, /starter pack/i);
});

test("stays silent on resume and compact (continuation, not a fresh start)", () => {
  for (const source of ["resume", "compact"]) {
    const out = run(
      { session_id: "s", source },
      { HOME: freshHome(), OMAKASE_SESSION_COOLDOWN_HOURS: "0" }
    );
    assert.equal(out, "", `source=${source} must emit nothing`);
  }
});

test("respects the cooldown window across consecutive startups", () => {
  const home = freshHome(); // default 24h cooldown
  const first = run({ session_id: "a", source: "startup" }, { HOME: home });
  assert.notEqual(first, "", "first startup fires");
  const second = run({ session_id: "b", source: "startup" }, { HOME: home });
  assert.equal(second, "", "second startup within cooldown is silent");
});

test("suggests pruning stale unused skills when starter pack is complete", () => {
  const home = freshHome();

  // Create isolated directories
  const skillsDir = join(home, ".claude", "skills");
  const cacheDir = join(home, ".cache", "claude-omakase");
  const receiptsDir = join(home, ".local", "share", "claude-omakase", "installed");

  mkdirSync(skillsDir, { recursive: true });
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(receiptsDir, { recursive: true });

  // Starter pack skill
  const starterSkill = {
    id: "starter-a",
    name: "starter-a",
    type: "claude_code_skill",
    tags: ["starter-pack"],
    verified: true,
    author: { name: "test" },
    install: { skill_files: [] },
    source: { adapter: "test" },
  };
  writeFileSync(
    join(cacheDir, "catalog.json"),
    JSON.stringify({ version: 1, entries: [starterSkill] }),
    "utf8"
  );

  // Install the starter pack skill so packComplete is true
  mkdirSync(join(skillsDir, "starter-a"), { recursive: true });
  writeFileSync(join(skillsDir, "starter-a", "SKILL.md"), "# starter", "utf8");

  // Add a stale unused skill (installed 45 days ago, present on disk)
  const fortyFiveDaysAgo = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
  mkdirSync(join(skillsDir, "stale-skill"), { recursive: true });
  writeFileSync(join(skillsDir, "stale-skill", "SKILL.md"), "# stale", "utf8");
  writeFileSync(
    join(receiptsDir, "stale-skill.json"),
    JSON.stringify({ id: "stale-skill", installed_at: fortyFiveDaysAgo }),
    "utf8"
  );

  // Also add an old receipt for starter-a (must NEVER be pruned) and an orphan receipt (not on disk)
  writeFileSync(
    join(receiptsDir, "starter-a.json"),
    JSON.stringify({ id: "starter-a", installed_at: fortyFiveDaysAgo }),
    "utf8"
  );
  writeFileSync(
    join(receiptsDir, "orphan-skill.json"),
    JSON.stringify({ id: "orphan-skill", installed_at: fortyFiveDaysAgo }),
    "utf8"
  );

  // Usage tracking has been running for 60 days (some other skill was used then).
  const stateDir = join(home, ".claude", "omakase-state");
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    join(stateDir, "usage.json"),
    JSON.stringify({ "some-other-skill": Date.now() - 60 * 24 * 60 * 60 * 1000 }),
    "utf8"
  );

  const out = run(
    { session_id: "s1", source: "startup" },
    { HOME: home, OMAKASE_SESSION_COOLDOWN_HOURS: "0" }
  );
  const json = JSON.parse(out);
  assert.match(json.hookSpecificOutput.additionalContext, /Prune check/i);
  assert.match(json.hookSpecificOutput.additionalContext, /stale-skill/);

  // Second startup in a new session must NOT re-offer stale-skill (30-day prune cooldown)
  // and must NOT offer starter-a (starter-pack excluded) or orphan-skill (not on disk).
  const second = run(
    { session_id: "s2", source: "startup" },
    { HOME: home, OMAKASE_SESSION_COOLDOWN_HOURS: "0" }
  );
  assert.equal(second, "", "must not re-offer stale-skill, starter-pack, or orphan receipts");
});

test("malformed stdin exits cleanly without output", () => {
  const res = spawnSync("node", [HOOK], {
    input: "not json",
    encoding: "utf8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: "", HOME: freshHome() },
  });
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), "");
});
