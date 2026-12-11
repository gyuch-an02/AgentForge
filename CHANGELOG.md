# Changelog

All notable changes to this project will be documented here.

Format: [Keep a Changelog](https://keepachangelog.com/en/1.0.0/)  
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html)

---

## [Unreleased]

### Fixed
- **Update detection works.** It compared `version` fields, and no catalog entry has one, so the TUI's Update menu always said "All skills are up to date" and 🔄 never appeared. `doctor_skills` now reports `update_available` when the catalog's install source for a skill differs from the one in its receipt (a new pinned commit, a moved file). The TUI's Update menu lists every Omakase-installed skill still in the catalog, flagged ones first, so a skill that tracks a branch can be re-downloaded too.

## [0.9.6] — 2026-12-10

### Changed
- **The nudge budget is per kind, and there is no daily cap by default.** Prompt suggestions and repetition hints each get 1 per session of their own (`OMAKASE_SUGGEST_PER_SESSION`, `OMAKASE_REPETITION_PER_SESSION`), and the session-start nudge (onboarding or prune) gets 1 that uses up neither. `OMAKASE_NUDGES_PER_SESSION` is now the ceiling over all kinds, default 3. Before, every hook shared one nudge per session under a 3-per-day cap: a weak suggestion (a `git diff` prompt drawing diff-intake) blocked the repetition hint later in the same session, a new user's onboarding blocked their first suggestion, and every session after the third on a busy day stayed silent. Replaying history with onboarding, the old default lost 22 of 62 suggestions; the new one keeps all 62 (`evals/judges/DESIGN.md` §14). `OMAKASE_NUDGES_PER_SESSION=0` still turns every nudge off; `=1` restores the old shared budget; `OMAKASE_NUDGES_PER_DAY=<n>` brings back a rolling 24 h cap. A blank value now counts as unset (it used to mean 0, i.e. never nudge). `nudges.json` keeps its format, so state from older versions reads as before. `node scripts/eval-suggest.mjs --table` compares the old and new budgets with onboarding replayed; `--table-day` compares per-session caps 1–3 with and without the day cap.
- **`find_skill` ranks with a character n-gram index instead of per-call keyword rules (`src/catalog/ngram.ts`, `src/catalog/search.ts`).** The index is built once when the server starts (it was rebuilt on every call) and needs no particle or ending table, so Korean inflections like "크롤링해서" match. On the 34-question set recall@3 goes 18 → 29 and recall@20 24 → 32, empty results 7 → 0, and a query takes about 3 ms instead of about 220 ms. Hooks stay word-level and strict.
- **Every catalog entry has a bilingual purpose line (`Entry.when`, EN/KO), weighted 0.4 in the index.** At weight 2, sentence endings in a query ("알아보려고") matched rare bigrams in the purpose prose and outranked entries whose search terms held the topic; at 0.4 the v1 MRR goes 0.758 → 0.787. Lines are cached by content hash in `scripts/when-cache.json` (all 5,435 entries). `npm run generate:when` only prints a cost estimate by default; `--run` makes paid model calls and is untested.
- **`find_skill` returns 15 one-line candidates (`id|description`, `✓` marks verified) and no longer repeats them in a second `rendered` field.** A default call is about 705 tokens instead of about 1,329.
- **`find_skill`, the chef skill and the session-start text ask Claude for core keywords in English and the user's language.** On the 46-pair false-positive contrast set, unrelated queries that put a wrong skill in the top 3 went 14 → 10 (26 better, 9 worse, p 0.006).

### Fixed
- **Wrong `search_terms` on docx and other skillsmp entries.** The adapter stored its own seed query as the entry's search terms; it no longer does, and the build strips seed-only terms (1,850 entries cleaned).

### Added
- **Opt-in local trace (`OMAKASE_TRACE=1`).** Hooks and the MCP server append one JSON line per hook run and per `find_skill` / `install_skill` / `offer_skill` / `recommend_skills` call to `omakase-state/trace.jsonl` (2 MB, one rotation). Each hook record names the branch it ended in and where the hook file was loaded from (plugin or manual copy). Prompt text is never stored, only its length and a hash. `node scripts/trace-report.mjs` summarizes it (calls and latency per path, branch counts, double registration, nudge → search → install).
- **Opt-in local query log (`CLAUDE_OMAKASE_QUERY_LOG=1`, `src/query-log.ts`).** Records each `find_skill` / `recommend_skills` query with its ranked results and each install that follows to `$CLAUDE_CONFIG_DIR/omakase-state/queries.jsonl` (rotated at 2 MB, never sent anywhere). `scripts/query-log.mjs` summarizes it and exports the real queries as label-ready cases for the contrast evals.
- **Evals.** `npm run eval:v1` replays the 34 questions and 300 inflection variants against `find_skill`. `evals/judges/` adds the false-positive contrast set (46 same-word query pairs, run in `npm test`), a six-plan index comparison with per-question sign tests, and the design notes behind each choice (`DESIGN.md`). `eslint` now covers `evals/`.

### Docs
- README states the product plainly up front and adds a research demo; documents the per-kind nudge budget, the trace and the query log.

## [0.9.5] — 2026-12-09

### Fixed
- **An explicit skill ask or a recurring manual workflow now comes before starter-pack onboarding.** The `SessionStart` onboarding told Claude to act "before other work", so a first session that opened with a concrete recurring task spent its one nudge on the starter-pack picker. `hooks/engine.mjs` and `skills/omakase-chef/SKILL.md` now state the precedence. The 4-case behavior suite went from 3/4 to 4/4 (`evals/README.md`).
- **Adapter auto-merge starts again.** GitHub blocks `pull_request_target` on public repositories by default (enforced 2026-12-02), so every run ended in `startup_failure`. The workflow now runs on `pull_request`; it only ever acted on same-repo branches.
- **`CODEOWNERS` and `CONTRIBUTING.md` point at `skills/omakase-chef/`.** The old `omakase-chef/` path matched nothing, so chef changes requested no lane owner.

