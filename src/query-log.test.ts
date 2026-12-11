import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { logQueryEvent, queryLogEnabled, setQueryLogSession } from "./query-log.js";
import { queryLogPath } from "./paths.js";
import { handle as findSkill, findSkillInput } from "./tools/find-skill.js";
import { handle as installSkill, installSkillInput } from "./tools/install-skill.js";
import { handle as recommend, recommendInput } from "./tools/recommend.js";
import type { Entry } from "./types.js";

const ENV_KEYS = [
  "CLAUDE_OMAKASE_QUERY_LOG",
  "CLAUDE_CONFIG_DIR",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "CLAUDE_OMAKASE_SKILLS_DIR",
  "CLAUDE_OMAKASE_CATALOG_URL",
];

// Offline entry: empty skill_files makes install write a local stub (no network).
function entry(id: string, description: string): Entry {
  return {
    id,
    name: id,
    type: "claude_code_skill",
    description,
    tags: ["test"],
    verified: true,
    author: { name: "Test" },
    install: { skill_files: [] },
    source: { adapter: "test" },
  };
}

const ENTRIES = [
  entry("pdf-tables", "Extract tables from PDF files into Excel spreadsheets."),
  entry("slack-notify", "Send Slack notifications from scripts."),
  entry("latex-paper", "Write academic papers in LaTeX."),
];

/** Isolated catalog + Claude config dir; returns the Claude config dir. */
async function isolate(t: Parameters<typeof test>[1], logOn: boolean): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "omakase-querylog-"));
  const saved = new Map(ENV_KEYS.map((k) => [k, process.env[k]]));
  t.after(async () => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(root, { recursive: true, force: true });
  });
  process.env["CLAUDE_CONFIG_DIR"] = join(root, "claude");
  process.env["XDG_CACHE_HOME"] = join(root, "cache");
  process.env["XDG_CONFIG_HOME"] = join(root, "config");
  process.env["XDG_DATA_HOME"] = join(root, "data");
  process.env["CLAUDE_OMAKASE_SKILLS_DIR"] = join(root, "skills");
  delete process.env["CLAUDE_OMAKASE_CATALOG_URL"];
  if (logOn) process.env["CLAUDE_OMAKASE_QUERY_LOG"] = "1";
  else delete process.env["CLAUDE_OMAKASE_QUERY_LOG"];
  await mkdir(join(root, "cache", "claude-omakase"), { recursive: true });
  await writeFile(
    join(root, "cache", "claude-omakase", "catalog.json"),
    JSON.stringify({ version: 1, generated_at: "2026-12-10T00:00:00.000Z", entries: ENTRIES }),
    "utf8"
  );
  return join(root, "claude");
}

const lines = () =>
  readFileSync(queryLogPath(), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);

test("query log: path is <CLAUDE_CONFIG_DIR>/omakase-state/queries.jsonl (the hooks' state dir)", async (t) => {
  const claudeDir = await isolate(t, false);
  assert.equal(queryLogPath(), join(claudeDir, "omakase-state", "queries.jsonl"));
});

test("query log: off by default — find_skill and install_skill write nothing", async (t) => {
  await isolate(t, false);
  for (const v of ["", "0", "false", "off"]) {
    process.env["CLAUDE_OMAKASE_QUERY_LOG"] = v;
    assert.equal(queryLogEnabled(), false, `"${v}" must not enable the log`);
  }
  delete process.env["CLAUDE_OMAKASE_QUERY_LOG"];
  const out = await findSkill(findSkillInput.parse({ task_description: "pdf tables excel" }));
  assert.ok(out.matches.length > 0);
  await installSkill(installSkillInput.parse({ id: "pdf-tables" }), { via: "install_skill" });
  assert.equal(existsSync(queryLogPath()), false);
  assert.equal(existsSync(join(process.env["CLAUDE_CONFIG_DIR"]!, "omakase-state")), false);
});

