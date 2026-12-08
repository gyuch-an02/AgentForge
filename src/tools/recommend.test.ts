import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { recommendInput, handle } from "./recommend.js";
import type { Entry } from "../types.js";

// Minimal fake MCP server exposing only what serveStarterPack touches.
function fakeServer(opts: {
  elicitation?: boolean;
  elicitResult?: { action: string; content?: Record<string, unknown> };
  elicitThrows?: string;
  onElicit?: () => void;
}) {
  return {
    getClientCapabilities: () => (opts.elicitation ? { elicitation: {} } : {}),
    elicitInput: async () => {
      opts.onElicit?.();
      if (opts.elicitThrows) throw new Error(opts.elicitThrows);
      return opts.elicitResult ?? { action: "decline" };
    },
  } as never;
}

// Offline starter entry — empty skill_files makes install write a local stub
// instead of fetching over https, so the picker-install tests never touch the
// network.
function offlineStarter(id: string, tags: string[] = []): Entry {
  return {
    id,
    name: id.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" "),
    type: "claude_code_skill",
    description: `The ${id} skill.`,
    tags: ["starter-pack", ...tags],
    verified: true,
    author: { name: "Test" },
    install: { skill_files: [] },
    source: { adapter: "test" },
  };
}

test("recommend_skills: first-time user with explicit context gets a catalog match, not forced starter pack", async (t) => {
  await withIsolatedOmakaseState(t, [
    starterEntry({
      id: "jupyter-notebook",
      name: "Jupyter Notebook",
      description: "Work with notebooks and data analysis.",
      tags: ["starter-pack", "python", "data"],
    }),
    starterEntry({
      id: "playwright",
      name: "Playwright",
      description: "Browser automation and frontend testing.",
      tags: ["browser", "testing", "frontend"],
    }),
    starterEntry({
      id: "openai-docs",
      name: "OpenAI Docs",
      description: "Use current OpenAI API documentation.",
      tags: ["starter-pack", "openai", "docs"],
    }),
  ]);

  const result = await handle(
    recommendInput.parse({
      context: "I mostly do browser testing work",
    })
  );

  assert.equal(result.mode, "profile-search", "explicit ask beats onboarding even on a first session");
  assert.equal(result.recommendations[0]?.id, "playwright");
});

test("recommend_skills: first-time starter pack (no context) returns full checklist, profile-ranked", async (t) => {
  await withIsolatedOmakaseState(
    t,
    [
      starterEntry({
        id: "jupyter-notebook",
        name: "Jupyter Notebook",
        description: "Work with notebooks and data analysis.",
        tags: ["starter-pack", "python", "data"],
      }),
      starterEntry({
        id: "playwright",
        name: "Playwright",
        description: "Browser automation and frontend testing.",
        tags: ["starter-pack", "browser", "testing", "frontend"],
      }),
      starterEntry({
        id: "openai-docs",
        name: "OpenAI Docs",
        description: "Use current OpenAI API documentation.",
        tags: ["starter-pack", "openai", "docs"],
      }),
    ],
    [],
    { role: "frontend browser testing" }
  );

  const result = await handle(recommendInput.parse({}));

  // Onboarding exception: present every staple as a checklist, not one pick.
  assert.equal(result.mode, "starter-pack");
  assert.equal(result.present_as, "checklist");
  assert.equal(result.recommendations.length, 3, "all staples returned for the checklist");
  assert.equal(result.recommendations[0]?.id, "playwright", "most relevant ranked first by profile");
});