### Changed
- **`UserPromptSubmit` hook is about 2.5× faster.** The hook reads a compact index cache (`catalog-hook-index.json`, ~0.9 MB, validated by the catalog's mtime and size) instead of parsing the 8 MB `catalog.json`, and pre-filters candidates before scoring. Median latency went from 309 ms to 123 ms; ranking output is unchanged.

### Added
- **`npm run health:catalog`.** Reports the searchable funnel, human-verified count, proactive eligibility, per-adapter counts and freshness, EN/KO enrichment coverage, and an optional live `--probe-sample N` installability check. The daily catalog refresh writes it to the run summary.
- **`npm run eval:retrieval`.** A bilingual (EN/KO) search and proactive-silence benchmark. Baseline: Top-3 19/20, silence 9/10.
- **`npm run bench:hooks`.** Measures hook latency.
- **CI builds `web/` on pull requests that change it.**

### Docs
- README explains how to confirm a plugin install with `doctor_skills` and `/hooks`. `CONTRIBUTING.md` no longer asks adapter PRs to commit `catalog.json`.

## [0.9.4] — 2026-12-08

### Fixed
- **Clearing unused skills no longer waits for a complete starter pack.** The session-start prune check (a skill Omakase installed, unused for 30+ days) only ran once every starter-pack staple was installed, so anyone who skipped a staple was never offered it. It now runs first; a brand-new user has no such installs, so onboarding still comes first for them.
- **Clearing never mistakes "untracked" for "unused".** Skill usage is only recorded where the hooks run, and only since 0.9.0, yet idle time was counted from the install date: a skill used daily until 0.9.0 looked unused since install, and on hosts without hooks every old install did. Idle time now counts from when usage recording began, nothing is offered when there is no usage record at all, and nothing is offered when the catalog shows no starter pack (staples could not be told apart).
- **A staple marked "never recommend" counts as done.** The session-start hook treated it as missing and kept nudging toward onboarding that `recommend_skills` (which already excludes it) had nothing to show for.

### Docs
- README leads with the omakase-chef analogy: a "chef does / Omakase does / what runs it" table, a new *Clearing the plates* walkthrough, and a *Manage your skills* section that spells out the prune rules, `unmanaged` skills and `doctor_skills` statuses. Removed the stale "What Claude does for you" table (its `pr-summarizer` example does not exist) and corrected the tool, hook and TUI descriptions.

## [0.9.3] — 2026-12-08

### Fixed
- **Starter-pack picker reports install failures and warnings accurately (`src/tools/recommend.ts`).** Separates `installed` from `failed`, returns `mode: "install-failed"` when every selected skill fails instead of claiming installs succeeded, and preserves per-skill `warning` and `setup_hints` in `next_step`.
- **All `verified` entries are pinned to immutable 40-char commit SHAs with audit records.** Pinned `handpicked/jupyter-notebook.json` and the four starter-pack overlays to verified commit SHAs, added `audit` blocks to all starter packs, and tightened `scripts/catalog-contract.test.mjs` to enforce SHA pinning, `audit` metadata, and exact `skill_files` parity.
- **Approval disclosure & cumulative download size cap (`src/tools/offer.ts`, `src/installer/code-skills.ts`).** `offer_skill` now discloses trust status (`human-verified` / `official-source` / `community (unverified)`), source URL, and install scope (single file vs whole-directory mirror) in both interactive pickers and text fallbacks. `code-skills.ts` enforces the 10 MiB total cap across actual downloaded bytes, not just tree metadata.
- **Local web server hardened (`src/web-server.ts`).** Restricts CORS to loopback origins (`localhost`/`127.0.0.1`/`[::1]` or `OMAKASE_WEB_ORIGINS`), rejects cross-origin and non-JSON mutating requests (403/415), and validates `POST /api/profile` with `setProfileInput.strict()` (400 on invalid payloads).
- **Plugin–MCP server version pinning & release tarball smoke gate.** `.mcp.json` pins `claude-omakase@<version>` (enforced by `scripts/installer-contract.test.mjs`), `package.json` removes unbuilt `web/dist` and aligns `engines.node` to `>=20.12`, and `.github/workflows/publish.yml` runs full tests plus a clean-directory `npm pack` tarball handshake smoke test before publishing.
- **Installer & governance alignment.** `src/cli/install.ts` and `install.sh` enforce Node `20.12+` and honor `CLAUDE_CONFIG_DIR` (`install.sh` now downloads into a staging directory before swapping atomically). `.github/workflows/adapter-auto-merge.yml` verifies all changed files stay strictly under `src/adapters/*`. Updated `README.md` (host support matrix + complete privacy/outbound disclosure), `SECURITY.md`, `docs/contributor-quickstart.md`, and `.github/PULL_REQUEST_TEMPLATE.md`.

## [0.9.2] — 2026-12-08

### Fixed
- **First-time `recommend_skills` now honors an explicit `context`.** When a first-time user asks for a concrete task, `recommend_skills` searches the catalog (`profile-search`) instead of forcing the starter pack; starter-pack onboarding fires only when `context` is omitted or blank.
- **Stopwords `keep` and `weekly` no longer hijack search.** Added both to `STOPWORDS` and `PROACTIVE_IGNORE` (verified zero regression on 385-session `eval-suggest` replay: `59 → 59` nudges, `1.48%`), preventing conversational prompts like *"I keep doing X weekly"* from pulling in Google Keep (`gws-keep`) or weekly-digest skills.
- **Symlinked skills and `CLAUDE_CONFIG_DIR` are now respected everywhere.** `list_installed_skills` and `doctor_skills` follow directory symlinks (`npx skills add`, etc.) via `statSync`, and both `src/paths.ts` and `hooks/_shared.mjs` honor `CLAUDE_CONFIG_DIR` for skills, hook state, and plugin discovery.
- **TUI surfaces install and update warnings.** `tryOp` now preserves `warning` and `setup_hints` so `runTui` prints safety notes and prerequisite setup commands instead of hiding them.
- **`propose_new_skill` checks sampling before popping the concept form and lints drafts before writing.** Hosts without `sampling` fail fast without asking the user to fill out the form first, and generated/`draft_body` drafts run through `lintFiles()` before touching disk. Also closed a trailing-backtick boundary gap in `RM_RF_HOME_OR_ROOT_RE` (inline markdown `` `rm -rf /` ``).
- **Near-duplicate catalog dedupe.** `dedupeEntries` adds a conservative 3rd pass (punctuation-normalized description + Jaccard ≥ 0.85 over ≥ 8 tokens within the same skill name) to collapse mirror/fork copies.
- **Small fixes:** `doctor_skills` and `list_installed_skills` now validate inputs via `.parse(args)` in `src/server.ts`; `src/catalog/cache.ts` caches the parsed & sanitized catalog in memory keyed by `(path, mtimeMs, size)`; `SessionStart` onboarding now counts against the shared nudge budget (`nudgeAllowed` / `recordNudge`), and its first-session instruction now says to save the work-type answer with `set_profile` and call `recommend_skills` with no context (passing it as context would skip the starter pack).

### Added
- **Targeted re-enrichment (`--ids` / `enrich_ids`).** `scripts/enrich-catalog.mjs` accepts `--ids id1,id2` to force re-enrichment of specific catalog entries (e.g. `anthropics-skills-pptx,anthropics-skills-xlsx`), exposed as a `workflow_dispatch` `enrich_ids` input in `.github/workflows/catalog-refresh.yml`.

## [0.9.1] — 2026-12-07

### Fixed
- **Catalog: mirror ids no longer point at another repo's code.** Content dedupe kept a previously published id even when the surviving copy lived in a different repo, so `eigent-ai-…-pdf` installed Anthropic's pdf skill and `figma-mcp-server-guide-…` ids fetched from opencode. Ids are now only carried over within the same repo, and a mirror's stars are no longer copied onto the original. Takes effect on the next catalog refresh.
- **Catalog: 327 entries had a description of `|` or `>`.** Frontmatter block scalars (`description: |`) are now read properly (adapters and `propose_new_skill` validation).
- **Catalog: blocked repos.** `scripts/blocked-repos.json` drops leaked vendor prompts (`asgeirtj/system_prompts_leaks`, 58 entries) and scanner test fixtures (`snyk/agent-scan/tests`, `cisco-ai-defense/skill-scanner/evals`) at build time.
- **Runtime catalog guard.** A remote catalog that is empty, gutted (< half the bundled size) or contains non-entry items no longer gets cached and served for 6 hours (one `null` entry crashed every catalog tool). After a failed remote fetch the bundled fallback is cached already-expired, so the remote is retried on the next call.
- **Repetition / usage-tracking hook was a no-op behind a symlinked plugin path** (e.g. `CLAUDE_CONFIG_DIR/plugins` → `~/.claude/plugins`): its entrypoint check compared a resolved path to an unresolved one. With no Skill/Read usage recorded, the prune check could offer to uninstall skills used daily. Now compares real paths.
- Bare interpreter runs (`node dist/server.js`, `python run.py`) no longer count as a recurring task.
- Hooks exit quietly on a `null` payload instead of crashing.
- README: manual hooks snippet now includes `Skill|Read` (pinned by a contract test), the manual install uses `@latest`, and the nudge promise is worded accurately.
- **Safety linter gaps.** A single NUL byte made a script "binary" and skipped linting entirely; `rm -rf ~` / `"$HOME"` / `--no-preserve-root`, `curl … | sudo bash`, `| python3`/`node`, `bash <(curl …)` and `sh -c "$(curl …)"` were not caught; and one defensive word ("prevent", "never") in SKILL.md prose dropped even critical findings like a `/dev/tcp` reverse shell. All files are now linted (NULs stripped), the patterns are widened, and defensive prose only downgrades a finding to a warning.
- **`npm test` skipped top-level test files.** The unquoted `src/**/*.test.ts` glob only matched one directory deep, so `src/safety.test.ts` and `src/prerequisites.test.ts` never ran in CI. Running them exposed a real bug: the `## Prerequisites` section parser stopped at the heading line, so requirements listed there were never detected. Both fixed.
- **Search priors no longer outvote relevance.** `find_skill`/`recommend_skills` added +25 for verified and up to +14 for popularity, more than a typical relevance gap: 7 of 11 "write …" queries returned `write-a-skill` (matched on "write" alone), and popular-but-wrong skills beat better matches. Priors are now +10 verified / +4 official / ≤+7 popularity; top-1 on ~40 hand-judged queries went 28 → 32.
- **`uninstall_skill` no longer deletes skills Omakase did not install.** A skill with no install receipt (hand-written, copied, or from another installer) is refused unless `force: true` is passed after the user confirms; there is no backup. The TUI's Remove list only shows Omakase installs.
- **`doctor_skills` stops calling the user's own skills broken.** Skills without a receipt are reported as `unmanaged` (counted separately, not as issues), and a directory with neither `SKILL.md` nor a receipt (e.g. Claude's `synced` container) is skipped. `broken` now means a missing/empty `SKILL.md`.
- **`update_skill` no longer overwrites the user's own skill or silently installs a new one.** It now requires an Omakase receipt and refreshes it after updating.
- **`propose_new_skill` never overwrites an existing skill**: it refuses a slug that already has a `SKILL.md`.
- **`uninstall_skill` refuses `omakase-chef`** (remove the plugin/package instead).
- **MCP tool schemas keep descriptions on optional fields.** `install_skill.force` ("only after explicit user approval") and every other optional field lost its description in `tools/list`, so the model never saw those instructions.