test("query log: on — one find_skill line with query, ranked top ids and scores, result count", async (t) => {
  await isolate(t, true);
  setQueryLogSession("sess-1");
  await findSkill(findSkillInput.parse({ task_description: "PDF 표 추출 pdf tables excel", limit: 5 }));
  await findSkill(findSkillInput.parse({ task_description: "zzzz nothing matches qqqq" }));
  const [hit, miss] = lines();
  assert.ok(hit && miss);
  assert.equal(hit["v"], 1);
  assert.equal(hit["type"], "find_skill");
  assert.equal(hit["session"], "sess-1");
  assert.equal(hit["query"], "PDF 표 추출 pdf tables excel");
  assert.equal(hit["limit"], 5);
  assert.ok(!Number.isNaN(Date.parse(String(hit["ts"]))));
  const top = hit["top"] as Array<{ rank: number; id: string; score: number }>;
  assert.equal(hit["result_count"], top.length);
  assert.equal(top[0]?.id, "pdf-tables");
  assert.deepEqual(top.map((r) => r.rank), top.map((_, i) => i + 1));
  assert.ok(top.every((r) => typeof r.score === "number"));
  assert.equal(miss["result_count"], 0);
  assert.deepEqual(miss["top"], []);
  if (process.platform !== "win32") assert.equal(statSync(queryLogPath()).mode & 0o777, 0o600);
});

test("query log: install_skill success and failure share the file, tagged by type and via", async (t) => {
  await isolate(t, true);
  setQueryLogSession("sess-2");
  await findSkill(findSkillInput.parse({ task_description: "slack notifications" }));
  await installSkill(installSkillInput.parse({ id: "slack-notify" }), { via: "install_skill" });
  await assert.rejects(installSkill(installSkillInput.parse({ id: "no-such-skill" }), { via: "install_skill" }));
  // The TUI / web UI pass no `via`: a person's own install is not Claude's choice, so it is not logged.
  await installSkill(installSkillInput.parse({ id: "latex-paper" }));
  const [search, ok, failed, ...rest] = lines();
  assert.equal(rest.length, 0);
  assert.equal(search?.["type"], "find_skill");
  assert.deepEqual(
    { type: ok?.["type"], id: ok?.["id"], via: ok?.["via"], ok: ok?.["ok"], session: ok?.["session"] },
    { type: "install_skill", id: "slack-notify", via: "install_skill", ok: true, session: "sess-2" }
  );
  assert.equal(failed?.["ok"], false);
  assert.match(String(failed?.["error"]), /unknown catalog entry/);
});

test("query log: recommend_skills with context logs the ask in the same shape", async (t) => {
  await isolate(t, true);
  // A skill already installed skips the starter-pack flow and goes to search.
  await mkdir(join(process.env["CLAUDE_OMAKASE_SKILLS_DIR"]!, "something"), { recursive: true });
  await recommend(recommendInput.parse({ context: "write a paper in latex" }));
  const [rec] = lines();
  assert.equal(rec?.["type"], "recommend_skills");
  assert.equal(rec?.["query"], "write a paper in latex");
  assert.equal(rec?.["query_source"], "context");
  assert.equal((rec?.["top"] as Array<{ id: string }>)[0]?.id, "latex-paper");
});

test("query log: a failing write never breaks find_skill or install_skill", async (t) => {
  const claudeDir = await isolate(t, true);
  // omakase-state is a FILE, so creating the log directory fails.
  await mkdir(claudeDir, { recursive: true });
  await writeFile(join(claudeDir, "omakase-state"), "not a directory", "utf8");
  const out = await findSkill(findSkillInput.parse({ task_description: "pdf tables" }));
  assert.ok(out.matches.length > 0);
  const r = await installSkill(installSkillInput.parse({ id: "pdf-tables" }), { via: "install_skill" });
  assert.equal(r.ok, true);
  assert.doesNotThrow(() =>
    logQueryEvent({ type: "install_skill", id: "x", via: "install_skill", ok: true })
  );
});

test("query log: rotates to .1 past the size cap, keeping one generation", async (t) => {
  await isolate(t, true);
  const ev = { type: "find_skill" as const, query: "q".repeat(200), limit: 15, results: [] };
  for (let i = 0; i < 10; i++) logQueryEvent(ev, { maxBytes: 1000 });
  const live = queryLogPath();
  assert.ok(existsSync(`${live}.1`));
  assert.ok(statSync(live).size <= 1000);
  assert.ok(statSync(`${live}.1`).size <= 1000);
  const total = [live, `${live}.1`]
    .map((p) => readFileSync(p, "utf8").split("\n").filter(Boolean).length)
    .reduce((a, b) => a + b, 0);
  assert.ok(total < 10, "older lines beyond one rotated generation are dropped");
  for (const p of [live, `${live}.1`])
    for (const l of readFileSync(p, "utf8").split("\n").filter(Boolean)) JSON.parse(l);
});
