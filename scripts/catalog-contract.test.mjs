// Offline contract for the committed catalog.json. This is the gate the
// auto-merging daily refresh PR has to pass (it runs in CI, no network), so it
// encodes what must be true of ANY catalog we ship — not what today's happens
// to contain.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const catalog = JSON.parse(readFileSync(new URL("catalog.json", root), "utf8"));
const entries = catalog.entries;

test("catalog: has the expected envelope and a plausible size", () => {
  assert.equal(catalog.version, 1);
  assert.ok(!Number.isNaN(Date.parse(catalog.generated_at)));
  // A refresh that collapsed to a handful of entries must never merge itself.
  assert.ok(entries.length >= 500, `only ${entries.length} entries`);
});

test("catalog: every entry is well-formed and installs over https into a safe path", () => {
  const ids = new Set();
  for (const e of entries) {
    const at = `entry ${JSON.stringify(e.id)}`;
    assert.match(e.id, /^[a-z0-9][a-z0-9._-]*$/, `${at}: id must be a flat slug`);
    assert.ok(!ids.has(e.id), `${at}: duplicate id`);
    ids.add(e.id);
    assert.ok(["claude_code_skill", "claude_skill"].includes(e.type), `${at}: type`);
    for (const k of ["name", "description"]) {
      assert.ok(typeof e[k] === "string" && e[k].trim(), `${at}: ${k}`);
    }
    assert.ok(Array.isArray(e.tags), `${at}: tags`);
    assert.equal(typeof e.verified, "boolean", `${at}: verified`);
    assert.ok(e.source?.adapter, `${at}: source.adapter`);
    const files = e.install?.skill_files ?? [];
    assert.ok(files.length > 0, `${at}: no skill_files`);
    for (const f of files) {
      assert.ok(String(f.source).startsWith("https://"), `${at}: non-https source`);
      const t = String(f.target);
      assert.ok(
        t && !t.startsWith("/") && !t.includes("\\") && !t.split("/").includes(".."),
        `${at}: unsafe target ${t}`
      );
    }
  }
});

test("catalog: verified entries are exactly the human-audited handpicked overlay", () => {
  const audited = readdirSync(fileURLToPath(new URL("handpicked/", root)))
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(new URL(`handpicked/${f}`, root), "utf8")))
    .filter((e) => e.verified === true)
    .map((e) => e.id)
    .sort();
  const verified = entries.filter((e) => e.verified).map((e) => e.id).sort();
  assert.deepEqual(verified, audited, "a refresh must never mint or drop a verified flag");
});
