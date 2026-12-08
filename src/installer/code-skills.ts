// Install/uninstall claude_code_skill (and, for now, claude_skill) entries by
// writing files into ~/.claude/skills/<id>/. Claude Code picks these up at the
// next launch.

import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { claudeCodeSkillsDir } from "../paths.js";
import type { Entry, SkillFile } from "../types.js";
import { lintFiles } from "../safety.js";

// Bound each skill-file download so a slow or hostile source can't hang the
// install or exhaust memory.
const DOWNLOAD_TIMEOUT_MS = 30_000;
const MAX_SKILL_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB per file
// Bounds for mirroring a whole skill directory (see resolveSkillFiles).
const MAX_DIR_FILES = 80;
const MAX_DIR_BYTES = 10 * 1024 * 1024;
const LIST_TIMEOUT_MS = 15_000;

const RAW_SKILL_MD =
  /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)\/SKILL\.md$/;

export interface ResolvedFiles {
  files: SkillFile[];
  /** Targets git marks executable (mode 100755). */
  executable: Set<string>;
  /** Set when the skill could NOT be mirrored completely — surface it to the user. */
  warning?: string;
}

// A skill is a DIRECTORY: SKILL.md routinely points at scripts/, references/,
// templates next to it. Federated catalog entries only know the SKILL.md URL, so
// installing just that file delivered a skill whose instructions reference files
// that aren't there (about two in three sampled skills had siblings).
//
// For such an entry we list the skill's directory at install time — ONE call to
// the GitHub git-trees API, which works unauthenticated — and mirror every file
// in it. Doing this at install rather than at catalog build keeps catalog.json
// small (it is parsed on every prompt by the hooks) and always matches upstream.
//
// Deliberately NOT expanded:
//   - verified entries: a human audited exactly the files listed; we never
//     silently install more than what was audited;
//   - entries that already list several files, or whose source isn't a GitHub
//     raw SKILL.md inside a subdirectory. A SKILL.md at the repo root would mean
//     mirroring the whole repository.
// Nothing downloaded is executed by Omakase. On any listing failure we fall back
// to SKILL.md alone and say so, rather than failing the install.
export function willMirrorDirectory(entry: Entry): boolean {
  const declared = entry.install.skill_files ?? [];
  const only = declared.length === 1 ? declared[0] : undefined;
  return !entry.verified && Boolean(only && only.target === "SKILL.md" && RAW_SKILL_MD.test(only.source));
}

export async function resolveSkillFiles(entry: Entry): Promise<ResolvedFiles> {
  const declared = entry.install.skill_files ?? [];
  const only = declared.length === 1 ? declared[0] : undefined;
  const m = only && only.target === "SKILL.md" ? RAW_SKILL_MD.exec(only.source) : null;
  if (entry.verified || !m) return { files: declared, executable: new Set() };

  const [, owner, repo, ref, dir] = m as unknown as [string, string, string, string, string];
  const fallback = (why: string): ResolvedFiles => ({
    files: declared,
    executable: new Set(),
    warning: `${why}; installed SKILL.md only — files it references may be missing. Source: https://github.com/${owner}/${repo}/tree/${ref}/${dir}`,
  });

  let tree: { path?: unknown; mode?: unknown; type?: unknown; size?: unknown }[];
  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "claude-omakase",
    };
    const token = process.env["GITHUB_TOKEN"] ?? process.env["GH_TOKEN"];
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const res = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(`${ref}:${dir}`)}?recursive=1`,
      { signal: AbortSignal.timeout(LIST_TIMEOUT_MS), headers }
    );
    if (!res.ok) return fallback(`could not list the skill's directory (HTTP ${res.status})`);
    const body = (await res.json()) as { tree?: unknown; truncated?: unknown };
    if (!Array.isArray(body.tree) || body.truncated === true) {
      return fallback("the skill's directory is too large to list");
    }
    tree = body.tree;
  } catch (e) {
    return fallback(`could not list the skill's directory (${(e as Error).message})`);
  }

  const files: SkillFile[] = [];
  const executable = new Set<string>();
  let bytes = 0;
  for (const node of tree) {
    // Regular files only: skip subtrees (their blobs are listed separately),
    // submodules ("commit") and symlinks (mode 120000).
    if (node.type !== "blob" || node.mode === "120000") continue;
    if (typeof node.path !== "string" || !isSafeRelative(node.path)) continue;
    bytes += typeof node.size === "number" ? node.size : 0;
    files.push({
      source: `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${dir}/${node.path}`
        .split("/")
        .map((seg, i) => (i < 3 ? seg : encodeURIComponent(seg)))
        .join("/"),
      target: node.path,
    });
    if (node.mode === "100755") executable.add(node.path);
  }
  if (!files.some((f) => f.target === "SKILL.md")) return fallback("the listing had no SKILL.md");
  if (files.length > MAX_DIR_FILES || bytes > MAX_DIR_BYTES) {
    return fallback(
      `the skill's directory is too large to mirror (${files.length} files, ${Math.round(bytes / 1024)} KiB)`
    );
  }
  return { files, executable };
}

