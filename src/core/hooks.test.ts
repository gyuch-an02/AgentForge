import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateSessionStart, evaluatePromptSubmit } from "./hooks.js";

function withIsolatedEnv(t: Parameters<typeof test>[1]) {
  const root = mkdtempSync(join(tmpdir(), "omakase-core-hooks-"));
  const saved: Record<string, string | undefined> = {};
  const set = (k: string, v: string) => {
    saved[k] = process.env[k];
    process.env[k] = v;
  };
  set("HOME", root);
  set("CLAUDE_CONFIG_DIR", "");
  set("XDG_CACHE_HOME", join(root, "cache"));
  set("XDG_DATA_HOME", join(root, "data"));
  set("CLAUDE_OMAKASE_SKILLS_DIR", join(root, "skills"));
  set("OMAKASE_SESSION_COOLDOWN_HOURS", "0");

  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(root, { recursive: true, force: true });
  });

  return root;
}

test("evaluateSessionStart returns false on continuation sources", () => {
  assert.equal(evaluateSessionStart({ source: "resume", commit: false }).shouldNudge, false);
  assert.equal(evaluateSessionStart({ source: "compact", commit: false }).shouldNudge, false);
});

test("evaluateSessionStart commits prune cooldown so MCP prompts do not repeat forever", (t) => {
  const root = withIsolatedEnv(t);
  const cacheDir = join(root, "cache", "claude-omakase");
  const skillsDir = join(root, "skills");
  const receiptsDir = join(root, "data", "claude-omakase", "installed");
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(join(skillsDir, "starter-a"), { recursive: true });
  mkdirSync(join(skillsDir, "old-skill"), { recursive: true });
  mkdirSync(receiptsDir, { recursive: true });

  writeFileSync(
    join(cacheDir, "catalog.json"),
    JSON.stringify({
      version: 1,
      entries: [
        {
          id: "starter-a",
          name: "starter-a",
          description: "Starter staple",
          tags: ["starter-pack"],
          verified: true,
        },
      ],
    })
  );
  const oldIso = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
  writeFileSync(
    join(receiptsDir, "old-skill.json"),
    JSON.stringify({ id: "old-skill", installed_at: oldIso })
  );
  seedUsage(root, 60);

  const first = evaluateSessionStart({ source: "startup", sessionId: "mcp-1", commit: true });
  assert.equal(first.shouldNudge, true);
  assert.equal(first.type, "prune");
  assert.equal(first.skillId, "old-skill");

  // Calling again in a new MCP session respects the committed 30-day prune cooldown
  const second = evaluateSessionStart({ source: "startup", sessionId: "mcp-2", commit: true });
  assert.equal(second.shouldNudge, false);
});

function seedStarterCatalog(root: string) {
  const cacheDir = join(root, "cache", "claude-omakase");
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(
    join(cacheDir, "catalog.json"),
    JSON.stringify({
      version: 1,
      entries: [
        { id: "starter-a", name: "starter-a", description: "Starter staple", tags: ["starter-pack"], verified: true },
      ],
    })
  );
}

// Usage tracking has been running for `daysAgo` days (some other skill was used then).
function seedUsage(root: string, daysAgo: number) {
  const stateDir = join(root, ".claude", "omakase-state");
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "usage.json"), JSON.stringify({ "some-other-skill": Date.now() - daysAgo * 24 * 60 * 60 * 1000 }));
}

test("evaluateSessionStart offers to clear a stale skill even when the starter pack is incomplete", (t) => {
  const root = withIsolatedEnv(t);
  seedStarterCatalog(root); // starter-a is NOT installed
  const receiptsDir = join(root, "data", "claude-omakase", "installed");
  mkdirSync(join(root, "skills", "old-skill"), { recursive: true });
  mkdirSync(receiptsDir, { recursive: true });
  const oldIso = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
  writeFileSync(join(receiptsDir, "old-skill.json"), JSON.stringify({ id: "old-skill", installed_at: oldIso }));
  seedUsage(root, 60);

  const first = evaluateSessionStart({ source: "startup", sessionId: "s-1", commit: true });
  assert.equal(first.type, "prune");
  assert.equal(first.skillId, "old-skill");

  // Once that plate has been offered, the missing staple gets its turn.
  const second = evaluateSessionStart({ source: "startup", sessionId: "s-2", commit: true });
  assert.equal(second.type, "onboarding");
});

