import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isBinaryAvailable,
  isEnvAvailable,
  normalizeRequirement,
  checkRequirement,
  checkRequirements,
  extractRequirements,
} from "./prerequisites.js";

test("isBinaryAvailable finds existing node binary, rejects nonexistent and directories", () => {
  assert.equal(isBinaryAvailable("node"), true);
  assert.equal(isBinaryAvailable("definitely-nonexistent-binary-12345"), false);

  const dir = mkdtempSync(join(tmpdir(), "omakase-bin-dir-"));
  try {
    assert.equal(isBinaryAvailable(dir), false, "a directory path must not count as an executable binary");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("isEnvAvailable detects set and unset environment variables", () => {
  process.env["TEST_OMAKASE_ENV_VAR"] = "some_value";
  assert.equal(isEnvAvailable("TEST_OMAKASE_ENV_VAR"), true);
  assert.equal(isEnvAvailable("TEST_OMAKASE_NONEXISTENT_VAR"), false);
  delete process.env["TEST_OMAKASE_ENV_VAR"];
});

test("normalizeRequirement classifies bin:, env:, all-caps, and common tools", () => {
  assert.deepEqual(normalizeRequirement("bin:playwright"), { type: "bin", name: "playwright" });
  assert.deepEqual(normalizeRequirement("env:GITHUB_TOKEN"), { type: "env", name: "GITHUB_TOKEN" });
  assert.deepEqual(normalizeRequirement("OPENAI_API_KEY"), { type: "env", name: "OPENAI_API_KEY" });
  assert.deepEqual(normalizeRequirement("docker"), { type: "bin", name: "docker" });
  assert.deepEqual(normalizeRequirement("custom-thing"), { type: "unknown", name: "custom-thing" });
});

test("checkRequirement evaluates a single requirement and surfaces install hints when missing", () => {
  const req = checkRequirement("bin:node");
  assert.equal(req.satisfied, true);
  assert.equal(req.type, "bin");
  assert.equal(req.name, "node");
  assert.equal(req.installHint, undefined);

  const missingEnv = checkRequirement("env:OMAKASE_MISSING_TOKEN_XYZ");
  assert.equal(missingEnv.satisfied, false);
  assert.match(missingEnv.installHint ?? "", /export OMAKASE_MISSING_TOKEN_XYZ/);
});

test("checkRequirements deduplicates normalized requirements and separates bins vs env", () => {
  const res = checkRequirements([
    "node",
    "bin:node",
    "bin:definitely-nonexistent-tool-xyz",
    "env:OMAKASE_UNSET_KEY_999",
  ]);
  assert.equal(res.satisfied, false);
  assert.equal(res.checks.length, 3);
  assert.deepEqual(res.missingBins, ["definitely-nonexistent-tool-xyz"]);
  assert.deepEqual(res.missingEnv, ["OMAKASE_UNSET_KEY_999"]);
  assert.equal(res.missing.length, 2);
});

test("extractRequirements parses block/inline/nested frontmatter and markdown sections without prose false positives", () => {
  const skillMd = `---
name: sample-tool
requirements: [bin:ffmpeg, env:CUSTOM_API_KEY]
requires:
  bins:
    - jq
  env:
    - STRIPE_API_KEY
---
# Sample Tool

## Prerequisites
- Go to https://example.com/go/setup and copy YOUR_API_KEY.
- Optional: docker for containerized runs.
- Requires node and playwright installed, plus \`go\` for compiling helpers.
- Requires GITHUB_TOKEN environment variable.
`;
  const reqs = extractRequirements({ requirements: ["bin:python3"] }, skillMd);
  assert.ok(reqs.includes("bin:python3"));
  assert.ok(reqs.includes("bin:ffmpeg"));
  assert.ok(reqs.includes("env:CUSTOM_API_KEY"));
  assert.ok(reqs.includes("bin:jq"));
  assert.ok(reqs.includes("env:STRIPE_API_KEY"));
  assert.ok(reqs.includes("bin:node"));
  assert.ok(reqs.includes("bin:playwright"));
  assert.ok(reqs.includes("bin:go"), "explicit backticked `go` is extracted");
  assert.ok(reqs.includes("env:GITHUB_TOKEN"));
  assert.equal(reqs.includes("env:YOUR_API_KEY"), false, "placeholder env vars must be ignored");
  assert.equal(reqs.includes("bin:docker"), false, "optional bullet lines must be ignored");
});

test("extractRequirements does not treat plain English 'Go to' as the Go compiler", () => {
  const skillMd = `# Guide

## Prerequisites
- Go to settings and enable the API.
- Ready to go once configured.
`;
  const reqs = extractRequirements(null, skillMd);
  assert.equal(reqs.includes("bin:go"), false);
});
