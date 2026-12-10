import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("./omakase-suggest.mjs", import.meta.url));

const ENTRY = {
  id: "python-cli",
  name: "Python CLI",
  type: "claude_code_skill",
  description: "Build CLI tools in Python.",
  tags: ["python", "cli"],
  verified: true,
  author: { name: "test" },
  install: {},
  source: { adapter: "test" },
};

function freshHome() {
  return mkdtempSync(join(tmpdir(), "omk-sug-"));
}

// A temp XDG cache holding a catalog with the given entries. The hook reads this
// before the bundled package copy, so it fully controls what the test sees.
function makeCache(entries) {
  const cache = mkdtempSync(join(tmpdir(), "omk-cache-"));
  mkdirSync(join(cache, "claude-omakase"), { recursive: true });
  writeFileSync(
    join(cache, "claude-omakase", "catalog.json"),
    JSON.stringify({ version: 1, generated_at: "x", entries })
  );
  return cache;
}

function run(prompt, { home, cache, sessionId = "s1", env = {} } = {}) {
  const res = spawnSync("node", [HOOK], {
    input: JSON.stringify({ prompt, session_id: sessionId }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: "", HOME: home, XDG_CACHE_HOME: cache, ...env },
  });
  return res;
}

function ctxOf(stdout) {
  return JSON.parse(stdout.trim()).hookSpecificOutput.additionalContext;
}

// A popular, credible, unverified skill — what a skills.sh entry looks like.
const POPULAR = {
  ...ENTRY,
  id: "acme-skills-pdf-forms",
  name: "pdf-forms",
  description: "Fill and extract PDF forms.",
  tags: ["skills-sh"],
  verified: false,
  installs: 50_000,
  stars: 4_000,
};
const PROMPT = "help me build a python cli tool";
const fires = (res) => res.stdout.trim() !== "";

test("a prompt naming a verified catalog skill nudges with id and WHY", () => {
  const ctx = ctxOf(run(PROMPT, { home: freshHome(), cache: makeCache([ENTRY]) }).stdout);
  assert.match(ctx, /omakase suggest/);
  assert.match(ctx, /python-cli/);
  assert.match(ctx, /Python CLI/);
  assert.match(ctx, /human-verified/);
});

test("too-short prompts, unrelated prompts, slash commands, and ! shell pass-throughs stay silent", () => {
  const cache = makeCache([ENTRY]);
  for (const p of [
    "py cli",
    "what is the weather forecast tomorrow",
    "/python cli helper please",
    "!npx skills add python cli helper",
  ]) {
    assert.equal(fires(run(p, { home: freshHome(), cache })), false, p);
  }
});

test("one stray matching word is never enough (the '이게' regression)", () => {
  const trace = {
    ...ENTRY,
    id: "trace",
    name: "trace",
    description: "Trace design decisions through session history.",
    tags: [],
    search_terms: ["이게 어디서 왔는지", "어떻게 결정했는지"],
  };
  const cache = makeCache([trace]);
  assert.equal(fires(run("이게 뭐야 설명해줘 좀 자세히", { home: freshHome(), cache })), false);
  assert.equal(fires(run("이게 어떻게 동작하는지 알려줘", { home: freshHome(), cache })), false);
});

test("a whole synonym phrase in the prompt qualifies (Korean prompt, English skill)", () => {
  const email = {
    ...ENTRY,
    id: "email-draft",
    name: "email-draft",
    description: "Draft professional emails.",
    tags: [],
    search_terms: ["이메일 초안"],
  };
  const res = run("교수님께 보낼 이메일 초안 좀 써줘", { home: freshHome(), cache: makeCache([email]) });
  assert.match(ctxOf(res.stdout), /email-draft/);
});

