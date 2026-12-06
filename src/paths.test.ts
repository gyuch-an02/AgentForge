import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  bundledCatalogPath,
  claudeCodeSkillsDir,
  installedRecordsDir,
  omakaseCacheDir,
  omakaseConfigDir,
  omakaseStateDir,
  profilePath,
} from "./paths.js";

const envKeys = [
  "CLAUDE_OMAKASE_SKILLS_DIR",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
];

function withCleanPathEnv(run: () => void): void {
  const saved = new Map(envKeys.map((key) => [key, process.env[key]]));
  for (const key of envKeys) delete process.env[key];

  try {
    run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("claudeCodeSkillsDir honors its override and defaults to ~/.claude/skills", () => {
  withCleanPathEnv(() => {
    const override = join(tmpdir(), "custom-skills");
    process.env["CLAUDE_OMAKASE_SKILLS_DIR"] = override;
    assert.equal(claudeCodeSkillsDir(), override);

    delete process.env["CLAUDE_OMAKASE_SKILLS_DIR"];
    assert.equal(claudeCodeSkillsDir(), join(homedir(), ".claude", "skills"));
  });
});

test("XDG overrides determine the state, config, cache, records, and profile paths", () => {
  withCleanPathEnv(() => {
    const dataHome = join(tmpdir(), "omakase-data");
    const configHome = join(tmpdir(), "omakase-config");
    const cacheHome = join(tmpdir(), "omakase-cache");
    process.env["XDG_DATA_HOME"] = dataHome;
    process.env["XDG_CONFIG_HOME"] = configHome;
    process.env["XDG_CACHE_HOME"] = cacheHome;

    assert.equal(omakaseStateDir(), join(dataHome, "claude-omakase"));
    assert.equal(omakaseConfigDir(), join(configHome, "claude-omakase"));
    assert.equal(omakaseCacheDir(), join(cacheHome, "claude-omakase"));
    assert.equal(installedRecordsDir(), join(dataHome, "claude-omakase", "installed"));
    assert.equal(profilePath(), join(configHome, "claude-omakase", "profile.json"));
  });
});

test("bundledCatalogPath points to the bundled catalog file", () => {
  withCleanPathEnv(() => {
    assert.ok(existsSync(bundledCatalogPath()));
  });
});
