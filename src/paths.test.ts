import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import {
  bundledCatalogPath,
  claudeCodeSkillsDir,
  installedRecordsDir,
  omakaseCacheDir,
  omakaseConfigDir,
  omakaseStateDir,
  profilePath,
} from "./paths.js";

function withEnv(t: Parameters<typeof test>[1], keys: string[]): void {
  const saved = new Map<string, string | undefined>();
  for (const key of keys) {
    saved.set(key, process.env[key]);
  }
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test("claudeCodeSkillsDir respects CLAUDE_OMAKASE_SKILLS_DIR and defaults to .claude/skills", (t) => {
  withEnv(t, ["CLAUDE_OMAKASE_SKILLS_DIR", "CLAUDE_CONFIG_DIR"]);

  delete process.env["CLAUDE_OMAKASE_SKILLS_DIR"];
  delete process.env["CLAUDE_CONFIG_DIR"];
  assert.equal(
    claudeCodeSkillsDir().endsWith(join(".claude", "skills")),
    true
  );

  process.env["CLAUDE_CONFIG_DIR"] = "/tmp/claude-profile";
  assert.equal(claudeCodeSkillsDir(), join("/tmp/claude-profile", "skills"));

  process.env["CLAUDE_OMAKASE_SKILLS_DIR"] = "/tmp/custom-skills";
  assert.equal(claudeCodeSkillsDir(), "/tmp/custom-skills");
});

test("XDG_*_HOME overrides state, config, and cache dirs and each ends in claude-omakase", (t) => {
  withEnv(t, ["XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"]);

  delete process.env["XDG_DATA_HOME"];
  delete process.env["XDG_CONFIG_HOME"];
  delete process.env["XDG_CACHE_HOME"];
  assert.equal(basename(omakaseStateDir()), "claude-omakase");
  assert.equal(basename(omakaseConfigDir()), "claude-omakase");
  assert.equal(basename(omakaseCacheDir()), "claude-omakase");

  process.env["XDG_DATA_HOME"] = "/tmp/xdg-data";
  process.env["XDG_CONFIG_HOME"] = "/tmp/xdg-config";
  process.env["XDG_CACHE_HOME"] = "/tmp/xdg-cache";

  assert.equal(omakaseStateDir(), join("/tmp/xdg-data", "claude-omakase"));
  assert.equal(omakaseConfigDir(), join("/tmp/xdg-config", "claude-omakase"));
  assert.equal(omakaseCacheDir(), join("/tmp/xdg-cache", "claude-omakase"));
});

test("installedRecordsDir and profilePath sit under the matching XDG base", (t) => {
  withEnv(t, ["XDG_DATA_HOME", "XDG_CONFIG_HOME"]);

  process.env["XDG_DATA_HOME"] = "/tmp/xdg-data";
  process.env["XDG_CONFIG_HOME"] = "/tmp/xdg-config";

  assert.equal(
    installedRecordsDir(),
    join("/tmp/xdg-data", "claude-omakase", "installed")
  );
  assert.equal(
    profilePath(),
    join("/tmp/xdg-config", "claude-omakase", "profile.json")
  );
});

test("bundledCatalogPath points at an existing catalog.json", () => {
  const catalogPath = bundledCatalogPath();
  assert.equal(basename(catalogPath), "catalog.json");
  assert.equal(existsSync(catalogPath), true);
});