## [0.9.0] — 2026-12-07

### Added
- **Prerequisite Doctor (`src/prerequisites.ts`).** Automatically extracts CLI binary (`bin:<name>`) and environment variable (`env:<NAME>`) requirements from `entry.requirements`, `SKILL.md` frontmatter (block lists, inline arrays, nested `requires: { bins, env }`), and `## Prerequisites` / `## Requirements` sections while ignoring prose false positives, optional lines, and placeholder env vars. `install_skill` stays non-blocking and surfaces `missing_requirements` + actionable `setup_hints`; `doctor_skills` distinguishes `healthy`, `needs_setup`, and `broken` installs.
- **Context-Aware Safety Guardrail Linter (`src/safety.ts`).** Scans every non-binary downloaded skill file during staged installation before committing to disk. Aborts and discards staging on critical threats (fork bombs, `/dev/tcp` reverse shells, `rm -rf /`, obfuscated `base64 -d | sh` / `eval "$(curl ...)"`, bulk/sink credential exfiltration, and `curl | bash` in scripts/shebang files) while allowing legitimate authenticated API headers (`Authorization: Bearer ...`) and flagging `curl | bash` setup instructions in `SKILL.md` as reviewable warnings. `update_skill` propagates safety/mirror warnings too.
- **Skill Pruning & Real Usage Tracking.** Tracks skill usage accurately across both explicit prompts (word-boundary matching + slash commands) and `PostToolUse` `Skill`/`Read` events (capturing natural-language auto-triggered skills). When the starter pack is complete, `SessionStart` gently suggests uninstalling skills inactive for 30+ days within the shared nudge budget (excluding starter-pack staples and orphan receipts, with a 30-day per-skill cooldown). `uninstall_skill` cleans up usage/prune state.
- **Two-Pass Dynamic Quality Threshold & Repetition Wiring (`hooks/retrieval.mjs`).** Evaluates the standard quality pool (`1000` installs / `200` stars) first to preserve precision and `rareLimit`, then falls back to a relaxed long-tail pool (`100` installs / `50` stars, floored at `50` / `20`) only on a distinctive multi-word synonym phrase or when `PostToolUse` recently detected a recurring workflow (`hasRecentRepetition`). Skips `!` shell pass-through prompts alongside `/` slash commands.
- **Unified Cross-Agent Hook Engine & MCP Prompts/Instructions (`hooks/engine.mjs`, `src/core/hooks.ts`, `src/server.ts`).** Consolidates `SessionStart` and `UserPromptSubmit` evaluation into a single zero-dep module shared by CLI hooks and MCP Prompts (`omakase_session_start`, `omakase_check_health`, `omakase_suggest`), and adds MCP `Server` `instructions` so hookless clients (Claude Desktop, Cursor, Gemini CLI) follow Omakase's proactive workflow automatically.
- Updated `skills/omakase-chef/SKILL.md`, `hooks/hooks.json`, `install.sh`, and `src/cli/install.ts` to cover `engine.mjs`, `Skill|Read` usage tracking, setup hints, safety notes, and prune checks.