test("evaluateSessionStart never calls a skill idle for longer than usage has been tracked", (t) => {
  const root = withIsolatedEnv(t);
  seedStarterCatalog(root);
  mkdirSync(join(root, "skills", "starter-a"), { recursive: true }); // pack complete: no onboarding noise
  const receiptsDir = join(root, "data", "claude-omakase", "installed");
  mkdirSync(join(root, "skills", "old-skill"), { recursive: true });
  mkdirSync(receiptsDir, { recursive: true });
  const oldIso = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000).toISOString();
  writeFileSync(join(receiptsDir, "old-skill.json"), JSON.stringify({ id: "old-skill", installed_at: oldIso }));

  // No usage recorded at all (hookless host): unused and untracked look the same.
  assert.equal(evaluateSessionStart({ source: "startup", sessionId: "s-1", commit: false }).shouldNudge, false);
  // Tracking began 10 days ago: old-skill may have been used right before that.
  seedUsage(root, 10);
  assert.equal(evaluateSessionStart({ source: "startup", sessionId: "s-1", commit: false }).shouldNudge, false);
  seedUsage(root, 31);
  assert.equal(evaluateSessionStart({ source: "startup", sessionId: "s-1", commit: false }).type, "prune");
});

test("evaluateSessionStart offers nothing for clearing when the catalog shows no starter pack", (t) => {
  const root = withIsolatedEnv(t);
  // A catalog without any starter-pack entry (partial or broken copy): staples
  // can't be told apart from other skills.
  const cacheDir = join(root, "cache", "claude-omakase");
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(
    join(cacheDir, "catalog.json"),
    JSON.stringify({ version: 1, entries: [{ id: "other", name: "other", description: "x", tags: [] }] })
  );
  const receiptsDir = join(root, "data", "claude-omakase", "installed");
  mkdirSync(join(root, "skills", "starter-a"), { recursive: true });
  mkdirSync(receiptsDir, { recursive: true });
  const oldIso = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
  writeFileSync(join(receiptsDir, "starter-a.json"), JSON.stringify({ id: "starter-a", installed_at: oldIso }));
  seedUsage(root, 60);

  assert.notEqual(evaluateSessionStart({ source: "startup", sessionId: "s-1", commit: false }).type, "prune");
});

test("evaluateSessionStart treats a never-recommend staple as done, not missing", (t) => {
  const root = withIsolatedEnv(t);
  seedStarterCatalog(root);
  const dataDir = join(root, "data", "claude-omakase");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "declined.json"), JSON.stringify({ declined: ["starter-a"] }));

  assert.equal(evaluateSessionStart({ source: "startup", sessionId: "s-1", commit: false }).shouldNudge, false);
});

test("evaluatePromptSubmit ignores short prompts, slash commands, installed, and declined skills", (t) => {
  const root = withIsolatedEnv(t);
  assert.equal(evaluatePromptSubmit({ prompt: "short", commit: false }).shouldNudge, false);
  assert.equal(evaluatePromptSubmit({ prompt: "/command arg", commit: false }).shouldNudge, false);

  const cacheDir = join(root, "cache", "claude-omakase");
  const dataDir = join(root, "data", "claude-omakase");
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(
    join(cacheDir, "catalog.json"),
    JSON.stringify({
      version: 1,
      entries: [
        {
          id: "python-cli",
          name: "Python CLI",
          description: "Build CLI tools in Python.",
          tags: ["python", "cli"],
          verified: true,
        },
      ],
    })
  );

  // Declined skill must be skipped
  writeFileSync(join(dataDir, "declined.json"), JSON.stringify({ declined: ["python-cli"] }));
  const skipped = evaluatePromptSubmit({
    prompt: "help me build a python cli tool",
    sessionId: "mcp-s1",
    commit: true,
  });
  assert.equal(skipped.shouldNudge, false);

  // Once un-declined, it suggests and commits budget
  writeFileSync(join(dataDir, "declined.json"), JSON.stringify({ declined: [] }));
  const hit = evaluatePromptSubmit({
    prompt: "help me build a python cli tool",
    sessionId: "mcp-s2",
    commit: true,
  });
  assert.equal(hit.shouldNudge, true);
  assert.equal(hit.skillId, "python-cli");
});
