import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { handle } from "./update-skill.js";
import type { Entry } from "../types.js";

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "demo-skill",
    name: "Demo Skill",
    type: "claude_code_skill",
    description: "A skill used in update tests.",
    tags: ["test"],
    verified: true,
    author: { name: "tester" },
    install: {
      skill_files: [{ source: "https://example.com/SKILL.md", target: "SKILL.md" }],
    },
    source: { adapter: "test" },
    ...overrides,
  };
}

async function withIsolatedCatalog<T>(
  entries: Entry[],
  run: (root: string) => Promise<T>
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "omakase-update-skill-"));
  const keys = [
    "CLAUDE_OMAKASE_CATALOG_URL",
    "CLAUDE_OMAKASE_SKILLS_DIR",
    "OMAKASE_ALLOW_LIVE_FETCH",
    "XDG_CACHE_HOME",
  ];
  const saved = new Map(keys.map((key) => [key, process.env[key]]));
  process.env["CLAUDE_OMAKASE_CATALOG_URL"] = "off";
  process.env["CLAUDE_OMAKASE_SKILLS_DIR"] = join(root, "skills");
  delete process.env["OMAKASE_ALLOW_LIVE_FETCH"];
  process.env["XDG_CACHE_HOME"] = join(root, "cache");

  try {
    const catalogDir = join(root, "cache", "claude-omakase");
    await mkdir(catalogDir, { recursive: true });
    await writeFile(
      join(catalogDir, "catalog.json"),
      JSON.stringify({ version: 1, generated_at: "2026-12-06T00:00:00.000Z", entries }),
      "utf8"
    );
    return await run(root);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
}

test("update_skill: rejects an unknown catalog id", async () => {
  await withIsolatedCatalog([], async () => {
    await assert.rejects(handle({ id: "missing-skill" }), /unknown catalog entry: missing-skill/);
  });
});

test("update_skill: rejects entries without skill files", async () => {
  await withIsolatedCatalog(
    [entry({ install: {} })],
    async () => {
      await assert.rejects(handle({ id: "demo-skill" }), /no skill_files for this entry/);
    }
  );
});

test("update_skill: force-reinstalls files without making a network request", async () => {
  await withIsolatedCatalog([entry()], async (root) => {
    const skillDir = join(root, "skills", "demo-skill");
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(skillDir, "old.txt"), "old", "utf8");

    const originalFetch = globalThis.fetch;
    let fetchedUrl: string | undefined;
    globalThis.fetch = async (input) => {
      fetchedUrl = String(input);
      return new Response("updated skill", { status: 200 });
    };

    try {
      const result = await handle({ id: "demo-skill" });

      assert.deepEqual(result, {
        ok: true,
        id: "demo-skill",
        updated: true,
        message: `Updated skill "Demo Skill" at ${skillDir}.`,
      });
      assert.equal(fetchedUrl, "https://example.com/SKILL.md");
      assert.equal(existsSync(join(skillDir, "old.txt")), false);
      assert.equal(await readFile(join(skillDir, "SKILL.md"), "utf8"), "updated skill");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