test("recommend_skills: first-time checklist ignores limit and returns all staples", async (t) => {
  await withIsolatedOmakaseState(t, [
    starterEntry({
      id: "alpha",
      name: "Alpha",
      description: "First default.",
      tags: ["starter-pack", "alpha", "one"],
    }),
    starterEntry({
      id: "beta",
      name: "Beta",
      description: "Second default.",
      tags: ["starter-pack", "beta", "two"],
    }),
    starterEntry({
      id: "gamma",
      name: "Gamma",
      description: "Third default.",
      tags: ["starter-pack", "gamma", "three"],
    }),
  ]);

  // limit is irrelevant in checklist mode — the whole pack is always returned.
  const result = await handle(recommendInput.parse({ limit: 1 }));

  assert.equal(result.mode, "starter-pack");
  assert.equal(result.present_as, "checklist");
  assert.equal(result.recommendations.length, 3);
});

test("recommend_skills: incomplete starter pack returns ALL missing staples as a checklist", async (t) => {
  await withIsolatedOmakaseState(
    t,
    [
      starterEntry({
        id: "grill-me",
        name: "Grill Me",
        description: "Stress-test your plans.",
        tags: ["starter-pack", "planning"],
      }),
      starterEntry({
        id: "quick-review",
        name: "Quick Review",
        description: "Severity-tagged code review.",
        tags: ["starter-pack", "review"],
      }),
      starterEntry({
        id: "write-a-skill",
        name: "Write a Skill",
        description: "Turn a workflow into a skill.",
        tags: ["starter-pack", "meta"],
      }),
    ],
    ["grill-me"]
  );

  const result = await handle(recommendInput.parse({}));

  // Onboarding exception: surface every missing staple, not just the best one.
  assert.equal(result.mode, "starter-pack-gap");
  assert.equal(result.present_as, "checklist");
  assert.equal(result.recommendations.length, 2);
  const ids = result.recommendations.map((r) => r.id).sort();
  assert.deepEqual(ids, ["quick-review", "write-a-skill"]);
  assert.deepEqual([...result.missing_starter_pack].sort(), ["quick-review", "write-a-skill"]);
});

test("recommend_skills: complete starter pack falls through to verified-defaults", async (t) => {
  await withIsolatedOmakaseState(
    t,
    [
      starterEntry({
        id: "grill-me",
        name: "Grill Me",
        description: "Stress-test your plans.",
        tags: ["starter-pack", "planning"],
      }),
      starterEntry({
        id: "extra-skill",
        name: "Extra Skill",
        description: "Some other verified skill.",
        tags: ["misc"],
      }),
    ],
    ["grill-me"]
  );

  const result = await handle(recommendInput.parse({}));

  assert.equal(result.mode, "verified-defaults");
  assert.ok(result.recommendations.every((r) => r.id !== "grill-me"));
});

test("recommend_skills: whitespace-only context does not suppress the gap nudge", async (t) => {
  await withIsolatedOmakaseState(
    t,
    [
      starterEntry({ id: "grill-me", name: "Grill Me", description: "Plans.", tags: ["starter-pack", "planning"] }),
      starterEntry({ id: "quick-review", name: "Quick Review", description: "Review.", tags: ["starter-pack", "review"] }),
    ],
    ["grill-me"]
  );

  const result = await handle(recommendInput.parse({ context: "   " }));

  assert.equal(result.mode, "starter-pack-gap", "blank context is not a real ask");
  assert.equal(result.recommendations[0]?.id, "quick-review");
});

test("recommend_skills: explicit context suppresses the gap and searches the catalog", async (t) => {
  await withIsolatedOmakaseState(
    t,
    [
      starterEntry({ id: "grill-me", name: "Grill Me", description: "Plans.", tags: ["starter-pack", "planning"] }),
      starterEntry({
        id: "quick-review",
        name: "Quick Review",
        description: "Severity-tagged code review.",
        tags: ["starter-pack", "review"],
      }),
    ],
    ["grill-me"]
  );

  const result = await handle(recommendInput.parse({ context: "I need code review help" }));

  assert.equal(result.mode, "profile-search", "an explicit ask beats onboarding");
  assert.equal(result.recommendations[0]?.id, "quick-review");
});