## [0.8.1] — 2026-12-07

### Changed
- **The daily catalog is published to the `catalog` branch, not committed to `main`.** One force-pushed orphan commit holds `catalog.json` and the previous one (`catalog.prev.json`); the workflow gates on the catalog contract itself, so the refresh PR, its auto-merge and `CATALOG_PR_TOKEN` are gone. The server's default catalog URL and `install.sh` point at the branch. `catalog.json` on `main` stays as a release-time snapshot, and `publish.yml` bundles the published catalog into the npm package.
- Rollback is `gh workflow run catalog-refresh.yml -f rollback=true`; `scripts/verify-catalog-rollback.mjs` is removed.

## [0.8.0] — 2026-12-07

Driven by measuring real usage: on the maintainer's machine the suggest hook had nudged in **199 of 200 sessions (1,442 nudges) with zero resulting installs**, and the catalog had been frozen since 2026-06-10 behind a green daily workflow.

### Fixed
- **Proactive suggestions are now rare and earned.** The `UserPromptSubmit` hook used "relevance score ≥ 5", which a single rare token cleared (the Korean filler "이게" inside one skill's synonym list scored 22). It now requires a quality floor (human-verified, or ≥1000 skills.sh installs in a ≥200-star repo) **and** that the prompt names the skill or contains a whole multi-word synonym phrase. URLs and text past 800 chars are ignored; slash commands are skipped.
- **One nudge budget for all hooks: 1 per session, 3 per day** (`nudges.json`). The repetition and suggest hooks previously paced themselves independently. A skill shown once is not shown again for 30 days.
- **Installed skills are no longer re-offered.** Detection used `Dirent.isDirectory()`, which is false for symlinks — how `npx skills add` and friends install. It now counts symlinks, matches by skill name as well as catalog id, and includes skills bundled in installed plugins.
- **Session-start hook is silent once the starter pack is complete** instead of costing a tool call every day.
- **Catalog refresh was silently dead.** skillsmp lowered its max page size 100→50 (every request: HTTP 400) and GitHub code search died on a 429; the workflow stayed green and proposed shrinking the catalog 3,660→8. The page size is fixed; code search paces itself and retries; skillsmp stops after 3 consecutive 429s and caps anonymous runs.
- **Installs deliver the whole skill.** Every federated entry installed `SKILL.md` only, though ~2 in 3 sampled skills ship scripts/references beside it. `install_skill` now mirrors the skill's directory (one GitHub git-trees call at install time; ≤80 files / 10 MiB; exec bits kept; symlinks/submodules skipped; nothing executed). Verified entries still install exactly their audited files. A listing failure falls back to `SKILL.md` with an explicit `warning`.

### Added
- **`skills-sh` adapter** — the skills.sh install leaderboard, the first per-skill popularity signal (`Entry.installs`). `find_skill` uses it as a ranking prior.
- **Build-time dedupe + star fill.** Same-file and mirror-repo duplicates collapse (59% of entries shared a name); entries without stars get repo stars via batched GraphQL.
- **Self-defending build:** a run is treated as a sample — previous entries it did not return are kept until their URL dies or they go unseen for a year (two healthy runs otherwise churned ~95% of entries and their enrichment), so a failed adapter loses nothing. Deduped entries keep an already-published id. A >30% shrink is refused (`--allow-shrink` to override); failed adapter names are reported and turn the job red after publishing.
- **Self-merging refresh:** the workflow dispatches CI on its own branch (bot PRs don't trigger `pull_request`) and enables auto-merge, gated by the new offline `scripts/catalog-contract.test.mjs` (schema, HTTPS, safe targets, minimum size, `verified` ≡ `handpicked/`).
- **Dependabot auto-merge** for non-major updates.
- `scripts/eval-suggest.mjs` — replay your own prompt history through the suggest gate, locally.

### Changed
- **New skills reach users without a reinstall.** The server now follows the `catalog.json` committed on `main` (one cached GET per 6 h; `CLAUDE_OMAKASE_CATALOG_URL=off` opts out), and the plugin / printed MCP config run `claude-omakase@latest`. Previously the catalog only changed with an npm release that `npx` might never re-resolve. The cache TTL is now checked before the remote, so a configured remote is no longer fetched on every tool call.
- **README: a paste-into-Claude install prompt.** It runs the same two `claude plugin` commands as the plugin install, shown before they run.
- **The `--probe` step only prunes entries whose files are gone (404/410).** A 429, 5xx or network error used to count as dead: the 2026-12-06 refresh pruned 58 live microsoft/vscode skills because raw.githubusercontent.com rate-limited the burst.
- **The daily refresh runs at 00:13 UTC, right after skillsmp's quota resets.** The authenticated quota is 50 requests/day (read from the API's `x-ratelimit-daily-*` headers; the workflow assumed 500), so the run now spends 48 requests at one page per seed and the adapter rotates its seed list by UTC day to cover every seed over a few days.
- **Search synonyms are generated in CI.** `enrich-catalog` gained a Claude provider (`ANTHROPIC_API_KEY`, `claude-haiku-5-5`) and the daily refresh enriches new entries (most-installed first, capped per run) when that repo secret is set. The OpenAI-compatible path for local LLMs is unchanged. The chef skill now searches with English keywords so entries not yet enriched are still found from non-English requests.
- Removed `docs/ai-log.md` (a requirement of the hackathon this project started in).
- Catalog refresh PRs no longer wait for human review (see `docs/TRUST.md` → "Catalog refresh PRs" for why that is acceptable and what still is not automated).
- `suggest.json` state shape changed (`{ seen }`); the old shape is ignored. `OMAKASE_SUGGEST_THRESHOLD` / `OMAKASE_SUGGEST_COOLDOWN` / `OMAKASE_SUGGEST_MAX_SESSIONS` are gone — see README for the new tunables.

## [0.7.4] — 2026-06-15

### Fixed (signal quality — from real-world user feedback)
- **Trigger extraction no longer mistakes shell fragments for tasks (root cause).** The repetition detector split commands on `;` `|` `&&` *without respecting quotes*, so words inside a quoted body leaked out as fake "task signatures": `python -c "...; system call"` became a recurring `system` workflow, `node -e "const ..."` became `const`. Quoted bodies are now blanked before splitting, and interpreters running inline code (`node -e`, `python -c`, `bash -c`, `psql -c`, `ssh "…"`) are dropped entirely — an ad-hoc inline script is never a repeatable task worth a skill. This was the source of most false nudges.
- **Matching ignores meaningless tokens.** Pure-number/number-ish tokens (`06`, `00`, `2024`) and a set of over-generic tech words (`system`, `data`, `server`, `script`, …) were matching skill-id segments (e.g. `csv-to-sif-06-00`, `data-visualization-system`) and burying the genuinely relevant skill at score 0. Tokens now require a letter and skip the generic set, on both the query and the document-frequency side. Shared by the hook and the MCP `find_skill`/`recommend_skills`.
- **Hooks no longer try to hijack the agent loop.** The injected PostToolUse context was imperative ("call `omakase.find_skill`, pick the best, propose, ask") — firing mid-task on noise. It is now a quiet, explicitly *ignorable* hint: judge first, default to staying silent and continuing the user's task, and never run a tool or interrupt just to act on it.

### Added
- `hooks/omakase-repetition.test.mjs` regression tests for the above: quote-aware segmentation, inline-eval rejection, clean signatures for real commands, and the non-imperative note framing. `signatures`/`stripQuotedBodies`/`buildNote` are now exported (the hook still self-runs only as the entrypoint).

## [0.7.3] — 2026-06-11

### Added
- **Claude Code plugin packaging.** The repo is now installable as a plugin (and hosts its own marketplace): `/plugin marketplace add gyuch-an02/claude-omakase` → `/plugin install claude-omakase@omakase`. One command bundles the MCP server (`.mcp.json` → `npx -y claude-omakase`), the omakase-chef skill, and all three proactive hooks **auto-registered** via `hooks/hooks.json` — no `settings.json` editing, no separate installer. Plugin hooks resolve the committed `catalog.json` via their bundled-path fallback, so no cache seeding is needed on this channel.
- **Plugin contract tests** in `scripts/installer-contract.test.mjs`: plugin.json version stays in sync with package.json, hooks.json references only existing files and mirrors the manual snippet's events/matcher, the chef skill path is shared by both install channels, marketplace.json points at the repo root.

### Changed
- **`omakase-chef/` moved to `skills/omakase-chef/`** — the plugin default skills path. Both installers (`install.sh` raw URL, `claude-omakase-install` package-relative copy) now source from the new location; the install destination (`~/.claude/skills/omakase-chef/`) is unchanged.
- README: plugin install is the recommended path; the manual path is kept for Claude Desktop / other MCP hosts, with a warning not to combine both (double hook registration).

## [0.7.2] — 2026-06-11

### Fixed
- **The proactive suggest hook honors "never recommend again".** `offer_skill`'s permanent declines (`declined.json`) were excluded by `find_skill`/`recommend_skills` but NOT by the `UserPromptSubmit` hook — a declined skill kept being re-suggested once per session on every matching prompt. The hook now reads the decline list (`$XDG_DATA_HOME/claude-omakase/declined.json`) and skips those ids.
- **Catalog refresh no longer wipes LLM enrichment.** `enrich-catalog.mjs` writes `search_terms` into catalog.json, but adapters never emit that field — so every full `build:catalog` (including the daily CI refresh) silently dropped all enrichment. `build-catalog.mjs` now carries `search_terms` forward from the previous catalog by id (a refreshed entry with its own terms still wins).
- **`doctor_skills` flags empty SKILL.md files.** A zero-byte `SKILL.md` (truncated download, interrupted write) counted as healthy even though Claude Code ignores it. Doctor now reports `skill_md_empty` and excludes such skills from the healthy count; the TUI shows `✗ empty`.

### Added
- **TUI: install from catalog.** `claude-omakase tui` gains an "Install skill(s) from catalog (search)" action — keyword search through the same ranking as `find_skill` (declined skills excluded), multi-select, per-skill failure isolation. The TUI now covers the full lifecycle (install/update/remove/health) instead of only the second half.

## [0.7.1] — 2026-06-11

### Fixed
- **Installed hooks actually run.** Both installers (`install.sh` and `claude-omakase-install`) copied the three hook entry points to `~/.claude/hooks/omakase/` but not `_shared.mjs`/`retrieval.mjs`, which all three import — every installed hook died with `ERR_MODULE_NOT_FOUND`. Both installers now ship the two modules alongside the hooks.
- **Installed hooks can see a catalog.** From `~/.claude/hooks/omakase/`, the hooks' bundled-catalog fallback (`../catalog.json`) doesn't exist, and the XDG cache copy was only written after a remote/live fetch — so the suggest hook and the repetition hook's catalog gate silently no-oped on a fresh install. Now: both installers seed `~/.cache/claude-omakase/catalog.json`, and the server refreshes that cache copy whenever it serves from the bundled catalog.
- **Picker failures in `offer_skill` / `propose_new_skill` no longer abort the tool.** Both called `elicitInput()` unguarded; a client that advertises elicitation but errors/times out (e.g. headless session) turned the whole call into an opaque error. `offer_skill` now returns a loud `picker-error` mode with a text fallback (matching `recommend_skills`); `propose_new_skill` treats the concept-edit form as optional and proceeds with the proposed concept, reporting `concept_form_error`.
- **Partial catalog rebuilds can't emit duplicate ids.** `mergeSelectedAdapters` concatenated preserved + refreshed entries without dedupe, so an id owned by a non-selected adapter (e.g. handpicked) could appear twice after a selected adapter (e.g. skillsmp) started producing the same id. Preserved entries now win and each id appears once.
- **Daily catalog refresh uses the intended skillsmp budget.** `catalog-refresh.yml` declared `OMAKASE_SKILLSMP_MAX_REQUESTS`/`MAX_PAGES_PER_SEED` twice; YAML last-key-wins silently downgraded the authenticated budget from 450/6 to 180/2. Duplicate keys removed.
- **Handpicked entries are shape-validated.** A hand-edited `handpicked/*.json` missing `id`/`tags`/`install` used to pass `JSON.parse(...) as Entry` silently and crash downstream (`entry.tags.includes` in recommend). Invalid files are now skipped with a loud per-field reason.
- **skillsmp adapter hardened against untrusted response data.** A null/non-object hit or non-string `id`/`name`/`description`/`author`/`skillUrl` no longer throws mid-page (which aborted the whole adapter); path-like ids (`owner/repo/...`) are slugified so install dirs stay flat; an invalid `OMAKASE_SKILLSMP_*` env value now warns and falls back instead of silently fetching zero pages.
- **Atomic install receipts** — `install_skill` writes receipts via temp+rename like every other state file, so a crash mid-write can't leave a truncated receipt for `doctor`/`update` to choke on.
- **Dev web server binds loopback by default.** `web-server.ts` exposes unauthenticated install/uninstall endpoints and used to listen on all interfaces; it now binds `127.0.0.1` unless `OMAKASE_WEB_HOST` is set explicitly.

### Changed
- **Zero-entry adapters log loudly** during federation — an adapter that quietly returns `[]` (broken auth, changed API shape) looked identical to a healthy run while the daily refresh preserved stale entries forever.
- **`claude-omakase-install` hook snippet now registers the repetition hook for Edit/Write/MultiEdit/NotebookEdit too**, matching `install.sh` — the edit-tools signal (recurring doc updates) existed in the hook but the npm installer's snippet never wired it.
- **github-skills adapter logs skipped SKILL.md fetches** (404/403) instead of silently dropping the entry.
- **Lint ignores `web/dist/`** build artifacts.

### Added
- **AI-usage log back at `docs/ai-log.md`** — reverses the 0.5.0 removal below. The team submission guideline requires the AI-usage log to live in the product repo for review. Seeded as the merged/frozen log (sourced from the out-of-repo `ai_log/ai-log-frozen.md`), then kept current per PR via a **soft PR-template checklist item** — append a dated bullet entry when AI tools materially shaped the PR, skip otherwise. This is a reminder, **not** a CI gate: the `ai-log-check` workflow and the `CLAUDE.md` "Skill: ai-usage-log" section stay gone, so a missing entry never fails CI.

## [0.6.0] — 2026-06-04

### Added
- **GitHub SKILL.md search adapter** — federates community skills by searching GitHub code for `SKILL.md` files, deriving raw URLs and reading frontmatter for name/description/tags. Token-gated (`GITHUB_TOKEN`); scraped entries are always `verified: false`. Handles blob URLs whose branch names contain slashes via `repository.default_branch`.
- **IDE/editor preferences in the profile** — `set_profile` now accepts `ides` (e.g. `["Claude Code", "VS Code", "Cursor"]`) and `recommend_skills` folds them into ranking tokens.
- **Selected-adapter catalog builds** — `scripts/build-catalog.mjs` can build from a chosen subset of adapters for faster iteration.
- **Hero logo + restructured README header.**

### Fixed
- **Bundled `omakase-chef` no longer shows up as a user skill** — it was counted in `list_installed_skills` and flagged by `doctor_skills`/the TUI as an unhealthy, receipt-less, not-in-catalog skill. An `isInternalSkillId()` choke point now excludes it from install counts, the health dashboard, and recommendation install-state — so a fresh user reads "0 installed" (and still gets the full starter pack) rather than "1".
- **Atomic skill install** — files are staged in a temp dir and renamed into `~/.claude/skills/<id>/` only after every write succeeds; a failed download leaves no partial install, and a failed forced reinstall preserves the existing one. Orphan `.tmp-*` staging dirs are ignored by the lifecycle scans.
- **Atomic catalog cache write** — the cache is written through a same-dir temp file and renamed into place, so an interrupted write can't truncate `catalog.json`.
- **One failed skill no longer crashes the TUI batch** — update/remove operations are isolated per skill; a single failure is reported and the loop continues.
- **Long skill ids are truncated in the TUI** — a very long scraped id (e.g. `summarize-github-pull-request-…`) used to overflow its column and collide with the `SKILL.md`/`Receipt`/`Catalog` markers. Names are now clipped to the column width with an ellipsis.
- **Exact hyphenated skill-id matching** and **refined-zod tool-schema unwrapping** so tool inputs with `.refine()`/defaults expose correct JSON Schema.

### Changed
- **Repetition hook fires on tasks, not tooling.** `hooks/omakase-repetition.mjs` was over-eager: default threshold 2 plus a `SKIP` list that only covered shell builtins meant ordinary dev noise (`grep`, `cut`, `git status`, `npm run`, `gh pr`, …) tripped a "find a skill" nudge — recommending on nearly every run instead of when it mattered. Now: (1) default `OMAKASE_REPETITION_THRESHOLD` raised 2 → 3; (2) `SKIP` extended with primitive text/file/system tools; (3) a new `DENY_SIG` set drops VCS/build/pkg/infra plumbing subcommands (analysis-flavored ones like `git diff`/`blame`/`show` are kept — repeating those is a real "review this" signal); (4) a catalog gate stays silent when no catalog is available, since `find_skill` would return nothing. Added `hooks/omakase-repetition.test.mjs` covering SKIP, DENY_SIG, the kept-analysis case, composite workflows, the threshold, and the catalog gate.
- **`find_skill` description** aligned with the skill-only catalog.
- **Lint coverage** extended to `scripts/` and `hooks/`.

## [0.5.0] — 2026-06-03

### Added
- **Interactive TUI** — `npx claude-omakase tui` (alias `manage`) launches a `@clack/prompts` skill manager: a health dashboard per installed skill plus update/remove via checkboxes. `tui.ts` exports `runTui()`; the pure render helpers (`statusIcon`/`catalogCell`/`renderTable`) are now unit-tested.

### Fixed
- **Path traversal via catalog `entry.id`** — `code-skills.install/uninstall` fed `entry.id` into `join()`+`mkdir`/`rmSync` with no guard (while `uninstall_skill`'s input did). A scraped or remote-overridden entry with id `../x` could create or `rmSync` a directory outside `~/.claude/skills/`. Added `assertSafeId()` at the choke point, covering install + update.
- **Malformed catalog crashed the whole server** — a catalog that is valid JSON but lacks an `entries` array crashed `sanitizeCatalog` on `entries.map`, taking down every tool. Readers now validate shape and fall through; a bad remote throws (logged, not silently emptied).
- **`propose_new_skill` could write into the skills root** — a `task_description` with no ASCII alphanumerics produced an empty slug; now validated against the kebab-case pattern before writing.
- **Renderer didn't escape skill names** — a scraped name with `|` or a newline could break the rendered Markdown table/checklist; names are now clipped and pipe-escaped.
- **npx entrypoint detection** — the server now starts reliably when launched through the npx / global-install shim.

### Removed
- **`onboard_starter_pack` tool** — merged into `recommend_skills`. It duplicated the gap computation and split one concept ("set up the starter pack") across two tools that differed only by entry point (empty vs. partial install). `recommend_skills` with no context now drives the picker for both cases. The toolset drops from 11 to 10.
- **In-repo AI-usage log convention** — deleted `docs/ai-log.md`, the `ai-log-check` workflow, the `CLAUDE.md` "Skill: ai-usage-log" section, and the PR-template checklist item. That log was a hackathon-level meta concern that had leaked into the product repo (wrong place, wrong format); contributors no longer need to add a `docs/ai-log.md` entry per PR.

### Changed
- **`recommend_skills` now owns starter-pack onboarding end to end.** With no context it offers the full pack (no skills installed) or the missing staples (partial install), and on elicitation-capable clients it shows a real checkbox picker and installs the selection directly (`mode: "installed"` / `"declined"`). Non-picker paths are **loud, never silent**: a picker that errors or times out returns `mode: "picker-error"`, and a client without elicitation returns `picker: "unsupported"` — both carry the `rendered` checklist and a `next_step` that tells Claude to say *why* there's no picker before falling back to text.
- **Repetition hook rewrite** (`hooks/omakase-repetition.mjs`): now tracks signatures in one **cross-session** file with timestamps and a rolling window (default 14 days) instead of resetting per session; default threshold lowered 3 → 2; signature extraction drops heredoc bodies, shell keywords, and non-command fragments (no more `5.`/`##`/`done`/`)"` false positives). Tunable via `OMAKASE_REPETITION_THRESHOLD` and `OMAKASE_REPETITION_WINDOW_DAYS`.
- **Installer now ships the hooks.** `install.sh` and `claude-omakase-install` copy all proactive hooks to `~/.claude/hooks/omakase/` (a stable path) and print an opt-in `settings.json` snippet. They still never edit your Claude config. The `hooks/` directory is now included in the published npm package.

### Added
- **Session-start onboarding hook** — `hooks/omakase-session-start.mjs` (`SessionStart`): on a fresh session (`startup`/`clear`, not resume/compact) it injects a one-shot instruction telling Claude to run the omakase-chef *Session start* routine immediately, so new users are greeted with the starter pack instead of having to ask. Delegates all branching to `omakase.list_installed_skills`; fires at most once per `OMAKASE_SESSION_COOLDOWN_HOURS` (default 24, set `0` to greet every startup). Opt-in; register it yourself.
- `set_profile` MCP tool — saves user role, languages, and tools for better recommendations
- `uninstall_skill`, `update_skill`, `doctor_skills` lifecycle tools
- `recommend_skills` V2: filters already-installed skills, returns match scores/reasons
- Catalog health probing via `node scripts/build-catalog.mjs --probe`
- Issue templates: bug report, feature request
- PR template
- Dependabot config (weekly npm + Actions updates)
- Branch protection on `main` (CI required, 1 review)
- GitHub topics: mcp, claude, claude-code, skill, anthropic, model-context-protocol

---

## [0.4.1] — 2026-06-02

### Fixed
- **Reliable stdio in any environment.** The MCP server now routes `console.log`/`info`/`debug` to stderr at startup, so stdout is reserved strictly for the JSON-RPC stream. A stray stdout write from the server or any transitive dependency would corrupt the protocol and surface as "failed to connect" in a fresh `npx -y claude-omakase` registration. Added an end-to-end stdio handshake test (`src/e2e/server-handshake.test.ts`) that spawns the built server, runs `initialize` + `tools/list`, and asserts the full toolset plus pure-JSON stdout — the MCP contract a clean-env client depends on, which the handler unit tests never exercised.

---

## [0.4.0] — 2026-06-02

A suite of interactive flows built on **MCP elicitation** — the chat surface now drives real native dialogs instead of display-only Markdown.

### Added
- **Interactive starter-pack onboarding** — new `onboard_starter_pack` tool. On MCP clients that support **elicitation** (e.g. Claude Code), it shows a *real* native checkbox picker (one box per missing starter skill) and installs exactly what the user checks — no markdown, no text parsing. On clients without elicitation it returns a Markdown checklist (`mode: "markdown-fallback"`) to drive the old type-to-select flow. `omakase-chef/SKILL.md` first-session flow rewritten to call it. Resolves the limitation that the previous checklist was display-only markdown, not a selectable widget.
- **Interactive `offer_skill`** — offers one found skill with a native **Install / Not now / Never recommend** picker via elicitation; on clients without it, returns `mode: "ask"` (then call again with `decision`). "Never" is persisted to a local block list (`~/.local/share/claude-omakase/declined.json`) and excluded from both `find_skill` and `recommend_skills` thereafter.
- **`propose_new_skill` concept editing** — on elicitation-capable clients, before drafting it shows an editable form (skill id / what it does / triggers) so the user can tweak the concept first; `concept_edited` is reported in the response.

---

## [0.3.0] — 2026-06-01

### Added
- **Skill manager TUI** — `npx claude-omakase tui` (also `omakase tui`): an interactive terminal app to list installed skills, health-check them (missing SKILL.md / receipt / update available), update from the catalog, and remove them. Built on `@clack/prompts` (new runtime dependency). The `claude-omakase` binary now dispatches on a `tui`/`manage` subcommand; with no subcommand it still starts the stdio MCP server.
- **Pretty rendering for suggestions** — `recommend_skills` and `find_skill` now return a `rendered` field: a ready-to-show Markdown checklist (starter-pack onboarding) or table (search/profile results), so Claude shows a clean table/checklist in chat instead of improvising one.
- **Proactive suggestion hook** — `hooks/omakase-suggest.mjs` (`UserPromptSubmit`): matches each prompt against the catalog and suggests a fitting, not-yet-installed skill once per session (with a cooldown). Distinct from the repetition hook and from `propose_new_skill`. Opt-in; register it yourself.
- **`Suggest a skill for the catalog` issue template** + `ISSUE_TEMPLATE/config.yml` (quickstart + security contact links) to make the lowest-effort contribution path guided.

### Changed
- README: new **Use cases** section (5 end-to-end walkthroughs), **Manage your skills** (TUI) section, **Proactive hooks** section, and the lifecycle tools added to the MCP tools table.

---

## [0.2.4] — 2026-06-01

### Added
- **Lifecycle tools** (supersedes #67, rebased onto current `main`): `uninstall_skill` (idempotently removes `~/.claude/skills/<id>/` + receipt), `update_skill` (force-reinstalls from catalog `skill_files`), and `doctor_skills` (per-skill health report: SKILL.md present? receipt present? in catalog? version match?).
- `recommend_skills` profile-search results now carry `match_score` + `match_reasons` so the chef can explain why a pick fits.

### Note
- #67's original branch was built on a stale base and would have reverted the `packageVersion()` serverInfo fix and the test-import boot guard in `server.ts`, plus the starter-pack-gap / profile / checklist work in `recommend.ts`. Only the genuinely new pieces were salvaged onto current `main`; the regressions were dropped.

---

## [0.2.3] — 2026-06-01

### Changed
- **Starter-pack onboarding is now a checklist.** `recommend_skills` returns the full starter pack (mode `starter-pack`) and every missing staple (mode `starter-pack-gap`) with `present_as: "checklist"`, so first-time and returning users can select and install any subset at once. This is the one deliberate exception to omakase's "serve exactly one" rule — all other modes still return a single pick. `omakase-chef/SKILL.md` updated to match.

### Added
- **Deterministic repetition detector** (`hooks/omakase-repetition.mjs`) — opt-in `PostToolUse(Bash)` hook that counts repeated command signatures (single commands, plus multi-step chained/sequential workflows via n-gram detection) and nudges Claude to call `find_skill` once a workflow repeats 3×. Replaces the soft, model-judgment-only repetition trigger with a reliable one for demos. Not auto-wired by `install.sh` — register it manually.

---

## [0.2.0] — 2026-05-30

### Added
- **MCP sampling for `propose_new_skill`** — Claude writes a tailored SKILL.md from scratch using `sampling/createMessage` instead of a generic template
- **Starter pack** — `recommend_skills` returns 4 universally useful skills (grill-me, understand-anything, write-a-skill, quick-review) when no skills are installed
- **4 new catalog adapters** → catalog grows from 3 to 400+ entries:
  - `mcp-servers-repo` — Anthropic's [modelcontextprotocol/servers](https://github.com/modelcontextprotocol/servers)
  - `awesome-mcp` — community [awesome-mcp-servers](https://github.com/punkpeye/awesome-mcp-servers)
  - `skillsmp` fixed — nested `data.skills` response shape now handled correctly
- **True omakase UX** — omakase-chef SKILL.md rewritten: one recommendation per moment, not a menu; always shows trigger phrase after install
- **Automated publishing** via npm Trusted Publishing (GitHub Actions OIDC, `environment: npm`)
- CODE_OF_CONDUCT.md, badges (npm, CI, MIT), community health files

### Fixed
- `skillsmp` adapter: was always returning 0 entries due to response shape mismatch
- Template placeholder substitution in `propose_new_skill` (`{{slug}}` etc. now render correctly)
- `recommend_skills` default limit reduced to 1 (omakase = one course at a time)

### Changed
- `omakase-chef/SKILL.md` completely rewritten to enforce chef-picks-one philosophy

---

## [0.1.0] — 2026-05-27

### Added
- Initial npm publish
- 5 MCP tools: `find_skill`, `list_installed_skills`, `install_skill`, `recommend_skills`, `propose_new_skill`
- Federated catalog from `handpicked/` + `skillsmp` adapter
- `omakase-chef/SKILL.md` bundled skill — proactive pattern detection
- `install.sh` + `npx claude-omakase-install` installer
- TypeScript MCP server, stdio transport
- CI: lint, typecheck, tests, catalog-refresh workflow

[Unreleased]: https://github.com/gyuch-an02/claude-omakase/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/gyuch-an02/claude-omakase/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/gyuch-an02/claude-omakase/compare/v0.4.1...v0.5.0
[0.2.0]: https://github.com/gyuch-an02/claude-omakase/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/gyuch-an02/claude-omakase/releases/tag/v0.1.0