export async function install(
  entry: Entry,
  options: { force?: boolean } = {}
): Promise<{ skillDir: string; files: number; warning?: string }> {
  assertSafeId(entry.id);
  const root = claudeCodeSkillsDir();
  const dest = join(root, entry.id);
  if (existsSync(dest)) {
    if (!options.force) {
      throw new Error(
        `skill "${entry.id}" already exists at ${dest}; pass force: true to replace it`
      );
    }
  }
  mkdirSync(root, { recursive: true });
  const stage = mkdtempSync(join(root, `.tmp-${safeTempPrefix(entry.id)}-`));

  try {
    if (!entry.install.skill_files || entry.install.skill_files.length === 0) {
      // Adapter didn't ship file URLs. Write a minimal SKILL.md stub so the
      // user knows where the skill landed and can replace it.
      const stub = `---
name: ${entry.id}
description: ${entry.description}
---

# ${entry.name}

This skill was registered by Claude Omakase but the catalog entry did not
include explicit \`install.skill_files\`. Replace this file with the real
SKILL.md content from the upstream source:

  ${entry.homepage ?? "(no homepage on record)"}

— source adapter: ${entry.source.adapter}
`;
      await writeFile(join(stage, "SKILL.md"), stub, "utf8");
      commitStage(stage, dest, Boolean(options.force));
      return { skillDir: dest, files: 1 };
    }

    const { files, executable, warning: initialWarning } = await resolveSkillFiles(entry);
    const downloadedForLint: { path: string; content: string; isExecutable: boolean }[] = [];
    let downloadedTotalBytes = 0;

    for (const file of files) {
      if (!isSafeRelative(file.target)) {
        throw new Error(`unsafe skill target path: ${file.target}`);
      }
      if (!file.source.startsWith("https://")) {
        throw new Error(`skill source must be https://: ${file.source}`);
      }
      const target = join(stage, file.target);
      mkdirSync(dirname(target), { recursive: true });
      const remaining = MAX_DIR_BYTES - downloadedTotalBytes;
      if (remaining <= 0) {
        throw new Error(`skill download too large (> ${MAX_DIR_BYTES} bytes total): ${file.source}`);
      }
      const buf = await downloadCapped(file.source, Math.min(MAX_SKILL_FILE_BYTES, remaining));
      downloadedTotalBytes += buf.byteLength;
      await writeFile(target, buf);
      const isExec = executable.has(file.target);
      if (isExec) chmodSync(target, 0o755);

      // Lint EVERY file (up to MAX_SKILL_FILE_BYTES), NULs stripped: skipping
      // "binary-looking" files let one \0 byte in a script hide curl|sh from
      // the linter. Real binaries just produce no matches.
      downloadedForLint.push({
        path: file.target,
        content: buf.toString("utf8").replace(/\0/g, ""),
        isExecutable: isExec,
      });
    }

    // Safety guardrail check
    const safetyResult = lintFiles(downloadedForLint);
    if (!safetyResult.safe) {
      const msgs = safetyResult.critical.map((c) => `${c.rule} (${c.file}:${c.line ?? 0}): ${c.message}`).join("; ");
      throw new Error(`Security guardrail rejected skill: ${msgs}`);
    }

    const warningParts = [
      initialWarning,
      ...safetyResult.warnings.map((w) => `Safety note (${w.file}): ${w.message}`),
    ].filter(Boolean);
    const combinedWarning = warningParts.length > 0 ? warningParts.join("; ") : undefined;

    commitStage(stage, dest, Boolean(options.force));
    return { skillDir: dest, files: files.length, ...(combinedWarning ? { warning: combinedWarning } : {}) };
  } catch (e) {
    rmSync(stage, { recursive: true, force: true });
    throw e;
  }
}

