import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { handle, findSkillInput, findCandidates } from "./find-skill.js";

test("find_skill: empty catalog returns zero matches without throwing", async (t) => {
  const cacheDir = await mkdtemp(join(tmpdir(), "omakase-cache-"));
  const originalCache = process.env["XDG_CACHE_HOME"];
  const originalRemote = process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  t.after(() => {
    if (originalRemote === undefined) {
      delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
    } else {
      process.env["CLAUDE_OMAKASE_CATALOG_URL"] = originalRemote;
    }
  });

  process.env["XDG_CACHE_HOME"] = cacheDir;
  delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  await writeFile(
    join(cacheDir, "claude-omakase", "catalog.json"),
    JSON.stringify({
      version: 1,
      generated_at: "2026-05-27T00:00:00.000Z",
      entries: [],
    }),
    "utf8"
  ).catch(async (e) => {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    await import("node:fs").then(({ mkdirSync }) =>
      mkdirSync(join(cacheDir, "claude-omakase"), { recursive: true })
    );
    await writeFile(
      join(cacheDir, "claude-omakase", "catalog.json"),
      JSON.stringify({
        version: 1,
        generated_at: "2026-05-27T00:00:00.000Z",
        entries: [],
      }),
      "utf8"
    );
  });

  try {
    const result = await handle({ task_description: "anything", limit: 5 });

    assert.deepEqual(result.matches, []);
    assert.equal(result.total_in_catalog, 0);
  } finally {
    if (originalCache === undefined) {
      delete process.env["XDG_CACHE_HOME"];
    } else {
      process.env["XDG_CACHE_HOME"] = originalCache;
    }
    await rm(cacheDir, { recursive: true, force: true });
  }
});

async function withCatalog<T>(entries: object[], fn: () => Promise<T>): Promise<T> {
  const cacheDir = await mkdtemp(join(tmpdir(), "omakase-cache-"));
  const home = await mkdtemp(join(tmpdir(), "omakase-home-"));
  const saved = { c: process.env["XDG_CACHE_HOME"], u: process.env["CLAUDE_OMAKASE_CATALOG_URL"], h: process.env["HOME"] };
  process.env["XDG_CACHE_HOME"] = cacheDir;
  process.env["HOME"] = home;
  delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  await mkdir(join(cacheDir, "claude-omakase"), { recursive: true });
  await writeFile(
    join(cacheDir, "claude-omakase", "catalog.json"),
    JSON.stringify({ version: 1, generated_at: "2026-12-09T00:00:00.000Z", entries }),
    "utf8"
  );
  try {
    return await fn();
  } finally {
    for (const [k, v] of [["XDG_CACHE_HOME", saved.c], ["CLAUDE_OMAKASE_CATALOG_URL", saved.u], ["HOME", saved.h]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(cacheDir, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
}

const skill = (id: string, description: string, over: object = {}) => ({
  id,
  name: id,
  type: "claude_code_skill",
  description,
  tags: [],
  verified: false,
  author: { name: "t" },
  install: { skill_files: [{ source: "https://example.com/SKILL.md", target: "SKILL.md" }] },
  source: { adapter: "test" },
  ...over,
});

test("find_skill: one compact line per candidate, no duplicated table, default limit 15", async () => {
  const entries = [
    skill("pdf-to-xlsx", "Use this skill whenever the user wants to extract tables from PDF files into Excel", { verified: true, search_terms: ["엑셀", "변환"] }),
    ...Array.from({ length: 30 }, (_, i) => skill(`pdf-helper-${i}`, `Handles pdf files variant ${i}`)),
  ];
  await withCatalog(entries, async () => {
    const args = findSkillInput.parse({ task_description: "PDF를 엑셀로 변환해줘" });
    assert.equal(args.limit, 15);
    const res = await handle(args);
    assert.deepEqual(Object.keys(res).sort(), ["catalog_generated_at", "matches", "next_step", "total_in_catalog"]);
    assert.ok(res.matches.length <= 15);
    assert.ok(res.matches.every((m) => typeof m === "string" && !m.includes("\n")));
    assert.equal(res.matches[0], "pdf-to-xlsx|✓ extract tables from PDF files into Excel");
    assert.match(res.next_step, /single best candidate/i);
  });
});

test("find_skill: a Korean question is not an empty result", async () => {
  await withCatalog([skill("slack-notify", "Post messages to Slack", { search_terms: ["슬랙", "알림"] })], async () => {
    const res = await handle(findSkillInput.parse({ task_description: "슬랙으로 알림을 보내고 싶어" }));
    assert.equal(res.matches.length, 1);
    assert.ok(res.matches[0]!.startsWith("slack-notify|"));
  });
});

test("findCandidates returns structured entries for the interactive installer", async () => {
  await withCatalog([skill("a-skill", "does review things", { verified: true })], async () => {
    const { results, total } = await findCandidates(findSkillInput.parse({ task_description: "review" }));
    assert.equal(total, 1);
    assert.equal(results[0]?.entry.id, "a-skill");
    assert.equal(results[0]?.entry.verified, true);
  });
});
