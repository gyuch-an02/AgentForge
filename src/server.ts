#!/usr/bin/env node
// Claude Omakase — Skill Suggester MCP server.
// Run with stdio transport (the only mode Claude Desktop / Claude Code uses).
//
//   $ node dist/server.js
//
// Registered with Claude via:
//   {
//     "mcpServers": {
//       "omakase": { "command": "npx", "args": ["-y", "claude-omakase@latest"] }
//     }
//   }

import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import * as findSkill from "./tools/find-skill.js";
import * as listInstalled from "./tools/list-installed.js";
import * as installSkill from "./tools/install-skill.js";
import * as recommend from "./tools/recommend.js";
import * as setProfile from "./tools/set-profile.js";
import * as proposeNewSkill from "./tools/propose-new-skill.js";
import * as uninstallSkill from "./tools/uninstall-skill.js";
import * as updateSkill from "./tools/update-skill.js";
import * as doctor from "./tools/doctor.js";
import * as offer from "./tools/offer.js";
import { evaluatePromptSubmit, evaluateSessionStart } from "./core/hooks.js";
import { traceToolCall } from "./core/trace.js";
import { DEFAULT_CATALOG_URL } from "./catalog/cache.js";
import { setQueryLogSession } from "./query-log.js";

const SERVER_INSTRUCTIONS = [
  "Claude Omakase is a proactive skill curator (observe -> pick one -> ask first -> install on approval).",
  "Silence is the default: offer at most ONE skill per session, only when it clearly fits the user's current task, and never install without explicit user approval.",
  "When starting a fresh session in a client without CLI hooks, call list_installed_skills once and follow its next_step field for starter-pack onboarding.",
  "When install_skill or doctor_skills reports missing_requirements or setup_hints, present the exact setup commands to the user before proceeding.",
].join(" ");
interface Tool {
  name: string;
  description: string;
  inputSchema: z.ZodTypeAny;
  handle: (args: unknown) => Promise<unknown>;
}

