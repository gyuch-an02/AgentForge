import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { handle as doctor } from "./doctor.js";
import { handle as listInstalled } from "./list-installed.js";

test("doctor: healthy skill = non-empty SKILL.md + receipt", async (t) => {
  const env = await withState(t);
  await installSkill(
    env,
    "good-skill",
    "---\nname: good-skill\ndescription: A valid skill.\n---\n# real content\n"
  );

  const res = await doctor();
  const skill = res.skills.find((s) => s.id === "good-skill");
  assert.ok(skill);
  assert.equal(skill.skill_md_exists, true);
  assert.equal(skill.skill_md_empty, false);
  assert.equal(skill.skill_md_has_description, true);
  assert.equal(skill.receipt_exists, true);
  assert.equal(res.healthy, 1);
  assert.equal(res.issues, 0);
});

test("doctor: a zero-byte SKILL.md is flagged, not counted healthy", async (t) => {
  const env = await withState(t);
  await installSkill(env, "hollow-skill", "");

  const res = await doctor();
  const skill = res.skills.find((s) => s.id === "hollow-skill");
  assert.ok(skill);
  assert.equal(skill.skill_md_exists, true);
  assert.equal(skill.skill_md_empty, true, "zero bytes → Claude Code ignores it");
  assert.equal(res.healthy, 0);
  assert.equal(res.issues, 1);
});

test("doctor: a receipt without a skill dir is an issue (skill_md missing)", async (t) => {
  const env = await withState(t);
  await writeReceipt(env, "ghost-skill");

  const res = await doctor();
  const skill = res.skills.find((s) => s.id === "ghost-skill");
  assert.ok(skill);
  assert.equal(skill.skill_md_exists, false);
  assert.equal(skill.skill_md_empty, false);
  assert.equal(res.issues, 1);
});

test("doctor: a skill with missing binary or env requirement is flagged as needs_setup, not broken", async (t) => {
  const env = await withState(t);
  const skillMdWithReq = `---
name: missing-tool-skill
description: Skill requiring setup.
requirements:
  - bin:definitely-nonexistent-tool-999
  - env:OMAKASE_DOCTOR_MISSING_TOKEN
---
# Skill
`;
  await installSkill(env, "missing-tool-skill", skillMdWithReq);

  const res = await doctor();
  const skill = res.skills.find((s) => s.id === "missing-tool-skill");
  assert.ok(skill);
  assert.equal(skill.status, "needs_setup");
  assert.ok(skill.missing_requirements);
  assert.equal(skill.missing_requirements.length, 2);
  assert.ok(skill.setup_hints && skill.setup_hints.length >= 1);
  assert.equal(res.healthy, 0);
  assert.equal(res.needs_setup, 1);
  assert.equal(res.broken, 0);
  assert.equal(res.issues, 1);
  assert.ok(res.note, "should explain MCP process env visibility");
});

test("doctor & list_installed_skills: discover symlinked skills and honor CLAUDE_CONFIG_DIR", async (t) => {
  const env = await withState(t);
  const external = await mkdtemp(join(tmpdir(), "omakase-ext-skill-"));
  t.after(() => rm(external, { recursive: true, force: true }));
  await writeFile(join(external, "SKILL.md"), "# symlinked skill\n", "utf8");
  await mkdir(env.skillsDir, { recursive: true });
  await symlink(external, join(env.skillsDir, "linked-skill"));

  const listed = await listInstalled();
  assert.ok(listed.raw_skills_dir.includes("linked-skill"), "symlinked skill must appear in list_installed_skills");

  const doc = await doctor();
  const linked = doc.skills.find((s) => s.id === "linked-skill");
  assert.ok(linked, "symlinked skill must appear in doctor_skills");
  assert.equal(linked.status, "unmanaged");

  // Honor CLAUDE_CONFIG_DIR when CLAUDE_OMAKASE_SKILLS_DIR is unset
  const customCfg = await mkdtemp(join(tmpdir(), "omakase-claude-cfg-"));
  t.after(() => rm(customCfg, { recursive: true, force: true }));
  await mkdir(join(customCfg, "skills", "cfg-skill"), { recursive: true });
  await writeFile(join(customCfg, "skills", "cfg-skill", "SKILL.md"), "# custom cfg\n", "utf8");
  const prevSkills = process.env["CLAUDE_OMAKASE_SKILLS_DIR"];
  const prevCfg = process.env["CLAUDE_CONFIG_DIR"];
  delete process.env["CLAUDE_OMAKASE_SKILLS_DIR"];
  process.env["CLAUDE_CONFIG_DIR"] = customCfg;
  try {
    const customList = await listInstalled();
    assert.ok(customList.raw_skills_dir.includes("cfg-skill"), "CLAUDE_CONFIG_DIR/skills must be read");
  } finally {
    if (prevSkills === undefined) delete process.env["CLAUDE_OMAKASE_SKILLS_DIR"];
    else process.env["CLAUDE_OMAKASE_SKILLS_DIR"] = prevSkills;
    if (prevCfg === undefined) delete process.env["CLAUDE_CONFIG_DIR"];
    else process.env["CLAUDE_CONFIG_DIR"] = prevCfg;
  }
});

// --- helpers ---

interface Env {
  skillsDir: string;
  receiptsDir: string;
}

async function installSkill(env: Env, id: string, skillMd: string): Promise<void> {
  await mkdir(join(env.skillsDir, id), { recursive: true });
  await writeFile(join(env.skillsDir, id, "SKILL.md"), skillMd, "utf8");
  await writeReceipt(env, id);
}

async function writeReceipt(env: Env, id: string): Promise<void> {
  await mkdir(env.receiptsDir, { recursive: true });
  await writeFile(
    join(env.receiptsDir, `${id}.json`),
    JSON.stringify({ id, kind: "claude_code_skill", installed_at: "2026-06-11T00:00:00.000Z" }),
    "utf8"
  );
}

async function withState(t: Parameters<typeof test>[1]): Promise<Env> {
  const root = await mkdtemp(join(tmpdir(), "omakase-doctor-"));
  const saved: Record<string, string | undefined> = {};
  const set = (k: string, v: string) => {
    saved[k] = process.env[k];
    process.env[k] = v;
  };
  set("XDG_CACHE_HOME", join(root, "cache"));
  set("XDG_DATA_HOME", join(root, "data"));
  set("XDG_CONFIG_HOME", join(root, "config"));
  set("CLAUDE_OMAKASE_SKILLS_DIR", join(root, "skills"));
  saved["CLAUDE_OMAKASE_CATALOG_URL"] = process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];

  const catalogDir = join(root, "cache", "claude-omakase");
  await mkdir(catalogDir, { recursive: true });
  await writeFile(
    join(catalogDir, "catalog.json"),
    JSON.stringify({ version: 1, generated_at: "2026-06-11T00:00:00.000Z", entries: [] }),
    "utf8"
  );

  t.after(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(root, { recursive: true, force: true });
  });

  return {
    skillsDir: join(root, "skills"),
    receiptsDir: join(root, "data", "claude-omakase", "installed"),
  };
}
