import { test } from "node:test";
import assert from "node:assert/strict";
// No real rate-limit delay in tests — the adapter sleeps between live requests.
process.env["OMAKASE_SKILLSMP_INTERVAL_MS"] = "0";
import { fetch as fetchSkillsmp, normalize } from "./skillsmp.js";

test("normalize: real skillsmp hit with githubUrl tree path", () => {
  const entry = normalize({
    id: "tomevault-io-skills-registry-git-push",
    name: "git-push",
    author: "tomevault-io",
    description: "Push changes to a remote git repository.",
    githubUrl: "https://github.com/tomevault-io/skills-registry/tree/main/0x1abin--nanortc--git-push",
    skillUrl: "https://skillsmp.com/skills/tomevault-io-git-push",
    stars: 2,
  });

  assert.ok(entry);
  assert.equal(entry!.id, "tomevault-io-skills-registry-git-push");
  assert.equal(entry!.name, "git-push");
  assert.equal(entry!.author.name, "tomevault-io");
  assert.equal(entry!.type, "claude_code_skill");
  assert.equal(entry!.verified, false);
  assert.equal(entry!.source.adapter, "skillsmp");
  assert.equal(
    entry!.install.skill_files?.[0]?.source,
    "https://raw.githubusercontent.com/tomevault-io/skills-registry/main/0x1abin--nanortc--git-push/SKILL.md"
  );
  assert.equal(entry!.install.skill_files?.[0]?.target, "SKILL.md");
  assert.ok(entry!.tags.includes("skillsmp"));
});

test("normalize: plain repo githubUrl (no subpath) → root SKILL.md", () => {
  const entry = normalize({
    id: "simple-skill",
    name: "Simple Skill",
    description: "A simple skill.",
    githubUrl: "https://github.com/alice/simple-skill",
  });

  assert.ok(entry);
  assert.equal(
    entry!.install.skill_files?.[0]?.source,
    "https://raw.githubusercontent.com/alice/simple-skill/main/SKILL.md"
  );
});

test("normalize: returns null when githubUrl is absent", () => {
  const entry = normalize({
    id: "no-source",
    name: "No Source",
    description: "An entry with no githubUrl.",
  });
  assert.equal(entry, null);
});

test("normalize: returns null when description is missing", () => {
  const entry = normalize({
    id: "x",
    name: "X",
    githubUrl: "https://github.com/a/b",
  });
  assert.equal(entry, null);
});

test("normalize: slugifies name when id is absent", () => {
  const entry = normalize({
    name: "Mixed CASE name!",
    description: "x",
    githubUrl: "https://github.com/a/b",
  });
  assert.ok(entry);
  assert.equal(entry!.id, "mixed-case-name");
});

test("normalize: tolerates a null/non-object hit without throwing", () => {
  assert.equal(normalize(null as never), null);
  assert.equal(normalize("garbage" as never), null);
});

test("normalize: tolerates non-string fields from the untrusted API", () => {
  const entry = normalize({
    id: 42 as never,
    name: { nested: true } as never,
    description: "Valid description.",
    githubUrl: "https://github.com/a/b",
    author: 7 as never,
    skillUrl: [] as never,
  });
  // id falls back to slugified name; non-string name slugifies to "" → null is
  // also acceptable; the contract under test is "no throw, no garbage types".
  if (entry) {
    assert.equal(typeof entry.id, "string");
    assert.equal(typeof entry.author.name, "string");
    assert.equal(typeof entry.homepage, "string");
  }
});

test("normalize: a path-like id is slugified into a flat install dir name", () => {
  const entry = normalize({
    id: "owner/repo/My Skill",
    name: "My Skill",
    description: "A skill with a hostile id.",
    githubUrl: "https://github.com/a/b",
  });
  assert.ok(entry);
  assert.equal(entry!.id, "owner-repo-my-skill");
  assert.ok(!entry!.id.includes("/"));
});

test("fetch: handles nested data.skills response shape", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        success: true,
        data: {
          skills: [
            {
              id: "test-skill",
              name: "Test Skill",
              author: "tester",
              description: "A test skill.",
              githubUrl: "https://github.com/tester/test-skill/tree/main/skill",
            },
          ],
        },
        meta: { total: 1 },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );

  try {
    const entries = await fetchSkillsmp();
    assert.ok(entries.length > 0, "should parse nested data.skills");
    assert.equal(entries[0]!.id, "test-skill");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("fetch: preserves distinct skill paths from the same repository", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        success: true,
        data: {
          skills: [
            {
              id: "collection-alpha",
              name: "Alpha",
              author: "skills",
              description: "Alpha skill.",
              githubUrl: "https://github.com/org/skill-collection/tree/main/alpha",
              stars: 100,
            },
            {
              id: "collection-beta",
              name: "Beta",
              author: "skills",
              description: "Beta skill.",
              githubUrl: "https://github.com/org/skill-collection/tree/main/beta",
              stars: 10,
            },
          ],
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );

  try {
    const entries = await fetchSkillsmp();
    assert.equal(entries.length, 2);
    assert.deepEqual(
      entries.map((entry) => entry.id).sort(),
      ["collection-alpha", "collection-beta"]
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("fetch: includes CI-side intent seeds as deterministic search terms", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.searchParams.get("q") !== "browser automation") {
      return new Response(JSON.stringify({ success: true, data: { skills: [] } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          skills: [
            {
              id: "remote-debugger",
              name: "Remote Debugger",
              author: "skills",
              description: "Debug remote sessions.",
              githubUrl: "https://github.com/org/browser-skills/tree/main/debugger",
              stars: 10,
            },
          ],
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };

  // Seeds rotate by UTC day; pin day 0 so the budget reaches this seed.
  const realNow = Date.now;
  Date.now = () => 0;
  try {
    const entries = await fetchSkillsmp();
    const entry = entries.find((candidate) => candidate.id === "remote-debugger");
    assert.ok(entry);
    assert.equal(entry!.search_terms, undefined, "the seed query is not a search term of the skill");
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = realNow;
  }
});

test("fetch: the seed list rotates by UTC day", async () => {
  const originalFetch = globalThis.fetch;
  const realNow = Date.now;
  const firstQuery = async (day: number) => {
    let first: string | null = null;
    globalThis.fetch = async (input) => {
      first ??= new URL(String(input)).searchParams.get("q");
      return new Response(JSON.stringify({ success: true, data: { skills: [] } }), { status: 200 });
    };
    Date.now = () => day * 86_400_000;
    await fetchSkillsmp();
    return first;
  };
  try {
    assert.notEqual(await firstQuery(0), await firstQuery(1));
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = realNow;
  }
});

test("fetch: gracefully handles empty or malformed response", async () => {
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const logged: string[] = [];
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  console.error = (msg?: unknown) => logged.push(String(msg));

  try {
    const entries = await fetchSkillsmp();
    assert.deepEqual(entries, []);
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
});