test("recommend_skills: profile ranks which missing starter to surface", async (t) => {
  await withIsolatedOmakaseState(
    t,
    [
      starterEntry({ id: "grill-me", name: "Grill Me", description: "Plans.", tags: ["starter-pack", "planning"] }),
      starterEntry({
        id: "playwright",
        name: "Playwright",
        description: "Browser automation.",
        tags: ["starter-pack", "frontend", "browser"],
      }),
      starterEntry({
        id: "jupyter",
        name: "Jupyter",
        description: "Data notebooks.",
        tags: ["starter-pack", "python", "data"],
      }),
    ],
    ["grill-me"],
    { role: "frontend developer" }
  );

  // No explicit ask, but a profile is saved → gap still fires, and the profile
  // ranks the frontend-flavored missing staple ahead of the data one.
  const result = await handle(recommendInput.parse({}));

  assert.equal(result.mode, "starter-pack-gap");
  assert.equal(result.recommendations[0]?.id, "playwright", "profile steers the gap pick");
});

test("recommend_skills: explicit context outranks a strong profile match", async (t) => {
  await withIsolatedOmakaseState(
    t,
    [
      starterEntry({
        id: "playwright",
        name: "Playwright",
        description: "Browser automation and frontend testing.",
        tags: ["frontend", "browser", "testing"],
      }),
      starterEntry({
        id: "quick-review",
        name: "Quick Review",
        description: "Severity-tagged code review of any diff.",
        tags: ["code-review", "review", "diff"],
      }),
    ],
    ["seed-skill"], // returning user (non-empty install) so we reach profile-search
    { role: "frontend developer" }
  );

  // Profile (frontend) would pull Playwright; the explicit ask is about reviews.
  const result = await handle(recommendInput.parse({ context: "I keep doing code review by hand" }));

  assert.equal(result.mode, "profile-search");
  assert.equal(
    result.recommendations[0]?.id,
    "quick-review",
    "the explicit ask must beat the profile's frontend bias"
  );
});

test("recommend_skills: profile IDE preferences participate in ranking", async (t) => {
  await withIsolatedOmakaseState(
    t,
    [
      starterEntry({
        id: "jupyter-notebook",
        name: "Jupyter Notebook",
        description: "Work with notebooks and data analysis.",
        tags: ["jupyter", "notebook", "python", "data"],
      }),
      starterEntry({
        id: "playwright",
        name: "Playwright",
        description: "Browser automation and frontend testing.",
        tags: ["browser", "testing", "frontend"],
      }),
    ],
    ["seed-skill"],
    { ides: ["Jupyter"] }
  );

  const result = await handle(recommendInput.parse({}));

  assert.equal(result.mode, "profile-search");
  assert.equal(result.recommendations[0]?.id, "jupyter-notebook");
});

// ── starter-pack picker (elicitation) ───────────────────────────────────────

test("recommend_skills: picker accept installs exactly the checked starter skills", async (t) => {
  await withIsolatedOmakaseState(t, [
    offlineStarter("grill-me"),
    offlineStarter("quick-review"),
    offlineStarter("write-a-skill"),
  ]);
  const skillsDir = process.env["CLAUDE_OMAKASE_SKILLS_DIR"]!;

  const res = await handle(
    recommendInput.parse({}),
    fakeServer({
      elicitation: true,
      elicitResult: {
        action: "accept",
        content: { "grill-me": true, "quick-review": false, "write-a-skill": true },
      },
    })
  );

  assert.equal(res.mode, "installed");
  assert.equal(res.starter_pack, "starter-pack");
  const ids = res.installed.map((i) => i.id).sort();
  assert.deepEqual(ids, ["grill-me", "write-a-skill"]);
  assert.deepEqual(res.failed, []);
  assert.ok(existsSync(join(skillsDir, "grill-me", "SKILL.md")), "checked skill landed");
  assert.ok(existsSync(join(skillsDir, "write-a-skill", "SKILL.md")));
  assert.equal(existsSync(join(skillsDir, "quick-review")), false, "unchecked skill not installed");
});

