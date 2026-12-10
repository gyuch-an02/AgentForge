import assert from "node:assert/strict";
import { test } from "node:test";

import { branchStats, chains, duplicates, parseTrace, pathStats, report } from "./trace-report.mjs";

const T0 = Date.parse("2026-12-10T03:00:00.000Z");
const at = (min) => new Date(T0 + min * 60_000).toISOString();
const lines = (...rs) => rs.map((r) => JSON.stringify(r)).join("\n");

test("parseTrace skips torn lines and sorts by time", () => {
  const rs = parseTrace(
    `${JSON.stringify({ ts: at(2), event: "hook:SessionStart" })}\n{"ts":\n${JSON.stringify({ ts: at(1), event: "mcp:find_skill" })}\n`
  );
  assert.deepEqual(
    rs.map((r) => r.event),
    ["mcp:find_skill", "hook:SessionStart"]
  );
});

test("pathStats groups hooks by event and registration path, with latency", () => {
  const rs = parseTrace(
    lines(
      { ts: at(0), event: "hook:UserPromptSubmit", via: "plugin", session: "a", ms: 40 },
      { ts: at(1), event: "hook:UserPromptSubmit", via: "plugin", session: "b", ms: 60 },
      { ts: at(2), event: "hook:UserPromptSubmit", via: "manual", session: "a", ms: 50 },
      { ts: at(3), event: "mcp:find_skill", ms: 5 }
    )
  );
  const p = Object.fromEntries(pathStats(rs).map((x) => [x.path, x]));
  assert.equal(p["hook:UserPromptSubmit [plugin]"].calls, 2);
  assert.equal(p["hook:UserPromptSubmit [plugin]"].sessions, 2);
  assert.equal(p["hook:UserPromptSubmit [plugin]"].msMax, 60);
  assert.equal(p["hook:UserPromptSubmit [manual]"].calls, 1);
  assert.equal(p["mcp:find_skill"].msP50, 5);
});

test("branchStats counts branches per hook and marks nudges", () => {
  const rs = parseTrace(
    lines(
      { ts: at(0), event: "hook:UserPromptSubmit", branch: "below-gate" },
      { ts: at(1), event: "hook:UserPromptSubmit", branch: "below-gate" },
      { ts: at(2), event: "hook:UserPromptSubmit", branch: "suggest", nudge: "suggest" },
      { ts: at(3), event: "hook:PostToolUse", branch: "other-tool" }
    )
  );
  assert.deepEqual(branchStats(rs), {
    "hook:UserPromptSubmit": { "below-gate": 2, "suggest (nudge: suggest)": 1 },
    "hook:PostToolUse": { "other-tool": 1 },
  });
});

test("duplicates flags one trigger run by two processes (plugin + manual)", () => {
  const base = { event: "hook:PostToolUse", session: "s", toolUseId: "toolu_1" };
  const rs = parseTrace(
    lines(
      { ...base, ts: at(0), pid: 1, via: "plugin" },
      { ...base, ts: new Date(T0 + 300).toISOString(), pid: 2, via: "manual" },
      { ...base, toolUseId: "toolu_2", ts: at(1), pid: 3, via: "plugin" }
    )
  );
  assert.deepEqual(duplicates(rs), [{ event: "hook:PostToolUse", via: "plugin+manual" }]);
});

test("chains: nudge -> find_skill -> install, matched by session, else by project", () => {
  const rs = parseTrace(
    lines(
      // session a: suggested, searched, installed the suggested skill
      { ts: at(0), event: "hook:UserPromptSubmit", session: "a", cwd: "p1", nudge: "suggest", skill: "x" },
      { ts: at(2), event: "mcp:find_skill", session: "a", query: "x" },
      { ts: at(3), event: "mcp:install_skill", session: "a", id: "x", ok: true },
      // session b: suggested, ignored (the MCP call below belongs to another session)
      { ts: at(10), event: "hook:UserPromptSubmit", session: "b", cwd: "p2", nudge: "suggest", skill: "y" },
      { ts: at(11), event: "mcp:find_skill", session: "c", query: "z" },
      // repetition nudge, MCP record without a session id -> paired by cwd hash
      { ts: at(40), event: "hook:PostToolUse", session: "d", cwd: "p3", nudge: "repetition" },
      { ts: at(41), event: "mcp:offer_skill", cwd: "p3", id: "w", mode: "installed" },
      // too late for the search window
      { ts: at(100), event: "hook:UserPromptSubmit", session: "e", cwd: "p4", nudge: "suggest", skill: "v" },
      { ts: at(120), event: "mcp:find_skill", session: "e", query: "v" }
    )
  );
  const c = chains(rs);
  assert.deepEqual(c.byKind.suggest, { nudges: 3, searched: 1, installed: 1, installedSuggested: 1 });
  assert.deepEqual(c.byKind.repetition, { nudges: 1, searched: 0, installed: 1, installedSuggested: 0 });
  assert.equal(c.searches, 3);
  assert.equal(c.unpromptedSearches, 2);
  assert.equal(c.installs, 2);
});

test("report on an empty trace does not throw", () => {
  const r = report([]);
  assert.equal(r.records, 0);
  assert.deepEqual(r.paths, []);
  assert.deepEqual(r.chains.byKind, {});
});
