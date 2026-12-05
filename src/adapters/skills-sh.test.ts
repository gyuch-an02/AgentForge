import { test } from "node:test";
import assert from "node:assert/strict";
import { locate, normalize, parseRow } from "./skills-sh.js";

test("parseRow: accepts a GitHub owner/repo row", () => {
  assert.deepEqual(
    parseRow({ source: "anthropics/skills", skillId: "pdf", installs: 10, isOfficial: true }),
    { repo: "anthropics/skills", skillId: "pdf", installs: 10, official: true }
  );
});

test("parseRow: rejects non-GitHub sources and malformed rows", () => {
  assert.equal(parseRow({ source: "uizze.sh", skillId: "ui-taste", installs: 5 }), null);
  assert.equal(parseRow({ source: "a/b", skillId: "../x", installs: 5 }), null);
  assert.equal(parseRow({ source: "a/b", skillId: "x", installs: "many" }), null);
  assert.equal(parseRow(null as never), null);
});

test("locate: matches the directory named after the skill, shallowest first", () => {
  const paths = [
    "docs/zh/skills/tdd/SKILL.md",
    "skills/tdd/SKILL.md",
    "skills/tdd-extra/SKILL.md",
  ];
  assert.equal(locate(paths, "tdd"), "skills/tdd/SKILL.md");
});

test("locate: falls back to a repo's only SKILL.md, never guesses among several", () => {
  assert.equal(locate(["SKILL.md"], "whatever"), "SKILL.md");
  assert.equal(locate(["a/SKILL.md", "b/SKILL.md"], "c"), null);
});

test("normalize: carries installs + official trust, id is repo-scoped", () => {
  const e = normalize(
    { repo: "anthropics/skills", skillId: "pdf", installs: 244510, official: true },
    "https://raw.githubusercontent.com/anthropics/skills/HEAD/skills/pdf/SKILL.md",
    "Work with PDF files.",
    null
  );
  assert.ok(e);
  assert.equal(e.id, "anthropics-skills-pdf");
  assert.equal(e.name, "pdf");
  assert.equal(e.installs, 244510);
  assert.equal(e.source_trust, "official");
  assert.equal(e.verified, false);
});

test("normalize: no description → no entry", () => {
  assert.equal(
    normalize({ repo: "a/b", skillId: "x", installs: 1, official: false }, "https://x", null, null),
    null
  );
});