// Single source of truth: read the version from the package manifest so
// serverInfo.version never drifts from the published package version.
export function packageVersion(): string {
  try {
    const pkgPath = new URL("../package.json", import.meta.url);
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

async function main(): Promise<void> {
  // The catalog is republished daily on the catalog branch; follow it (cached, at most one GET
  // per TTL) so users never have to reinstall to see new skills. Opt out with
  // CLAUDE_OMAKASE_CATALOG_URL=off. Set here, not in the loader, so library
  // callers and tests stay offline unless they ask for a remote.
  process.env["CLAUDE_OMAKASE_CATALOG_URL"] ??= DEFAULT_CATALOG_URL;
  // stdout is reserved STRICTLY for the JSON-RPC stream. A single stray line on
  // stdout — from our code or any transitive dependency — corrupts the protocol
  // and makes the client report "failed to connect". Route all console chatter
  // to stderr so nothing but the transport can touch stdout. (StdioServerTransport
  // writes via process.stdout.write directly, so it is unaffected.)
  console.log = (...args: unknown[]) => console.error(...args);
  console.info = (...args: unknown[]) => console.error(...args);
  console.debug = (...args: unknown[]) => console.error(...args);

  const serverSessionId = `mcp-${process.pid}-${Date.now()}`;
  setQueryLogSession(serverSessionId);
  const server = new Server(
    { name: "claude-omakase", version: packageVersion() },
    { capabilities: { tools: {}, prompts: {} }, instructions: SERVER_INSTRUCTIONS }
  );

  const tools: Tool[] = [
    {
      name: "find_skill",
      description: findSkill.findSkillDescription,
      inputSchema: findSkill.findSkillInput,
      handle: (args) => findSkill.handle(findSkill.findSkillInput.parse(args)),
    },
    {
      name: "list_installed_skills",
      description: listInstalled.listInstalledDescription,
      inputSchema: listInstalled.listInstalledInput,
      handle: (args) => {
        listInstalled.listInstalledInput.parse(args);
        return listInstalled.handle();
      },
    },
    {
      name: "install_skill",
      description: installSkill.installSkillDescription,
      inputSchema: installSkill.installSkillInput,
      handle: (args) => installSkill.handle(installSkill.installSkillInput.parse(args), { via: "install_skill" }),
    },
    {
      name: "uninstall_skill",
      description: uninstallSkill.uninstallSkillDescription,
      inputSchema: uninstallSkill.uninstallSkillInput,
      handle: (args) => uninstallSkill.handle(uninstallSkill.uninstallSkillInput.parse(args)),
    },
    {
      name: "update_skill",
      description: updateSkill.updateSkillDescription,
      inputSchema: updateSkill.updateSkillInput,
      handle: (args) => updateSkill.handle(updateSkill.updateSkillInput.parse(args)),
    },
    {
      name: "doctor_skills",
      description: doctor.doctorDescription,
      inputSchema: doctor.doctorInput,
      handle: (args) => {
        doctor.doctorInput.parse(args);
        return doctor.handle();
      },
    },
    {
      name: "recommend_skills",
      description: recommend.recommendDescription,
      inputSchema: recommend.recommendInput,
      handle: (args) => recommend.handle(recommend.recommendInput.parse(args), server),
    },
    {
      name: "offer_skill",
      description: offer.offerSkillDescription,
      inputSchema: offer.offerSkillInput,
      handle: (args) => offer.handle(offer.offerSkillInput.parse(args), server),
    },
    {
      name: "set_profile",
      description: setProfile.setProfileDescription,
      inputSchema: setProfile.setProfileInput,
      handle: (args) => setProfile.handle(setProfile.setProfileInput.parse(args)),
    },
    {
      name: "propose_new_skill",
      description: proposeNewSkill.proposeNewSkillDescription,
      inputSchema: proposeNewSkill.proposeNewSkillInput,
      handle: (args) =>
        proposeNewSkill.handle(proposeNewSkill.proposeNewSkillInput.parse(args), server),
    },
  ];

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: zodToJsonSchema(t.inputSchema),
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const tool = tools.find((t) => t.name === req.params.name);
    if (!tool) {
      throw new Error(`unknown tool: ${req.params.name}`);
    }
    const args = req.params.arguments ?? {};
    const started = performance.now();
    try {
      const result = await tool.handle(args);
      traceToolCall(tool.name, args, { result }, Math.round(performance.now() - started));
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 2) },
        ],
      };
    } catch (e) {
      traceToolCall(tool.name, args, { error: e }, Math.round(performance.now() - started));
      return {
        isError: true,
        content: [
          { type: "text" as const, text: `Error: ${(e as Error).message}` },
        ],
      };
    }
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: [
      {
        name: "omakase_session_start",
        description: "Run proactive Omakase onboarding and stale skill prune check for this session.",
      },
      {
        name: "omakase_check_health",
        description: "Diagnose installed skills for broken files/receipts or missing prerequisites with actionable setup hints.",
      },
      {
        name: "omakase_suggest",
        description: "Check whether an established, uninstalled catalog skill clearly fits the user's current task.",
        arguments: [
          {
            name: "task",
            description: "Brief description of what the user is working on right now.",
            required: true,
          },
        ],
      },
    ],
  }));

  server.setRequestHandler(GetPromptRequestSchema, async (req) => {
    if (req.params.name === "omakase_session_start") {
      const decision = evaluateSessionStart({
        source: "startup",
        sessionId: serverSessionId,
        commit: true,
      });
      const text =
        decision.additionalContext ??
        "[omakase session-start] Nothing to offer right now. Stay quiet and wait for a workflow trigger.";
      return {
        description: "Omakase Session Start Advice",
        messages: [
          {
            role: "user" as const,
            content: { type: "text" as const, text },
          },
        ],
      };
    }
    if (req.params.name === "omakase_check_health") {
      const res = await doctor.handle();
      const text =
        "Review the Claude Omakase skill health report below. " +
        "Separately summarize: (1) any `broken` skills (missing/empty SKILL.md) and how to reinstall them, " +
        "and skip `unmanaged` skills (the user's own, not installed by Omakase) unless asked, " +
        "and (2) any `needs_setup` skills with their exact `setup_hints` commands. " +
        "If all skills are healthy, confirm concisely in one sentence.\n\n" +
        "```json\n" +
        JSON.stringify(res, null, 2) +
        "\n```";
      return {
        description: "Omakase Doctor Health Report",
        messages: [
          {
            role: "user" as const,
            content: { type: "text" as const, text },
          },
        ],
      };
    }
    if (req.params.name === "omakase_suggest") {
      const task = String(req.params.arguments?.["task"] ?? "").trim();
      const decision = evaluatePromptSubmit({
        prompt: task,
        sessionId: serverSessionId,
        commit: true,
      });
      const text =
        decision.additionalContext ??
        "[omakase suggest] No uninstalled high-confidence skill matched this task (or the session nudge budget is spent). Carry on normally without offering a skill.";
      return {
        description: "Omakase Contextual Skill Suggestion",
        messages: [
          {
            role: "user" as const,
            content: { type: "text" as const, text },
          },
        ],
      };
    }
    throw new Error(`unknown prompt: ${req.params.name}`);
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Build the search index now (once per catalog) instead of on the first
  // find_skill call. Fire-and-forget: a missing catalog must not stop the server.
  void findSkill.warmSearchIndex();
}

// Minimal Zod → JSON Schema. MCP clients only use a few field types.
// We avoid pulling in a full zod-to-json-schema lib since our schemas are
// small and shaped predictably.
export function zodToJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  if (schema instanceof z.ZodObject) {
    const shape = schema.shape as Record<string, z.ZodTypeAny>;
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const [k, v] of Object.entries(shape)) {
      properties[k] = zodToJsonSchema(v);
      if (!(v instanceof z.ZodOptional) && !(v instanceof z.ZodDefault)) {
        required.push(k);
      }
    }
    return {
      type: "object",
      properties,
      ...(required.length > 0 ? { required } : {}),
    };
  }
  if (schema instanceof z.ZodString) {
    const out: Record<string, unknown> = { type: "string" };
    const desc = schema.description;
    if (desc) out["description"] = desc;
    return out;
  }
  if (schema instanceof z.ZodNumber) return { type: "number" };
  if (schema instanceof z.ZodBoolean) return { type: "boolean" };
  if (schema instanceof z.ZodEnum) {
    return { type: "string", enum: schema.options as string[] };
  }
  if (schema instanceof z.ZodArray) {
    return { type: "array", items: zodToJsonSchema(schema.element) };
  }
  if (schema instanceof z.ZodRecord) {
    return { type: "object", additionalProperties: zodToJsonSchema(schema.valueSchema) };
  }
  if (schema instanceof z.ZodEffects) {
    const out = zodToJsonSchema(schema.innerType());
    if (schema.description && out["description"] === undefined) {
      out["description"] = schema.description;
    }
    return out;
  }
  // Keep the wrapper's .describe(): optional fields like install_skill.force
  // carry the "only after explicit user approval" instruction the model must see.
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodDefault) {
    const inner = schema instanceof z.ZodOptional ? schema.unwrap() : schema.removeDefault();
    const out = zodToJsonSchema(inner);
    if (schema.description && out["description"] === undefined) out["description"] = schema.description;
    return out;
  }
  return {};
}

function isEntrypoint(): boolean {
  const script = process.argv[1];
  if (!script) return false;

  const modulePath = fileURLToPath(import.meta.url);
  try {
    return realpathSync(script) === realpathSync(modulePath);
  } catch {
    return import.meta.url === pathToFileURL(script).href;
  }
}

// Only boot when run as the entrypoint, so the module can be imported (e.g. by
// tests) without starting a transport. A `tui`/`manage` subcommand launches the
// interactive skill manager instead of the stdio MCP server, so the human CLI
// (`npx claude-omakase tui`) and the agent share one binary.
if (isEntrypoint()) {
  const subcommand = process.argv[2];
  if (subcommand === "tui" || subcommand === "manage") {
    import("./cli/tui.js")
      .then((m) => m.runTui())
      .catch((e) => {
        console.error(e);
        process.exit(1);
      });
  } else {
    if (process.env.OMAKASE_DEBUG === "true") {
      console.error("[DEBUG] Starting Omakase server");
    }
    main().catch((e) => {
      console.error(e);
      process.exit(1);
    });
  }
}
