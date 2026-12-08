#!/usr/bin/env node
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { claudeConfigDir } from "../paths.js";

const yellow = (s: string) => `\x1b[0;33m${s}\x1b[0m`;

const cyan  = (s: string) => `\x1b[0;36m${s}\x1b[0m`;
const green = (s: string) => `\x1b[0;32m${s}\x1b[0m`;
const red   = (s: string) => `\x1b[0;31m${s}\x1b[0m`;

function requireNode(): void {
  const [majorStr, minorStr] = process.versions.node.split(".");
  const major = parseInt(majorStr ?? "0", 10);
  const minor = parseInt(minorStr ?? "0", 10);
  if (major < 20 || (major === 20 && minor < 12)) {
    console.error(red(`Node.js 20.12+ required (found ${process.version}).`));
    process.exit(1);
  }
}

function installChefSkill(): void {
  const skillSrc = fileURLToPath(new URL("../../skills/omakase-chef/SKILL.md", import.meta.url));
  const targetDir = join(claudeConfigDir(), "skills", "omakase-chef");
  mkdirSync(targetDir, { recursive: true });
  copyFileSync(skillSrc, join(targetDir, "SKILL.md"));
  console.log(green(`Installed omakase-chef skill at ${targetDir}/SKILL.md`));
}

// Proactive hooks that make discovery deterministic. We copy them to a stable
// location so the registration snippet can reference a durable path (the npm
// package itself may live in an ephemeral npx cache). We do NOT register them —
// the user opts in by pasting the printed snippet into settings.json.
// _shared.mjs and retrieval.mjs are not hooks themselves but modules the three
// hooks import at runtime — omit them and every hook dies with
// ERR_MODULE_NOT_FOUND from its new home.
const HOOK_FILES = [
  "omakase-session-start.mjs",
  "omakase-repetition.mjs",
  "omakase-suggest.mjs",
  "_shared.mjs",
  "retrieval.mjs",
  "engine.mjs",
];

function hooksTargetDir(): string {
  return join(claudeConfigDir(), "hooks", "omakase");
}

function installHooks(): void {
  // fileURLToPath handles both percent-encoding (spaces → %20) and the Windows
  // /C:/… form, so copyFileSync sees a real path even under a username with spaces.
  const srcDir = fileURLToPath(new URL("../../hooks/", import.meta.url));
  const targetDir = hooksTargetDir();
  mkdirSync(targetDir, { recursive: true });
  for (const h of HOOK_FILES) {
    copyFileSync(join(srcDir, h), join(targetDir, h));
  }
  console.log(green(`Installed proactive hooks at ${targetDir}/`));
}

// Seed the catalog the hooks read. Installed hooks live at
// ~/.claude/hooks/omakase/, where _shared.mjs's package-relative fallback
// (../catalog.json) does not exist — they rely on the XDG cache copy, which the
// MCP server only writes after a remote/live fetch. Seed it from the bundled
// catalog so the suggest/repetition hooks work before the server's first run.
function seedCatalogCache(): void {
  const bundled = fileURLToPath(new URL("../../catalog.json", import.meta.url));
  if (!existsSync(bundled)) {
    console.log(yellow("no bundled catalog.json found — hooks stay quiet until the MCP server caches a catalog."));
    return;
  }
  const base = process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache");
  const cacheDir = join(base, "claude-omakase");
  mkdirSync(cacheDir, { recursive: true });
  copyFileSync(bundled, join(cacheDir, "catalog.json"));
  console.log(green(`Seeded catalog cache at ${join(cacheDir, "catalog.json")}`));
}

function printRegistrationSnippet(): void {
  console.log(`Add the following to your MCP host config and restart the host:

  {
    "mcpServers": {
      "omakase": {
        "command": "npx",
        "args": ["-y", "claude-omakase@latest"]
      }
    }
  }`);
}

function printHooksSnippet(): void {
  const dir = hooksTargetDir();
  // Build each hook command as a JSON string value. JSON.stringify quotes the
  // command and escapes embedded quotes/backslashes, so a path with spaces or
  // Windows backslashes stays valid inside settings.json. We wrap the path in
  // shell quotes too, so the shell that runs the hook handles spaces.
  const command = (file: string) => JSON.stringify(`node "${join(dir, file)}"`);

  console.log(`Optional — make the chef proactive. Add this "hooks" block to your Claude Code
settings.json (SessionStart greets new users with the starter pack; the other
two nudge on repetition and matching prompts). Omakase never edits this file
for you:

  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command", "command": ${command("omakase-session-start.mjs")} } ] }
    ],
    "PostToolUse": [
      { "matcher": "Bash|Edit|Write|MultiEdit|NotebookEdit|Skill|Read", "hooks": [ { "type": "command", "command": ${command("omakase-repetition.mjs")} } ] }
    ],
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": ${command("omakase-suggest.mjs")} } ] }
    ]
  }`);
}

function main(): void {
  console.log(cyan("Claude Omakase installer"));
  console.log();

  requireNode();
  installChefSkill();
  installHooks();
  seedCatalogCache();

  console.log();
  console.log(green("Done."));
  console.log();
  console.log("Next steps:");
  printRegistrationSnippet();
  console.log();
  printHooksSnippet();
  console.log();
  console.log(cyan("Uninstall:"));
  console.log(`  rm -rf "$HOME/.claude/skills/omakase-chef" "$HOME/.claude/hooks/omakase"`);
  console.log(`  remove the "omakase" entry (and any omakase hooks) from your config.`);
}

main();
