// MCP side of the opt-in local trace (OMAKASE_TRACE=1). Same file and format as
// the hooks (hooks/_shared.mjs `trace`): <CLAUDE_CONFIG_DIR>/omakase-state/trace.jsonl.
// Never touches stdout — that is the JSON-RPC stream.
//
// What is kept per tool (evals/judges/DESIGN.md §13):
//   find_skill        the query verbatim (model-written keywords) + top 5 ids and scores
//   install_skill     id, ok, file count, missing prerequisite count
//   offer_skill       id, mode (installed / declined / never / ask / ...)
//   recommend_skills  mode, returned ids, and only the LENGTH of `context`
//                     (a model-written summary of what the user was doing)
//   any tool          ok/error and wall time

import { cwdHash, trace, traceEnabled } from "../../hooks/_shared.mjs";

export { traceEnabled };

/** Fields every MCP trace record carries so the report can pair it with hook events. */
function origin(): Record<string, unknown> {
  return {
    // Claude Code exports its session id to the processes it spawns; when it is
    // there, MCP calls join hook events exactly instead of by project + time.
    session: process.env["CLAUDE_CODE_SESSION_ID"] || undefined,
    cwd: cwdHash(process.cwd()),
  };
}

export function traceFindSkill(
  query: string,
  results: Array<{ entry: { id: string }; score: number }>,
  ms: number
): void {
  if (!traceEnabled()) return;
  trace("mcp:find_skill", {
    ...origin(),
    query,
    n: results.length,
    top: results.slice(0, 5).map((r) => ({ id: r.entry.id, score: Math.round(r.score * 100) / 100 })),
    ms,
  });
}

type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const ids = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.map((x) => String(asObj(x)["id"] ?? x)).slice(0, 10) : undefined;

/** Compact, text-free summary of a tool result. Exported for tests. */
export function summarizeToolCall(tool: string, args: unknown, result: unknown): Obj {
  const a = asObj(args);
  const r = asObj(result);
  switch (tool) {
    case "install_skill":
      return {
        id: a["id"],
        ok: r["ok"] === true,
        files: r["files"],
        missing: Array.isArray(r["missing_requirements"]) ? r["missing_requirements"].length : undefined,
      };
    case "offer_skill":
      return { id: a["id"], mode: r["mode"] };
    case "recommend_skills":
      return {
        mode: r["mode"],
        contextLen: typeof a["context"] === "string" ? [...a["context"]].length : 0,
        ids: ids(r["recommendations"]),
        installed: ids(r["installed"]),
      };
    default:
      return {};
  }
}

/**
 * One record per MCP tool call. find_skill traces itself on success (it holds
 * the scores); every other tool, and any failure, is recorded here.
 */
export function traceToolCall(
  tool: string,
  args: unknown,
  outcome: { result?: unknown; error?: unknown },
  ms: number
): void {
  if (!traceEnabled()) return;
  const failed = outcome.error !== undefined;
  if (tool === "find_skill" && !failed) return;
  trace(`mcp:${tool}`, {
    ...origin(),
    ...(failed
      ? { id: asObj(args)["id"], ok: false, error: String((outcome.error as Error)?.message ?? outcome.error).slice(0, 200) }
      : summarizeToolCall(tool, args, outcome.result)),
    ms,
  });
}