export function uninstall(id: string): void {
  assertSafeId(id);
  const dir = join(claudeCodeSkillsDir(), id);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}

// Download a skill file with a hard timeout and a size cap, so a hung endpoint
// can't stall the install and a hostile/huge body can't exhaust memory. Reads the
// body incrementally and aborts the moment it exceeds the cap.
async function downloadCapped(url: string, maxBytes = MAX_SKILL_FILE_BYTES): Promise<Buffer> {
  const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok) {
    throw new Error(`fetch ${url} failed: ${res.status}`);
  }
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`skill file too large (${declared} bytes > ${maxBytes}): ${url}`);
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new Error(`skill file too large (> ${maxBytes} bytes): ${url}`);
    }
    return buf;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`skill file too large (> ${maxBytes} bytes): ${url}`);
      }
      chunks.push(Buffer.from(value));
    }
  }
  return Buffer.concat(chunks);
}

// A skill id becomes a path segment under ~/.claude/skills/ and is fed to
// mkdir/rm. A scraped or remote-overridden catalog can carry a hostile id, so
// reject anything that could escape the skills root before it reaches the
// filesystem: absolute paths, backslashes, and any empty / "." / ".." path
// segment. The "." case is the dangerous one — join(root, ".") === root, so an
// id of "." would make uninstall(".") delete the ENTIRE skills directory.
// install-skill/update-skill don't validate the id themselves, so this is the
// single choke point.
// True when `id` is safe to use as a path under the skills root. Rejects
// absolute paths, backslashes, and any empty / "." / ".." segment. Exported so
// every destructive entry point (install, uninstall, and the uninstall_skill
// MCP tool) shares ONE definition instead of drifting copies — the "." case
// once slipped through a duplicate validator and could delete the whole root.
export function isSafeId(id: string): boolean {
  const segments = id.split("/");
  return (
    id.length > 0 &&
    !id.startsWith("/") &&
    !id.includes("\\") &&
    !segments.some((s) => s === "" || s === "." || s === "..")
  );
}

function assertSafeId(id: string): void {
  if (!isSafeId(id)) {
    throw new Error(`unsafe skill id: ${JSON.stringify(id)}`);
  }
}

function isSafeRelative(p: string): boolean {
  return (
    p.length > 0 &&
    !p.startsWith("/") &&
    !p.includes("\\") &&
    !p.split("/").includes("..")
  );
}

function commitStage(stage: string, dest: string, force: boolean): void {
  if (!force || !existsSync(dest)) {
    renameSync(stage, dest);
    return;
  }
  // Force-replace without a destructive window. The previous code did
  // `rmSync(dest); renameSync(stage, dest)`, which deletes the working install
  // BEFORE the new one is in place — if that rename then fails (permissions,
  // EXDEV, a crash in between) the user is left with no skill at all, defeating
  // the staged-install guarantee. Instead, move the old install aside first,
  // swap in the staged copy, then drop the backup; on failure, restore it. The
  // backup is dot-prefixed so the installed-skill listing ignores it.
  const backup = join(dirname(dest), `.bak-${basename(dest)}-${process.pid}-${Date.now()}`);
  renameSync(dest, backup);
  try {
    renameSync(stage, dest);
  } catch (e) {
    renameSync(backup, dest);
    throw e;
  }
  rmSync(backup, { recursive: true, force: true });
}

function safeTempPrefix(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 40) || "skill";
}

