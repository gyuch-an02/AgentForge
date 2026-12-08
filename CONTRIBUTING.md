# Contributing

## Where to start

New here? Pick a [**`good first issue`**](https://github.com/gyuch-an02/claude-omakase/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) — each is scoped to ~30 minutes with acceptance criteria. [`help wanted`](https://github.com/gyuch-an02/claude-omakase/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22) issues are larger. To claim one, comment on it so a maintainer can assign you (avoids two people doing the same work), then branch and open a PR with `Closes #<n>` in the body. First run? Start with [`docs/contributor-quickstart.md`](docs/contributor-quickstart.md) — clone to green CI in ~30 min.

## The five paths

There are five ways to contribute, in roughly increasing order of effort:

## 1. Write a `handpicked/` overlay

You audited a Claude skill and want to mark it `verified: true`, or you want to override an adapter's install metadata. Drop a JSON file under `handpicked/`. See `handpicked/README.md` for the schema.

PR template asks one thing: explain what you actually ran to verify. For `verified: true`, include the publisher check, the HTTPS `SKILL.md` URL check, and the target-path check from `handpicked/README.md`.

Not ready to write the JSON yet? Open a **"Suggest a skill for the catalog"** issue (it carries the audit checklist) and either you or a maintainer can follow up with the `handpicked/` PR. This is the lowest-effort first contribution.

## 2. Write a new adapter

You know a source of Claude skills that we don't federate yet. Start with `npm run scaffold:adapter -- <source-name>`, then implement `export async function fetch(): Promise<Entry[]>`. See `src/adapters/README.md` for the full contract.

Each adapter PR should include:

- The adapter module.
- A unit test beside the adapter, e.g. `src/adapters/<source-name>.test.ts`, using a recorded fixture or normalizer input. No live network in tests.
- Registration in `src/adapters/index.ts` at the appropriate trust level.
- A snippet of the adapter build output in the PR description. Leave generated `catalog.json` changes out of the PR. CI publishes the catalog daily.

First-time adapter contributors should start with `docs/contributor-quickstart.md`; it is written for a 30-minute clone-to-green-CI run.

## 3. Add or refine a `profiles/*.json` role default

Role profiles help `recommend_skills` pick useful defaults for a user's work style. Add one JSON file per role or refine an existing one.

Each profile PR should include:

- `role`, `match`, and `recommend`.
- `evidence` entries that justify the match terms with short source notes.
- Recommendations that point at catalog ids that exist or are expected to exist after the same PR.

## 4. Improve `skills/omakase-chef/SKILL.md`

This is the file that shapes Claude's proactive behavior. Concrete examples beat abstract rules — if you can show Claude *exactly* the kind of trigger you want to add, the chef gets better at the same time.

`skills/omakase-chef/README.md` has the editing notes.

## 5. Improve the MCP server itself

Tools, types, install pipeline, catalog cache. Standard TypeScript contribution. Ground rules:

- **Skill file writes go through `installer/code-skills.ts`.** It is the only module that creates files under `~/.claude/skills/<id>/`. Add tests when extending.
- **No silent installs.** `install_skill` and `propose_new_skill` are the only tools that write user-visible state; their description must signal "ask first" so Claude does. Don't add new write paths without the same protection.
- **Adapters never run install commands.** They are pure metadata producers.
- **Don't add a network call without a reason.** Today the only outbound paths are (a) catalog refresh and (b) skill file download during approved installs. New endpoints need an issue first.
- **TS types follow `src/types.ts`.** There is one source of truth for the catalog Entry shape.

## Local loop

```bash
npm install
npm run lint
npm run typecheck
npm run build
npm test
npm run build:catalog
```

CI runs the same on every PR. Don't skip `npm run typecheck`: `npm test` runs through tsx, which strips types without checking them, and the repo has `noUncheckedIndexedAccess` on (so `match[1]` is `string | undefined`).

Notes from the first contributor timing pass:

- Create a branch before making issue-specific edits, e.g. `git switch -c changwook/<issue-slug>`.
- Keep one issue per PR. If you discover a blocker, open or use a separate blocker PR instead of mixing scopes.
- Adapter tests live beside adapter code in `src/adapters/*.test.ts`; do not use `__tests__/`.
- `npm run build:catalog` may log adapter warnings in restricted or schema-drift environments. The important questions are whether the command exits successfully and whether the intended catalog diff is expected.

## PR flow

Use GitHub's closing keywords in the PR body, not in local-only notes:

- `Closes #123` when the PR fully satisfies the issue acceptance criteria.
- `Refs #123` when the PR is partial or preparatory.
- Do not manually close an issue before the PR merges. Let GitHub auto-close it on merge when possible.

Before opening a PR, include:

- What changed.
- Why it is safe.
- Which checks you ran.
- Any known warnings or follow-up work.

Adapter PRs that are small, mechanical, and covered by green CI may be labeled
`adapter` to opt into the repository auto-merge workflow. See
`docs/automation.md` for the exact guardrails and rollback verification command.

## Style

- Prettier defaults for TS. Tabs are fine, spaces are fine — Prettier picks for you.
- Imperative commit subject ≤ 72 chars. Reference the affected module in the prefix, e.g. `adapters/handpicked:` or `installer:` or `chef:`.

## Reporting security issues

Don't open a public issue. See `SECURITY.md`.
