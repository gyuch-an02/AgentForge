#!/usr/bin/env node
// Read the opt-in find_skill query log (CLAUDE_OMAKASE_QUERY_LOG=1, src/query-log.ts) and turn
// real queries into eval material for the false-positive contrast set (evals/judges/DESIGN.md §11).
//
//   node scripts/query-log.mjs                          # summary of <CLAUDE_CONFIG_DIR>/omakase-state/queries.jsonl
//   node scripts/query-log.mjs --log path.jsonl --json  # machine-readable summary
//   node scripts/query-log.mjs --export cases.json      # distinct queries, labels left empty for a person
//   node --import tsx scripts/query-log.mjs --eval cases.json [--catalog catalog.json]
//                                                       # replay the labeled cases through find_skill's search
//
// Summary: sentence vs keyword queries, Korean / English / mixed, zero-result rate, and search → install
// conversion (an install counts for the latest earlier search in the same session that listed its id).
//
// Labels (fill in the exported file): `target` is a skill family key from evals/judges/contrast-cases.mjs `T`
// when the catalog has a right answer for the query (the contrast set's "a" side), or "none" when it has not;
// for "none", `fp_family` names the family the query must NOT surface (the "b" side, scored as a false
// positive). Unlabeled cases are skipped by --eval.
//
// The log and everything this prints quote what Claude typed into find_skill, which can carry fragments of
// your own prompts — keep the output local; don't paste it into issues or PRs. Nothing leaves the machine.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stateDir } from "../hooks/_shared.mjs";
import { T, isTarget } from "../evals/judges/contrast-cases.mjs";

export const EXPORT_FORMAT = "omakase-query-cases/1";

export function defaultLogPath() {
  return join(stateDir(), "queries.jsonl");
}

/** Events from the rotated file (.1, older) then the live one, oldest first. Bad lines are skipped. */
export function readLog(path = defaultLogPath()) {
  const events = [];
  for (const p of [`${path}.1`, path]) {
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (e && typeof e.type === "string") events.push(e);
      } catch {
        // a torn last line from a crash mid-append — skip it
      }
    }
  }
  return events.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
}

const HANGUL = /[가-힣ㄱ-ㆎ]/;
const LATIN = /[A-Za-z]/;

/** "ko" | "en" | "mixed" | "other" — mixed = Hangul and Latin letters in the same query. */
export function queryLang(q) {
  const ko = HANGUL.test(q);
  const en = LATIN.test(q);
  return ko && en ? "mixed" : ko ? "ko" : en ? "en" : "other";
}

// Korean sentence glue: a verb ending on the last word, or a case particle on a Hangul word.
// Keyword lists ("논문 그림 figure publication") carry neither.
const KO_ENDING = /(요|니다|세요|줘|줄래|래|까|죠|싶어|싶다|싶음|하자|해|봐|는데|어서|다|뭐야|거야)$/;
const KO_PARTICLE = /[가-힣](을|를|에서|에게|으로|는|은)$/;
// English function words that keyword lists drop.
const EN_GLUE = new Set(
  "i i'm me my we our you want wanna need please how can could would should what which the a an is are do does this that it to for of in on with from".split(" ")
);