test("quality floor: unverified needs installs AND a credible repo", () => {
  const prompt = "fill out these pdf forms for me";
  const ok = run(prompt, { home: freshHome(), cache: makeCache([POPULAR]) });
  assert.match(ctxOf(ok.stdout), /50,000 installs/);

  const nobody = { ...POPULAR, installs: 3 };
  const botted = { ...POPULAR, installs: 1_000_000, stars: 39 };
  const unknown = { ...POPULAR, installs: undefined, stars: 300_000 }; // repo stars only
  for (const e of [nobody, botted, unknown]) {
    assert.equal(fires(run(prompt, { home: freshHome(), cache: makeCache([e]) })), false);
  }
  // An upstream "official" badge is their claim, not our audit — no shortcut.
  const official = { ...botted, source_trust: "official" };
  assert.equal(fires(run(prompt, { home: freshHome(), cache: makeCache([official]) })), false);
});

test("quality floor: relaxes to 100 installs / 50 stars on multi-word distinctive phrase match", () => {
  const nicheSkill = {
    ...ENTRY,
    id: "db-migrate",
    name: "db-migrate",
    description: "Database migration assistant.",
    verified: false,
    installs: 150,
    stars: 60,
    search_terms: ["database schema migration"],
  };
  const hit = run("help me with database schema migration please", {
    home: freshHome(),
    cache: makeCache([nicheSkill]),
  });
  assert.match(ctxOf(hit.stdout), /db-migrate/);

  // Without a distinctive phrase or repetition context, named match alone stays blocked below 1000 installs
  const noPhrase = run("help me with db migrate assistant please", {
    home: freshHome(),
    cache: makeCache([nicheSkill]),
  });
  assert.equal(fires(noPhrase), false);

  // When PostToolUse recently detected repetition, relaxed named match IS allowed
  const repHome = freshHome();
  mkdirSync(join(repHome, ".claude", "omakase-state"), { recursive: true });
  writeFileSync(
    join(repHome, ".claude", "omakase-state", "repetition.json"),
    JSON.stringify({ events: {}, seq: [], nudged: [], lastRepetitionAt: Date.now() })
  );
  const withRep = run("help me with db migrate assistant please", {
    home: repHome,
    cache: makeCache([nicheSkill]),
  });
  assert.match(ctxOf(withRep.stdout), /db-migrate/);

  // Still blocked if below absolute floor (e.g. 30 installs / 10 stars)
  const tooLow = { ...nicheSkill, installs: 30, stars: 10 };
  const miss = run("help me with database schema migration please", {
    home: freshHome(),
    cache: makeCache([tooLow]),
  });
  assert.equal(fires(miss), false);
});

test("usage tracking uses word boundaries and PostToolUse captures Skill/Read invocations", async () => {
  const home = freshHome();
  mkdirSync(join(home, ".claude", "skills", "art"), { recursive: true });
  mkdirSync(join(home, ".claude", "skills", "pdf-helper"), { recursive: true });

  // Substring "start" must NOT mark "art" as used
  run("please start the development server right now", { home, cache: makeCache([]) });
  const usagePath = join(home, ".claude", "omakase-state", "usage.json");
  let usage = {};
  try {
    usage = JSON.parse(readFileSync(usagePath, "utf8"));
  } catch {
    usage = {};
  }
  assert.equal(usage["art"], undefined, '"start" must not match installed skill "art"');

  // Exact word boundary "art" DOES mark "art" as used
  run("help me generate pixel art assets for the app", { home, cache: makeCache([]) });
  usage = JSON.parse(readFileSync(usagePath, "utf8"));
  assert.ok(typeof usage["art"] === "number");

  // PostToolUse Skill call tracks auto-triggered skills even when prompt never named them
  const repHook = fileURLToPath(new URL("./omakase-repetition.mjs", import.meta.url));
  spawnSync("node", [repHook], {
    input: JSON.stringify({ tool_name: "Skill", tool_input: { skill: "omakase:pdf-helper" } }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: "", HOME: home },
  });
  usage = JSON.parse(readFileSync(usagePath, "utf8"));
  assert.ok(typeof usage["pdf-helper"] === "number", "PostToolUse Skill event records usage");
});

test("at most one nudge per session, even for a different skill", () => {
  const home = freshHome();
  const cache = makeCache([ENTRY, POPULAR]);
  assert.equal(fires(run(PROMPT, { home, cache })), true);
  assert.equal(fires(run("fill out these pdf forms for me", { home, cache })), false);
});

