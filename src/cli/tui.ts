#!/usr/bin/env node
import * as p from "@clack/prompts";
import * as doctor from "../tools/doctor.js";
import * as findSkill from "../tools/find-skill.js";
import * as installSkill from "../tools/install-skill.js";
import * as updateSkill from "../tools/update-skill.js";
import * as uninstallSkill from "../tools/uninstall-skill.js";

export interface OpResult {
  id: string;
  ok: boolean;
  error?: string;
  warning?: string;
  setupHints?: string[];
}

// Run a single per-skill operation (update/remove) without ever throwing, so
// one failing skill — a network error mid-update, a permission error on
// remove — can't abort the batch or crash the whole interactive session. The
// caller reports the result (including any install/update warning or setup hints)
// and moves on to the next skill.
export async function tryOp(
  id: string,
  op: (id: string) => Promise<unknown>
): Promise<OpResult> {
  try {
    const res = (await op(id)) as { warning?: unknown; setup_hints?: unknown } | null | undefined;
    const warning = typeof res?.warning === "string" && res.warning.trim() ? res.warning : undefined;
    const setupHints =
      Array.isArray(res?.setup_hints) && res.setup_hints.length > 0
        ? res.setup_hints.filter((h): h is string => typeof h === "string" && h.trim().length > 0)
        : undefined;
    return {
      id,
      ok: true,
      ...(warning ? { warning } : {}),
      ...(setupHints && setupHints.length > 0 ? { setupHints } : {}),
    };
  } catch (e) {
    return { id, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function statusIcon(skill: doctor.SkillHealth): string {
  if (!skill.skill_md_exists || skill.skill_md_empty) return "⚠️ ";
  if (!skill.receipt_exists) return "👤";
  if (skill.update_available) return "🔄";
  if (skill.skill_md_exists && skill.receipt_exists) return "✅";
  return "⚠️ ";
}

// Every Omakase install still in the catalog can be re-downloaded: a skill that
// tracks a branch changes upstream without being flagged. Flagged ones first.
export function updateCandidates(skills: doctor.SkillHealth[]): doctor.SkillHealth[] {
  return skills
    .filter((s) => s.receipt_exists && s.in_catalog)
    .sort((a, b) => Number(b.update_available) - Number(a.update_available));
}

export function catalogCell(skill: doctor.SkillHealth): string {
  if (!skill.receipt_exists) return "—";
  if (!skill.in_catalog) return "✗ missing";
  if (skill.update_available) return "update!";
  return "✓       ";
}

// Fixed width of the Skill-name column. Ids longer than this are truncated with
// an ellipsis so they can't push the SKILL.md/Receipt/Catalog columns out of
// alignment (e.g. a scraped id like "summarize-github-pull-request-…").
const NAME_W = 22;

// Clip to `width` total chars, marking truncation with a trailing "…".
export function clipName(id: string, width = NAME_W): string {
  return id.length > width ? id.slice(0, width - 1) + "…" : id;
}

export function renderTable(skills: doctor.SkillHealth[]): string {
  const rows = skills.map((s) => {
    const icon = statusIcon(s);
    const name = clipName(s.id).padEnd(NAME_W);
    const skillMd = !s.skill_md_exists ? "✗ missing" : s.skill_md_empty ? "✗ empty  " : "✓        ";
    const receipt = s.receipt_exists ? "✓      " : "— yours  ";
    const catalog = catalogCell(s);
    return `│  ${icon}  ${name}${skillMd} ${receipt} ${catalog}`;
  });

  const header = `│      Skill                  SKILL.md  Receipt  Catalog         `;
  const divider = `│  ${"─".repeat(60)}`;

  return [header, divider, ...rows].join("\n");
}

async function runHealthCheck(): Promise<doctor.DoctorResult> {
  const spin = p.spinner();
  spin.start("Checking skills…");
  const result = await doctor.handle();
  spin.stop(`${result.total} installed · ${result.healthy} healthy · ${result.issues} need attention`);
  return result;
}

export async function runTui(): Promise<void> {
  p.intro("🍱  Claude Omakase — skill manager");

  let health = await runHealthCheck();

  while (true) {
    p.note(renderTable(health.skills), `${health.total} installed · ${health.healthy} healthy · ${health.issues} need attention`);

    const action = await p.select({
      message: "What would you like to do?",
      options: [
        { value: "check", label: "Re-run health check" },
        { value: "install", label: "Install skill(s) from catalog (search)" },
        { value: "update", label: "Update skill(s) from catalog" },
        { value: "remove", label: "Remove skill(s)" },
        { value: "quit", label: "Quit" },
      ],
    });

    if (p.isCancel(action) || action === "quit") {
      p.outro("Done.");
      break;
    }

    if (action === "check") {
      health = await runHealthCheck();
      continue;
    }

    if (action === "install") {
      const query = await p.text({
        message: "What should the skill help with? (keywords or a sentence)",
        validate: (v) => (!v || v.trim().length === 0 ? "Type a few keywords." : undefined),
      });
      if (p.isCancel(query)) continue;

      // Same search path as the MCP find_skill tool — declined skills excluded,
      // same ranking the chef uses.
      const found = await findSkill.findCandidates({ task_description: query as string, limit: 8 });
      const installedIds = new Set(health.skills.map((s) => s.id));
      const candidates = found.results.map((r) => r.entry).filter((m) => !installedIds.has(m.id));
      if (candidates.length === 0) {
        p.log.info("No matching catalog skills (or all matches are already installed).");
        continue;
      }

      const picks = await p.multiselect({
        message: "Select skills to install:",
        options: candidates.map((m) => ({
          value: m.id,
          label: `${m.verified ? "✅" : "  "} ${m.id}`,
          hint: clipName(m.description ?? "", 60),
        })),
        required: false,
      });
      if (!p.isCancel(picks) && Array.isArray(picks) && picks.length > 0) {
        const spin = p.spinner();
        const failures: OpResult[] = [];
        for (const id of picks as string[]) {
          spin.start(`Installing ${id}…`);
          const r = await tryOp(id, (x) =>
            installSkill.handle({ id: x, force: false, inputs: {} })
          );
          spin.stop(
            r.ok
              ? r.warning
                ? `Installed ${id} (with warnings)`
                : `Installed ${id}`
              : `⚠️  ${id}: ${r.error}`
          );
          if (r.warning) p.log.warn(`${id}: ${r.warning}`);
          if (r.setupHints?.length) p.log.info(`Setup (${id}): ${r.setupHints.join("; ")}`);
          if (!r.ok) failures.push(r);
        }
        if (failures.length > 0) {
          p.log.error(`${failures.length} install(s) failed; the rest were installed.`);
        }
        health = await runHealthCheck();
      }
      continue;
    }

    if (action === "update") {
      const updatable = updateCandidates(health.skills);
      if (updatable.length === 0) {
        p.log.info("No Omakase-installed skills are in the catalog to update.");
        continue;
      }
      const picks = await p.multiselect({
        message: "Select skills to update:",
        options: updatable.map((s) => ({
          value: s.id,
          label: s.update_available ? `${s.id}  (newer source in catalog)` : s.id,
        })),
        required: false,
      });
      if (!p.isCancel(picks) && Array.isArray(picks) && picks.length > 0) {
        const spin = p.spinner();
        const failures: OpResult[] = [];
        for (const id of picks as string[]) {
          spin.start(`Updating ${id}…`);
          const r = await tryOp(id, (x) => updateSkill.handle({ id: x }));
          spin.stop(
            r.ok
              ? r.warning
                ? `Updated ${id} (with warnings)`
                : `Updated ${id}`
              : `⚠️  ${id}: ${r.error}`
          );
          if (r.warning) p.log.warn(`${id}: ${r.warning}`);
          if (!r.ok) failures.push(r);
        }
        if (failures.length > 0) {
          p.log.error(`${failures.length} update(s) failed; the rest were applied.`);
        }
        health = await runHealthCheck();
      }
      continue;
    }

    if (action === "remove") {
      const picks = await p.multiselect({
        message: "Select skills to remove:",
        // Only skills Omakase installed: the rest are the user's own work and
        // uninstall_skill refuses them anyway (no receipt, no backup).
        options: health.skills.filter((s) => s.receipt_exists).map((s) => ({ value: s.id, label: s.id })),
        required: false,
      });
      if (!p.isCancel(picks) && Array.isArray(picks) && picks.length > 0) {
        const confirmed = await p.confirm({
          message: `Remove ${(picks as string[]).join(", ")}?`,
        });
        if (!p.isCancel(confirmed) && confirmed) {
          const spin = p.spinner();
          const failures: OpResult[] = [];
          for (const id of picks as string[]) {
            spin.start(`Removing ${id}…`);
            const r = await tryOp(id, (x) => uninstallSkill.handle({ id: x }));
            spin.stop(r.ok ? `Removed ${id}` : `⚠️  ${id}: ${r.error}`);
            if (!r.ok) failures.push(r);
          }
          if (failures.length > 0) {
            p.log.error(`${failures.length} removal(s) failed; the rest were removed.`);
          }
          health = await runHealthCheck();
        }
      }
      continue;
    }
  }
}