/** "sentence" | "keyword": does the query read like the user's sentence or like a keyword list? */
export function queryForm(q) {
  const s = q.trim();
  if (/[?？]$/.test(s)) return "sentence";
  const words = s.split(/\s+/).map((w) => w.replace(/[.,!?;:"'()[\]]+$/g, ""));
  const last = words[words.length - 1] ?? "";
  if (HANGUL.test(last) && KO_ENDING.test(last)) return "sentence";
  if (words.filter((w) => w.length >= 2 && KO_PARTICLE.test(w)).length >= 1) return "sentence";
  if (words.filter((w) => EN_GLUE.has(w.toLowerCase())).length >= 2) return "sentence";
  return "keyword";
}

const isSearch = (e) => e.type === "find_skill" || e.type === "recommend_skills";
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 1000 : 0);

/**
 * Link each successful install to the latest earlier search in the same session whose results listed the id.
 * Returns Map(search event → [{ id, rank, via }]) plus the installs no search explains.
 */
export function linkInstalls(events) {
  const linked = new Map();
  const orphans = [];
  const bySession = new Map();
  for (const e of events) {
    const list = bySession.get(e.session) ?? [];
    list.push(e);
    bySession.set(e.session, list);
  }
  for (const list of bySession.values()) {
    const searches = [];
    for (const e of list) {
      if (isSearch(e)) searches.push(e);
      if (e.type !== "install_skill" || !e.ok) continue;
      const from = [...searches].reverse().find((s) => (s.top ?? []).some((t) => t.id === e.id));
      if (!from) {
        orphans.push(e);
        continue;
      }
      const rank = from.top.find((t) => t.id === e.id).rank;
      linked.set(from, [...(linked.get(from) ?? []), { id: e.id, rank, via: e.via }]);
    }
  }
  return { linked, orphans };
}

export function summarize(events) {
  const finds = events.filter((e) => e.type === "find_skill");
  const recs = events.filter((e) => e.type === "recommend_skills");
  const installs = events.filter((e) => e.type === "install_skill");
  const { linked, orphans } = linkInstalls(events);
  const count = (xs, f) => xs.reduce((m, x) => ((m[f(x)] = (m[f(x)] ?? 0) + 1), m), {});
  const forms = count(finds, (e) => queryForm(e.query));
  const langs = count(finds, (e) => queryLang(e.query));
  const findInstalls = finds.flatMap((e) => linked.get(e) ?? []);
  const ranks = findInstalls.map((i) => i.rank).sort((a, b) => a - b);
  return {
    events: events.length,
    sessions: new Set(events.map((e) => e.session)).size,
    find_skill: {
      n: finds.length,
      distinct_queries: new Set(finds.map((e) => normalize(e.query))).size,
      form: forms,
      sentence_ratio: pct(forms.sentence ?? 0, finds.length),
      lang: langs,
      mixed_ratio: pct(langs.mixed ?? 0, finds.length),
      zero_results: finds.filter((e) => e.result_count === 0).length,
      zero_result_ratio: pct(finds.filter((e) => e.result_count === 0).length, finds.length),
      followed_by_install: finds.filter((e) => linked.has(e)).length,
      conversion: pct(finds.filter((e) => linked.has(e)).length, finds.length),
      installed_rank: { at1: ranks.filter((r) => r === 1).length, at3: ranks.filter((r) => r <= 3).length, all: ranks },
    },
    recommend_skills: {
      n: recs.length,
      from_context: recs.filter((e) => e.query_source === "context").length,
      zero_results: recs.filter((e) => e.result_count === 0).length,
      followed_by_install: recs.filter((e) => linked.has(e)).length,
    },
    install_skill: {
      n: installs.length,
      ok: installs.filter((e) => e.ok).length,
      failed: installs.filter((e) => !e.ok).length,
      via: count(installs, (e) => e.via ?? "unknown"),
      without_search: orphans.length,
    },
  };
}

function normalize(q) {
  return q.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Distinct find_skill queries as label-ready cases (labels empty). */
export function exportCases(events) {
  const { linked } = linkInstalls(events);
  const byQuery = new Map();
  for (const e of events) {
    if (e.type !== "find_skill") continue;
    const key = normalize(e.query);
    let c = byQuery.get(key);
    if (!c) {
      c = {
        query: e.query.trim(),
        lang: queryLang(e.query),
        form: queryForm(e.query),
        target: null,
        fp_family: null,
        note: "",
        seen: { first_ts: e.ts, count: 0, sessions: [], result_count: e.result_count, top3: [], installed: [] },
      };
      byQuery.set(key, c);
    }
    c.seen.count += 1;
    if (!c.seen.sessions.includes(e.session)) c.seen.sessions.push(e.session);
    c.seen.result_count = e.result_count;
    c.seen.top3 = (e.top ?? []).slice(0, 3).map((t) => t.id);
    for (const i of linked.get(e) ?? []) c.seen.installed.push({ id: i.id, rank: i.rank });
  }
  return {
    format: EXPORT_FORMAT,
    how_to_label:
      'target: a family key from "families" when the catalog has a right answer, else "none". ' +
      'fp_family (only with target "none"): the family this query must not surface. Unlabeled cases are skipped.',
    families: Object.keys(T),
    cases: [...byQuery.values()],
  };
}

const DEPTH = 20;

/**
 * Replay labeled cases. rank(q) → [{ entry, score }] best first.
 * target cases: MRR / top-3 of the first entry of that family (the contrast set's "a" metrics).
 * "none" cases with fp_family: share with that family in the top 3 / top 15 (its "b" false-positive metrics).
 */
export async function evalCases(doc, rank) {
  const rows = [];
  let skipped = 0;
  for (const c of doc.cases ?? []) {
    const fam = c.target && c.target !== "none" ? T[c.target] : c.target === "none" && c.fp_family ? T[c.fp_family] : null;
    if (!fam) {
      skipped++;
      continue;
    }
    const list = await rank(c.query);
    const at = list.findIndex((r) => isTarget(fam, r.entry)) + 1;
    rows.push({ query: c.query, form: c.form ?? queryForm(c.query), kind: c.target === "none" ? "fp" : "a", rank: at });
  }
  const part = (xs) => {
    const a = xs.filter((r) => r.kind === "a");
    const fp = xs.filter((r) => r.kind === "fp");
    const within = (k) => (r) => r.rank > 0 && r.rank <= k;
    return {
      a_n: a.length,
      a_mrr: pct(a.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0), a.length),
      a_at3: a.filter(within(3)).length,
      fp_n: fp.length,
      fp_at3: pct(fp.filter(within(3)).length, fp.length),
      fp_at15: pct(fp.filter(within(15)).length, fp.length),
    };
  };
  return {
    skipped,
    all: part(rows),
    sentence: part(rows.filter((r) => r.form === "sentence")),
    keyword: part(rows.filter((r) => r.form === "keyword")),
    rows,
  };
}

function printSummary(s) {
  const f = s.find_skill;
  const line = (k, v) => console.log(`${k.padEnd(28)} ${v}`);
  line("events / sessions", `${s.events} / ${s.sessions}`);
  line("find_skill calls", `${f.n} (${f.distinct_queries} distinct queries)`);
  line("  sentence / keyword", `${f.form.sentence ?? 0} / ${f.form.keyword ?? 0} (sentence ${(f.sentence_ratio * 100).toFixed(1)}%)`);
  line("  ko / en / mixed / other", `${f.lang.ko ?? 0} / ${f.lang.en ?? 0} / ${f.lang.mixed ?? 0} / ${f.lang.other ?? 0}`);
  line("  zero results", `${f.zero_results} (${(f.zero_result_ratio * 100).toFixed(1)}%)`);
  line("  followed by an install", `${f.followed_by_install} (${(f.conversion * 100).toFixed(1)}%)`);
  line("  installed id's rank", `top1 ${f.installed_rank.at1}, top3 ${f.installed_rank.at3}, all [${f.installed_rank.all.join(", ")}]`);
  line("recommend_skills calls", `${s.recommend_skills.n} (${s.recommend_skills.from_context} with context, ${s.recommend_skills.followed_by_install} followed by an install)`);
  const i = s.install_skill;
  line("installs ok / failed", `${i.ok} / ${i.failed} (${Object.entries(i.via).map(([k, v]) => `${k} ${v}`).join(", ") || "none"})`);
  line("installs with no search", String(i.without_search));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const argv = process.argv.slice(2);
  const opt = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  if (argv.includes("--eval")) {
    const doc = JSON.parse(readFileSync(opt("--eval"), "utf8"));
    const { search } = await import(pathToFileURL(join(root, "src/catalog/search.ts")).href);
    const entries = JSON.parse(readFileSync(opt("--catalog", join(root, "catalog.json")), "utf8")).entries;
    const out = await evalCases(doc, (q) => search(entries, q, DEPTH));
    if (argv.includes("--json")) console.log(JSON.stringify(out, null, 1));
    else {
      console.log(`labeled ${out.rows.length}, skipped (no label) ${out.skipped}`);
      console.table({ all: out.all, sentence: out.sentence, keyword: out.keyword });
    }
  } else {
    const logPath = opt("--log", defaultLogPath());
    const events = readLog(logPath);
    if (events.length === 0) {
      console.error(`no query log at ${logPath} — set CLAUDE_OMAKASE_QUERY_LOG=1 in the MCP server's env first`);
      process.exit(1);
    }
    if (argv.includes("--export")) {
      const out = opt("--export");
      const doc = exportCases(events);
      writeFileSync(out, JSON.stringify(doc, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      console.log(`wrote ${doc.cases.length} cases to ${out} (labels empty)`);
    } else if (argv.includes("--json")) console.log(JSON.stringify(summarize(events), null, 1));
    else printSummary(summarize(events));
  }
}
