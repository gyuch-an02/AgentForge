import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { claudeCodeSkillsDir, installedRecordsDir } from "../paths.js";
import { isSafeId } from "../installer/code-skills.js";
import { isInternalSkillId } from "../internal-skills.js";
import { removeSkillUsageState } from "../../hooks/_shared.mjs";

export const uninstallSkillInput = z.object({
  id: z
    .string()
    .min(1)
    // Same single safe-id check the installer uses. Critically this rejects "."
    // (and empty segments): join(skillsRoot, ".") === skillsRoot, so a "." id
    // here would rmSync the ENTIRE skills directory.
    .refine(isSafeId, "id must be a safe relative skill id")
    .describe("Installed skill id to uninstall."),
  force: z
    .boolean()
    .optional()
    .describe("Also delete a skill Omakase did not install (no install receipt). Only with the user's explicit OK."),
});

export const uninstallSkillDescription = `Uninstall a Claude skill by id.

Behavior:
  - Does not look up the catalog.
  - Removes ~/.claude/skills/<id>/ if present.
  - Refuses a skill Omakase did not install (no receipt): that is the user's own
    work and there is no backup. Pass force: true only after the user confirms.
  - Removes the Omakase install receipt if present.
  - Idempotent: succeeds even when neither path exists.`;

export async function handle(
  args: z.infer<typeof uninstallSkillInput>
): Promise<{
  ok: boolean;
  id: string;
  removed_dir: string | null;
  removed_receipt: string | null;
}> {
  const skillDir = join(claudeCodeSkillsDir(), args.id);
  const receiptPath = join(installedRecordsDir(), `${args.id}.json`);
  const removedDir = existsSync(skillDir) ? skillDir : null;
  const removedReceipt = existsSync(receiptPath) ? receiptPath : null;
  if (isInternalSkillId(args.id)) {
    throw new Error(`${args.id} is Omakase's own skill; remove the plugin/package instead.`);
  }
  if (removedDir && !removedReceipt && !args.force) {
    throw new Error(
      `${args.id} was not installed by Omakase (no install receipt), so it may be the user's own skill and has no backup. Not deleting it. Retry with force: true only if the user explicitly confirms.`
    );
  }

  rmSync(skillDir, { recursive: true, force: true });
  rmSync(receiptPath, { force: true });
  removeSkillUsageState(args.id);

  return {
    ok: true,
    id: args.id,
    removed_dir: removedDir,
    removed_receipt: removedReceipt,
  };
}
