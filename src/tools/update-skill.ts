import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { load } from "../catalog/cache.js";
import { install } from "../installer/code-skills.js";
import { installedRecordsDir } from "../paths.js";
import type { InstalledRecord } from "../types.js";
import { writeReceipt } from "./install-skill.js";

export const updateSkillInput = z.object({
  id: z.string().min(1).describe("Catalog entry id to update."),
});

export const updateSkillDescription = `Update a Claude skill that Omakase installed, by id, from the catalog.

Behavior:
  - Only updates skills with an Omakase install receipt. A skill without one is
    either not installed (use install_skill, with the user's OK) or the user's
    own (never overwrite it).
  - Finds the catalog entry by id; requires install.skill_files.
  - Redownloads the skill files into ~/.claude/skills/<id>/ and refreshes the receipt.`;

export async function handle(
  args: z.infer<typeof updateSkillInput>
): Promise<{ ok: boolean; id: string; updated: boolean; message: string; warning?: string }> {
  const receiptPath = join(installedRecordsDir(), `${args.id}.json`);
  if (!existsSync(receiptPath)) {
    throw new Error(
      `${args.id} was not installed by Omakase (no install receipt). Not updating: it is either not installed (use install_skill with the user's approval) or the user's own skill, which an update would overwrite.`
    );
  }
  const catalog = await load();
  const entry = catalog.entries.find((e) => e.id === args.id);
  if (!entry) {
    throw new Error(`unknown catalog entry: ${args.id}`);
  }
  if (!entry.install.skill_files || entry.install.skill_files.length === 0) {
    throw new Error("no skill_files for this entry");
  }

  const { skillDir, warning } = await install(entry, { force: true });

  let previous: Partial<InstalledRecord> = {};
  try {
    previous = JSON.parse(readFileSync(receiptPath, "utf8")) as InstalledRecord;
  } catch {
    // unreadable receipt: rewrite it from scratch below
  }
  await writeReceipt({
    ...previous,
    id: entry.id,
    kind: entry.type,
    installed_at: previous.installed_at ?? new Date().toISOString(),
    source_version: entry.version,
    entry_snapshot: entry,
    skill_dir: skillDir,
  } as InstalledRecord);

  return {
    ok: true,
    id: entry.id,
    updated: true,
    ...(warning ? { warning } : {}),
    message:
      `Updated skill "${entry.name}" at ${skillDir}.` +
      (warning ? ` WARNING: ${warning}` : ""),
  };
}