test("a skill already shown is not shown again in a later session", () => {
  const home = freshHome();
  const cache = makeCache([ENTRY]);
  assert.equal(fires(run(PROMPT, { home, cache, sessionId: "a" })), true);
  assert.equal(fires(run(PROMPT, { home, cache, sessionId: "b" })), false);
  assert.equal(
    fires(run(PROMPT, { home, cache, sessionId: "c", env: { OMAKASE_SUGGEST_REPEAT_DAYS: "0" } })),
    true,
    "control: repeat window disabled"
  );
});

function fourSkills() {
  return ["alpha", "bravo", "delta", "gamma"].map((w) => ({
    ...ENTRY,
    id: `${w}-helper`,
    name: `${w} helper`,
    description: `Does ${w} things.`,
    tags: [],
  }));
}

test("no daily cap by default: every new session gets its one nudge", () => {
  const home = freshHome();
  const cache = makeCache(fourSkills());
  const env = { OMAKASE_NUDGES_PER_DAY: "" }; // blank = unset, not "0"
  const ask = (w, sessionId) => fires(run(`please use the ${w} helper now`, { home, cache, sessionId, env }));
  for (const [i, w] of ["alpha", "bravo", "delta", "gamma"].entries()) {
    assert.equal(ask(w, `s${i}`), true, `session ${i + 1} still gets a nudge`);
  }
  assert.equal(ask("alpha", "s0"), false, "the per-session cap of 1 still holds");
});

test("OMAKASE_NUDGES_PER_DAY re-enables a rolling daily cap", () => {
  const home = freshHome();
  const cache = makeCache(fourSkills());
  const env = { OMAKASE_NUDGES_PER_DAY: "2" };
  const ask = (w, sessionId) => fires(run(`please use the ${w} helper now`, { home, cache, sessionId, env }));
  assert.equal(ask("alpha", "s1"), true);
  assert.equal(ask("bravo", "s2"), true);
  assert.equal(ask("delta", "s3"), false, "third session is over the daily budget");
});

test("an installed skill is never suggested — by id, by symlink, or by plain name", () => {
  const cache = makeCache([ENTRY]);

  const byId = freshHome();
  mkdirSync(join(byId, ".claude", "skills", "python-cli"), { recursive: true });
  assert.equal(fires(run(PROMPT, { home: byId, cache })), false);

  // Other installers (npx skills add) leave symlinks, which Dirent.isDirectory() misses.
  const bySymlink = freshHome();
  const target = mkdtempSync(join(tmpdir(), "omk-skill-"));
  mkdirSync(join(bySymlink, ".claude", "skills"), { recursive: true });
  symlinkSync(target, join(bySymlink, ".claude", "skills", "python-cli"));
  assert.equal(fires(run(PROMPT, { home: bySymlink, cache })), false);

  // …and under the skill's name rather than our catalog id.
  const byName = freshHome();
  mkdirSync(join(byName, ".claude", "skills", "pdf-forms"), { recursive: true });
  assert.equal(
    fires(run("fill out these pdf forms for me", { home: byName, cache: makeCache([POPULAR]) })),
    false
  );
});

test("a skill that ships inside an installed plugin counts as installed", () => {
  const home = freshHome();
  const installPath = join(home, ".claude", "plugins", "cache", "m", "p", "1.0.0");
  mkdirSync(join(installPath, "skills", "pdf-forms"), { recursive: true });
  writeFileSync(
    join(home, ".claude", "plugins", "installed_plugins.json"),
    JSON.stringify({ version: 2, plugins: { "p@m": [{ installPath }] } })
  );
  assert.equal(
    fires(run("fill out these pdf forms for me", { home, cache: makeCache([POPULAR]) })),
    false
  );
});

test("a permanently declined skill ('never') is not suggested", () => {
  const cache = makeCache([ENTRY]);
  // offer_skill writes declines to $XDG_DATA_HOME/claude-omakase/declined.json.
  const data = mkdtempSync(join(tmpdir(), "omk-data-"));
  mkdirSync(join(data, "claude-omakase"), { recursive: true });
  writeFileSync(
    join(data, "claude-omakase", "declined.json"),
    JSON.stringify({ declined: ["python-cli"] })
  );
  assert.equal(fires(run(PROMPT, { home: freshHome(), cache, env: { XDG_DATA_HOME: data } })), false);
  const emptyData = mkdtempSync(join(tmpdir(), "omk-data-"));
  assert.equal(
    fires(run(PROMPT, { home: freshHome(), cache, env: { XDG_DATA_HOME: emptyData } })),
    true,
    "control: suggests when not declined"
  );
});

