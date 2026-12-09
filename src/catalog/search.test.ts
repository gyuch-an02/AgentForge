import { test } from "node:test";
import assert from "node:assert/strict";
import { search } from "./search.js";
import type { Entry } from "../types.js";

const entry = (over: Partial<Entry>): Entry => ({
  id: "x",
  name: "X",
  type: "claude_code_skill",
  description: "",
  tags: [],
  verified: false,
  author: { name: "n/a" },
  install: { command: "npx" },
  source: { adapter: "test" },
  ...over,
});

test("exact id wins", () => {
  const results = search(
    [
      entry({ id: "github", name: "GitHub", tags: ["github"] }),
      entry({ id: "fs", name: "Filesystem", tags: ["files"] }),
    ],
    "github"
  );
  assert.equal(results[0]?.entry.id, "github");
});

test("exact hyphenated id wins before token scoring", () => {
  const results = search(
    [
      entry({ id: "quick-review", name: "Misc", description: "", tags: [] }),
      entry({ id: "review-helper", name: "Review Helper", description: "quick review", tags: [] }),
    ],
    "quick-review"
  );

  assert.equal(results[0]?.entry.id, "quick-review");
  assert.ok(results[0]?.reasons.includes("id match (quick-review)"));
});

test("verified breaks ties", () => {
  const results = search(
    [
      entry({ id: "a", name: "A", description: "fetches urls", tags: [] }),
      entry({
        id: "b",
        name: "B",
        description: "fetches urls",
        tags: [],
        verified: true,
      }),
    ],
    "fetches urls"
  );
  assert.equal(results[0]?.entry.id, "b");
});

test("official source_trust breaks ties above community, below verified", () => {
  const community = entry({ id: "a", name: "A", description: "fetches urls", tags: [] });
  const official = entry({
    id: "b",
    name: "B",
    description: "fetches urls",
    tags: [],
    source_trust: "official",
  });
  const verified = entry({
    id: "c",
    name: "C",
    description: "fetches urls",
    tags: [],
    verified: true,
  });
  const order = search([community, official, verified], "fetches urls").map((r) => r.entry.id);
  assert.deepEqual(order, ["c", "b", "a"], "verified > official > community");
});

test("empty query yields nothing", () => {
  assert.deepEqual(search([entry({ id: "x" })], ""), []);
});

test("verified is a tiebreaker, not a trump: one shared word loses to a real match", () => {
  const entries = [
    entry({ id: "write-a-skill", name: "Write a Skill", description: "Create new agent skills.", verified: true }),
    entry({ id: "changelog", name: "changelog", description: "Write a changelog from git history." }),
  ];
  // Enough unrelated entries that "write" is common and "changelog" is rare, as in the real catalog.
  for (let i = 0; i < 40; i++) entries.push(entry({ id: `w${i}`, name: `Write thing ${i}`, description: "write stuff" }));
  assert.equal(search(entries, "write a changelog")[0]?.entry.id, "changelog");
});

test("Korean request with particles and endings matches without any rule table", () => {
  const entries = [
    entry({ id: "pdf-to-xlsx", name: "pdf-to-xlsx", description: "Extract tables from PDF files", search_terms: ["엑셀", "변환"] }),
    entry({ id: "filler", name: "filler", description: "unrelated" }),
  ];
  assert.equal(search(entries, "PDF를 엑셀로 변환해줘")[0]?.entry.id, "pdf-to-xlsx");
  assert.equal(search(entries, "엑셀이랑 같이 처리해주실 수 있을까요")[0]?.entry.id, "pdf-to-xlsx");
});

test("exclude removes an entry before the limit is applied", () => {
  const entries = [
    entry({ id: "a", name: "review", description: "code review", verified: true }),
    entry({ id: "b", name: "review two", description: "code review helper" }),
  ];
  const ids = search(entries, "code review", 1, { exclude: (e) => e.id === "a" }).map((r) => r.entry.id);
  assert.deepEqual(ids, ["b"]);
});

test("exact id is found even when the relevance pool would miss it", () => {
  const entries = [entry({ id: "zzz-1", name: "Q", description: "" })];
  for (let i = 0; i < 100; i++) entries.push(entry({ id: `n${i}`, name: `zzz-1 helper ${i}`, description: "zzz-1 zzz-1" }));
  assert.equal(search(entries, "zzz-1", 3)[0]?.entry.id, "zzz-1");
});

test("search does not rebuild its index per call", () => {
  const entries = [entry({ id: "a", name: "alpha", description: "alpha beta gamma" })];
  search(entries, "alpha");
  // Mutating the entry after the first call is invisible: the index is the cached one.
  entries[0]!.description = "completely different delta";
  assert.equal(search(entries, "delta").length, 0);
});

test("a verified prior never beats a real relevance gap", () => {
  const entries = [
    entry({ id: "v", name: "Verified", description: "mentions pdf once", verified: true }),
    entry({ id: "r", name: "pdf", description: "pdf pdf tooling for pdf files", tags: ["pdf"] }),
  ];
  for (let i = 0; i < 30; i++) entries.push(entry({ id: `f${i}`, name: `filler ${i}`, description: "x" }));
  assert.equal(search(entries, "pdf")[0]?.entry.id, "r");
});
