import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { summarizeToolCall, traceFindSkill, traceToolCall } from "./trace.js";

function withTraceDir(t: { after: (fn: () => void) => void }, on = true): string {
  const dir = mkdtempSync(join(tmpdir(), "omakase-mcp-trace-"));
  const saved = {
    cfg: process.env["CLAUDE_CONFIG_DIR"],
    trace: process.env["OMAKASE_TRACE"],
    sid: process.env["CLAUDE_CODE_SESSION_ID"],
  };
  process.env["CLAUDE_CONFIG_DIR"] = dir;
  process.env["CLAUDE_CODE_SESSION_ID"] = "sess-1";
  if (on) process.env["OMAKASE_TRACE"] = "1";
  else delete process.env["OMAKASE_TRACE"];
  t.after(() => {
    for (const [k, v] of [
      ["CLAUDE_CONFIG_DIR", saved.cfg],
      ["OMAKASE_TRACE", saved.trace],
      ["CLAUDE_CODE_SESSION_ID", saved.sid],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

const read = (dir: string) =>
  readFileSync(join(dir, "omakase-state", "trace.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);

const hit = (id: string, score: number) => ({ entry: { id }, score });

test("trace off: MCP calls write nothing", (t) => {
  const dir = withTraceDir(t, false);
  traceFindSkill("pdf 변환", [hit("pdf", 10)], 3);
  traceToolCall("install_skill", { id: "pdf" }, { result: { ok: true } }, 5);
  assert.equal(existsSync(join(dir, "omakase-state", "trace.jsonl")), false);
});

test("find_skill: keeps the query and the top 5 ids with scores", (t) => {
  const dir = withTraceDir(t);
  const results = ["a", "b", "c", "d", "e", "f"].map((id, i) => hit(id, 20 - i + 0.123));
  traceFindSkill("논문 그림 scientific figure", results, 7);
  // The server-level record skips successful find_skill (no duplicate line).
  traceToolCall("find_skill", { task_description: "x" }, { result: {} }, 7);
  const [rec, ...rest] = read(dir);
  assert.equal(rest.length, 0);
  assert.equal(rec!["event"], "mcp:find_skill");
  assert.equal(rec!["query"], "논문 그림 scientific figure");
  assert.equal(rec!["n"], 6);
  assert.deepEqual(rec!["top"], [
    { id: "a", score: 20.12 },
    { id: "b", score: 19.12 },
    { id: "c", score: 18.12 },
    { id: "d", score: 17.12 },
    { id: "e", score: 16.12 },
  ]);
  assert.equal(rec!["session"], "sess-1");
  assert.match(String(rec!["cwd"]), /^[0-9a-f]{10}$/);
});

test("install / offer / recommend: summaries carry ids and modes, not free text", (t) => {
  const dir = withTraceDir(t);
  traceToolCall("install_skill", { id: "pdf" }, { result: { ok: true, files: 3, missing_requirements: ["x"] } }, 40);
  traceToolCall("offer_skill", { id: "pdf" }, { result: { mode: "declined", id: "pdf" } }, 2);
  traceToolCall(
    "recommend_skills",
    { context: "the user spent an hour fixing their thesis figures" },
    { result: { mode: "profile-search", recommendations: [{ id: "fig" }, { id: "plot" }] } },
    9
  );
  traceToolCall("install_skill", { id: "nope" }, { error: new Error("unknown catalog entry: nope") }, 1);
  const recs = read(dir);
  assert.deepEqual(
    recs.map((r) => r["event"]),
    ["mcp:install_skill", "mcp:offer_skill", "mcp:recommend_skills", "mcp:install_skill"]
  );
  assert.equal(recs[0]!["ok"], true);
  assert.equal(recs[0]!["missing"], 1);
  assert.equal(recs[1]!["mode"], "declined");
  assert.deepEqual(recs[2]!["ids"], ["fig", "plot"]);
  assert.equal(recs[2]!["contextLen"], "the user spent an hour fixing their thesis figures".length);
  assert.doesNotMatch(JSON.stringify(recs[2]), /thesis/, "recommend context text is not stored");
  assert.equal(recs[3]!["ok"], false);
  assert.match(String(recs[3]!["error"]), /unknown catalog entry/);
});

test("summarizeToolCall: unknown tools get no detail", () => {
  assert.deepEqual(summarizeToolCall("doctor_skills", {}, { anything: 1 }), {});
});