test("control characters in catalog text are stripped from the nudge", () => {
  const cache = makeCache([{ ...ENTRY, name: "Python\nCLI" }]);
  const ctx = ctxOf(run(PROMPT, { home: freshHome(), cache }).stdout.trim());
  assert.doesNotMatch(ctx, /\n|\t/, "raw newlines/tabs must not reach the nudge");
  assert.match(ctx, /Python CLI/, "collapsed to single spaces");
});

test("state files are valid JSON and survive the pre-0.8 suggest.json shape", () => {
  const home = freshHome();
  const dir = join(home, ".claude", "omakase-state");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "suggest.json"), JSON.stringify({ sessions: { old: { suggested: ["x"] } } }));
  assert.equal(fires(run(PROMPT, { home, cache: makeCache([ENTRY]) })), true);
  assert.ok(JSON.parse(readFileSync(join(dir, "suggest.json"), "utf8")).seen["python-cli"]);
  assert.equal(JSON.parse(readFileSync(join(dir, "nudges.json"), "utf8")).log.length, 1);
});

test("malformed stdin exits cleanly without output", () => {
  const res = spawnSync("node", [HOOK], {
    input: "not json",
    encoding: "utf8",
    env: { ...process.env, CLAUDE_CONFIG_DIR: "", HOME: freshHome() },
  });
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), "");
});

test("compact hook index caches proactive entries and invalidates when catalog.json changes", () => {
  const home = freshHome();
  const cache = makeCache([ENTRY]);
  // First run builds catalog-hook-index.json and suggests ENTRY.
  assert.equal(fires(run(PROMPT, { home, cache, sessionId: "s-idx-1" })), true);
  const idxPath = join(home, ".claude", "omakase-state", "catalog-hook-index.json");
  const idx1 = JSON.parse(readFileSync(idxPath, "utf8"));
  assert.equal(idx1.proactive.length, 1);
  assert.equal(idx1.proactive[0].id, "python-cli");

  // Update catalog.json with a second verified entry; size changes so index must rebuild.
  writeFileSync(
    join(cache, "claude-omakase", "catalog.json"),
    JSON.stringify({ entries: [ENTRY, POPULAR] })
  );
  assert.equal(
    fires(run("fill out these pdf forms for me", { home, cache, sessionId: "s-idx-2" })),
    true
  );
  const idx2 = JSON.parse(readFileSync(idxPath, "utf8"));
  assert.equal(idx2.proactive.length, 2);
});

test("fast rank() matches full buildIndex() + scoreEntryAt() bit-for-bit", async () => {
  const { rank, buildIndex, scoreEntryAt, tokenize } = await import("./retrieval.mjs");
  const corpus = [
    ENTRY,
    POPULAR,
    {
      id: "pptx-deck",
      name: "pptx",
      description: "Build PowerPoint slide decks",
      tags: ["slides"],
      search_terms: ["파워포인트", "프레젠테이션"],
      verified: false,
      installs: 2000,
      stars: 500,
    },
  ];
  for (const query of ["python cli subcommand", "pdf forms", "파워포인트 슬라이드", "unmatched xyz"]) {
    const fast = rank(corpus, query);
    const tokens = tokenize(query);
    const idx = buildIndex(corpus);
    const full = [];
    for (let i = 0; i < corpus.length; i++) {
      const { score, reasons } = scoreEntryAt(i, tokens, idx);
      if (score > 0) full.push({ entry: corpus[i], score, reasons });
    }
    full.sort((a, b) => b.score - a.score || String(a.entry.id).localeCompare(String(b.entry.id)));
    assert.deepEqual(
      fast.map((r) => ({ id: r.entry.id, score: r.score, reasons: r.reasons })),
      full.map((r) => ({ id: r.entry.id, score: r.score, reasons: r.reasons }))
    );
  }
});
