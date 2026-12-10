// Opt-in local query log: what Claude searched with find_skill / recommend_skills,
// what came back, and which installs followed. Lets real queries be replayed
// later through the evals (evals/judges/DESIGN.md §11) — see
// scripts/query-log.mjs for the summary / export side.
//
// Off unless CLAUDE_OMAKASE_QUERY_LOG is set to 1/true/on/yes. Writes ONE file
// on this machine (<CLAUDE_CONFIG_DIR>/omakase-state/queries.jsonl, the same
// directory the hooks keep their state in); nothing is ever sent anywhere.
//
// Logging must never break a tool call: every failure is swallowed, and at most
// one line per process goes to stderr (stdout is the JSON-RPC stream).

import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { queryLogPath } from "./paths.js";

export const QUERY_LOG_VERSION = 1;
/** Rotate to queries.jsonl.1 (one generation kept) once the file passes this size. */
export const QUERY_LOG_MAX_BYTES = 2 * 1024 * 1024;
/** Candidates recorded per search; find_skill returns at most 20. */
export const QUERY_LOG_TOP_N = 20;
const MAX_QUERY_CHARS = 1000;
const MAX_ERROR_CHARS = 300;

export function queryLogEnabled(): boolean {
  const v = process.env["CLAUDE_OMAKASE_QUERY_LOG"]?.trim().toLowerCase();
  return v === "1" || v === "true" || v === "on" || v === "yes";
}

// One id per MCP server process. Claude Code starts the server once per
// session, so this groups a session's searches and installs together.
let sessionId = `mcp-${process.pid}-${Date.now()}`;

export function setQueryLogSession(id: string): void {
  sessionId = id;
}

export interface LoggedResult {
  entry: { id: string };
  score: number;
}

export type InstallVia = "install_skill" | "offer_skill" | "recommend_picker";

export type QueryLogEvent =
  | {
      type: "find_skill";
      query: string;
      limit: number;
      results: readonly LoggedResult[];
    }
  | {
      type: "recommend_skills";
      query: string;
      /** "context": Claude's own context text; "profile": built from the saved profile only. */
      query_source: "context" | "profile";
      limit: number;
      results: readonly LoggedResult[];
    }
  | {
      type: "install_skill";
      id: string;
      via: InstallVia;
      ok: boolean;
      error?: string;
      force?: boolean;
    };

let warned = false;

/** Append one event. Never throws; a no-op unless the env switch is on. */
export function logQueryEvent(event: QueryLogEvent, opts: { maxBytes?: number } = {}): void {
  if (!queryLogEnabled()) return;
  try {
    const line = JSON.stringify(toRecord(event)) + "\n";
    const file = queryLogPath();
    mkdirSync(dirname(file), { recursive: true });
    rotateIfNeeded(file, Buffer.byteLength(line), opts.maxBytes ?? QUERY_LOG_MAX_BYTES);
    appendFileSync(file, line, { encoding: "utf8", mode: 0o600 });
  } catch (e) {
    if (!warned) {
      warned = true;
      console.error(`omakase: query log write failed (further errors silenced): ${(e as Error).message}`);
    }
  }
}

function toRecord(event: QueryLogEvent): Record<string, unknown> {
  const base = { v: QUERY_LOG_VERSION, ts: new Date().toISOString(), session: sessionId };
  if (event.type === "install_skill") {
    return {
      ...base,
      type: event.type,
      id: event.id,
      via: event.via,
      ok: event.ok,
      ...(event.force ? { force: true } : {}),
      ...(event.error ? { error: event.error.slice(0, MAX_ERROR_CHARS) } : {}),
    };
  }
  return {
    ...base,
    type: event.type,
    query: event.query.slice(0, MAX_QUERY_CHARS),
    ...(event.type === "recommend_skills" ? { query_source: event.query_source } : {}),
    limit: event.limit,
    result_count: event.results.length,
    top: event.results.slice(0, QUERY_LOG_TOP_N).map((r, i) => ({
      rank: i + 1,
      id: r.entry.id,
      score: Math.round(r.score * 1000) / 1000,
    })),
  };
}

function rotateIfNeeded(file: string, incoming: number, maxBytes: number): void {
  let size: number;
  try {
    size = statSync(file).size;
  } catch {
    return; // no file yet
  }
  if (size > 0 && size + incoming > maxBytes) renameSync(file, `${file}.1`);
}