test("recommend_skills: picker reports total install failure accurately (never claims installed)", async (t) => {
  await withIsolatedOmakaseState(t, [
    starterEntry({ id: "fail-a", name: "Fail A", description: "Fails.", tags: ["starter-pack"] }),
    starterEntry({ id: "fail-b", name: "Fail B", description: "Fails.", tags: ["starter-pack"] }),
  ]);
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("server error", { status: 503 });
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const res = await handle(
    recommendInput.parse({}),
    fakeServer({
      elicitation: true,
      elicitResult: { action: "accept", content: { "fail-a": true, "fail-b": true } },
    })
  );

  assert.equal(res.mode, "install-failed");
  assert.deepEqual(res.installed, []);
  assert.equal(res.failed.length, 2);
  assert.match(res.next_step, /FAILED to install/i);
  assert.doesNotMatch(res.next_step, /^Installed \d+ skill/i);
});

test("recommend_skills: picker separates partial failures and preserves install warnings/setup_hints", async (t) => {
  const okWithReq: Entry = {
    ...offlineStarter("needs-bin"),
    requirements: ["bin:definitely-nonexistent-starter-tool-xyz"],
  };
  const broken = starterEntry({ id: "fail-one", name: "Fail One", description: "Fails.", tags: ["starter-pack"] });
  await withIsolatedOmakaseState(t, [okWithReq, broken]);

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("not found", { status: 404 });
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const res = await handle(
    recommendInput.parse({}),
    fakeServer({
      elicitation: true,
      elicitResult: { action: "accept", content: { "needs-bin": true, "fail-one": true } },
    })
  );

  assert.equal(res.mode, "installed");
  assert.equal(res.installed.length, 1);
  assert.equal(res.installed[0]?.id, "needs-bin");
  assert.match(res.installed[0]?.warning ?? "", /Missing prerequisites/);
  assert.equal(res.failed.length, 1);
  assert.equal(res.failed[0]?.id, "fail-one");
  assert.match(res.next_step, /Installed 1 skill\(s\).*1 FAILED/i);
  assert.match(res.next_step, /warnings \/ prerequisite setup/i);
});

test("recommend_skills: gap picker installs the checked missing staples", async (t) => {
  await withIsolatedOmakaseState(
    t,
    [offlineStarter("grill-me"), offlineStarter("quick-review"), offlineStarter("write-a-skill")],
    ["grill-me"]
  );
  const skillsDir = process.env["CLAUDE_OMAKASE_SKILLS_DIR"]!;

  const res = await handle(
    recommendInput.parse({}),
    fakeServer({
      elicitation: true,
      elicitResult: { action: "accept", content: { "quick-review": true, "write-a-skill": false } },
    })
  );

  assert.equal(res.mode, "installed");
  assert.equal(res.starter_pack, "starter-pack-gap");
  assert.deepEqual(res.installed.map((i) => i.id), ["quick-review"]);
  assert.ok(existsSync(join(skillsDir, "quick-review", "SKILL.md")));
});

test("recommend_skills: declined picker installs nothing", async (t) => {
  await withIsolatedOmakaseState(t, [offlineStarter("grill-me"), offlineStarter("quick-review")]);
  const skillsDir = process.env["CLAUDE_OMAKASE_SKILLS_DIR"]!;

  const res = await handle(
    recommendInput.parse({}),
    fakeServer({ elicitation: true, elicitResult: { action: "cancel" } })
  );

  assert.equal(res.mode, "declined");
  assert.equal(res.starter_pack, "starter-pack");
  assert.equal(res.installed.length, 0);
  assert.equal(existsSync(join(skillsDir, "grill-me")), false);
});

test("recommend_skills: picker error surfaces loudly, installs nothing", async (t) => {
  await withIsolatedOmakaseState(t, [offlineStarter("grill-me"), offlineStarter("quick-review")]);
  const skillsDir = process.env["CLAUDE_OMAKASE_SKILLS_DIR"]!;

  const res = await handle(
    recommendInput.parse({}),
    fakeServer({ elicitation: true, elicitThrows: "Request timed out" })
  );

  assert.equal(res.mode, "picker-error");
  assert.equal(res.starter_pack, "starter-pack");
  assert.match(res.error, /timed out/i);
  assert.match(res.next_step, /TELL THE USER/);
  assert.ok(res.rendered && res.rendered.includes("Grill"), "data kept for a text fallback");
  assert.equal(existsSync(join(skillsDir, "grill-me")), false, "nothing installed on picker error");
});

test("recommend_skills: client without elicitation gets a LOUD unsupported notice", async (t) => {
  let elicited = false;
  await withIsolatedOmakaseState(t, [offlineStarter("grill-me"), offlineStarter("quick-review")]);

  const res = await handle(
    recommendInput.parse({}),
    fakeServer({ elicitation: false, onElicit: () => (elicited = true) })
  );

  assert.equal(elicited, false, "must not call elicitInput when unsupported");
  assert.equal(res.mode, "starter-pack");
  assert.equal(res.picker, "unsupported");
  assert.equal(res.present_as, "checklist");
  assert.match(res.next_step, /does not support the interactive picker/i);
  assert.ok(res.rendered && res.rendered.includes("Grill"));
});

async function withIsolatedOmakaseState(
  t: Parameters<typeof test>[1],
  entries: Entry[],
  installedSkillDirs: string[] = [],
  profile?: Record<string, unknown>
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "omakase-recommend-"));
  const originalCache = process.env["XDG_CACHE_HOME"];
  const originalConfig = process.env["XDG_CONFIG_HOME"];
  const originalData = process.env["XDG_DATA_HOME"];
  const originalSkills = process.env["CLAUDE_OMAKASE_SKILLS_DIR"];
  const originalRemote = process.env["CLAUDE_OMAKASE_CATALOG_URL"];

  process.env["XDG_CACHE_HOME"] = join(root, "cache");
  process.env["XDG_CONFIG_HOME"] = join(root, "config");
  process.env["XDG_DATA_HOME"] = join(root, "data");
  process.env["CLAUDE_OMAKASE_SKILLS_DIR"] = join(root, "skills");
  delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];

  for (const id of installedSkillDirs) {
    await mkdir(join(root, "skills", id), { recursive: true });
  }

  if (profile) {
    const profileDir = join(root, "config", "claude-omakase");
    await mkdir(profileDir, { recursive: true });
    await writeFile(join(profileDir, "profile.json"), JSON.stringify(profile), "utf8");
  }

  const catalogDir = join(root, "cache", "claude-omakase");
  await mkdir(catalogDir, { recursive: true });
  await writeFile(
    join(catalogDir, "catalog.json"),
    JSON.stringify(
      {
        version: 1,
        generated_at: "2026-05-31T00:00:00.000Z",
        entries,
      },
      null,
      2
    ),
    "utf8"
  );

  t.after(async () => {
    restoreEnv("XDG_CACHE_HOME", originalCache);
    restoreEnv("XDG_CONFIG_HOME", originalConfig);
    restoreEnv("XDG_DATA_HOME", originalData);
    restoreEnv("CLAUDE_OMAKASE_SKILLS_DIR", originalSkills);
    restoreEnv("CLAUDE_OMAKASE_CATALOG_URL", originalRemote);
    await rm(root, { recursive: true, force: true });
  });
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

function starterEntry(params: {
  id: string;
  name: string;
  description: string;
  tags: string[];
}): Entry {
  return {
    id: params.id,
    name: params.name,
    type: "claude_code_skill",
    description: params.description,
    tags: params.tags,
    verified: true,
    author: { name: "Test" },
    install: {
      skill_files: [
        {
          source: `https://example.com/${params.id}/SKILL.md`,
          target: "SKILL.md",
        },
      ],
    },
    source: { adapter: "test" },
  };
}
