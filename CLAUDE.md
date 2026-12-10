# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

`claude-omakase` is a **Skill Suggester MCP server**: it federates a catalog of
Claude skills/MCP servers from external sources, then exposes tools that let
Claude proactively recommend and install them. Ships with a bundled
`omakase-chef` skill (the *behavior*) alongside the server (the *registry +
executor*).

## Commands

```bash
npm install
npm run lint        # eslint src scripts hooks
npm run typecheck   # tsc --noEmit
npm run build       # tsc → dist/
npm test            # node --test over src/**/*.test.ts, scripts/*.test.mjs, hooks/*.test.mjs
```

Run a single test file (tests are `node:test`, run through `tsx`):

```bash
node --test --import tsx --test-reporter=spec src/tools/find-skill.test.ts
node --test --test-reporter=spec scripts/catalog-merge.test.mjs   # .mjs needs no tsx
```

Catalog + adapter workflow:

```bash
npm run build:catalog                       # run all adapters → catalog.json
npm run build:catalog -- --adapter handpicked,skillsmp    # subset
npm run build:catalog -- --allow-shrink     # accept a >30% drop (deliberate prune only)
node scripts/eval-suggest.mjs               # replay ~/.claude/history.jsonl through the suggest gate
npm run test:adapter -- --fail-on-error     # resolvability gate; writes adapter-smoke-report.json
npm run scaffold:adapter <name>             # new adapter from template
```

Web UI (optional catalog browser, not part of the MCP):

```bash
npm run web:install && npm run web:dev      # express API + vite UI (concurrently)
```

## Architecture (the big picture)

Two-phase: **federation in CI/build time → serving at runtime.** They do not
run together on the user's machine — the server reads a pre-built `catalog.json`,
it does not fetch upstream sources live. It DOES follow the published catalog:
`server.ts` defaults `CLAUDE_OMAKASE_CATALOG_URL` to the `catalog.json` on
the `catalog` branch (TTL-cached in `src/catalog/cache.ts`; `off` disables), so the daily
refresh reaches users without an npm release. The loader itself stays offline
unless that env is set — tests rely on it.

**Build time — `scripts/build-catalog.mjs` → `catalog.json`**
- `src/adapters/index.ts` is the registry. Each adapter (`handpicked`,
  `skills-sh`, `skillsmp`, `github-skills`) returns
  `Entry[]`. **Order matters**: `fetchAll` dedupes by `id`, first-listed adapter
  wins on collision, later adapters only *upgrade* omitted fields (tags etc.).
  Put trusted sources first.
- `handpicked/*.json` is a **safety overlay** (verified flags, blocklist,
  install-command overrides) — not the primary catalog. Do not hand-write
  catalog entries elsewhere; add an adapter or a `handpicked/` overlay.
- After federation `build-catalog.mjs` fills repo `stars`, then
  `dedupeEntries` (`scripts/catalog-merge.mjs`) collapses same-file and
  mirror-repo duplicates. `installs` (skills.sh) is the only **per-skill**
  popularity signal; `stars` is per-repo.
- The build defends itself: a run is a *sample*, so previous entries it did
  not return are kept until dead or unseen for a year (`retainPrevious`;
  `github-skills` is a rolling sample and only kept when it failed —
  `fetchAllDetailed` reports failures), a deduped entry keeps an
  already-published id, a >30% shrink is refused,
  and the daily workflow goes red *after* publishing what worked.
- The daily workflow **publishes to the orphan `catalog` branch** (one
  force-pushed commit: `catalog.json` + `catalog.prev.json`) after
  `scripts/catalog-contract.test.mjs` passes — no PR, nothing committed to
  `main`. It seeds its "previous" catalog from that branch, not from `main`.
- `catalog.json` on `main` is a **release-time snapshot** (offline fallback for
  the npm package, the plugin hooks, and the contract test in CI);
  `publish.yml` bundles the published catalog into the npm package.

**Runtime — `src/server.ts` (stdio MCP)**
- Registers ~10 tools: `find_skill`, `list_installed_skills`, `install_skill`,
  `recommend_skills`, `propose_new_skill`, `offer_skill`, `set_profile`,
  `uninstall_skill`, `update_skill`, `doctor_skills` (each in `src/tools/`).
- `src/catalog/` loads `catalog.json` + a TTL cache (`cache.ts`) and does the
  keyword/tag search (`search.ts`); `render.ts`/`sanitize.ts` shape output.
- `src/installer/code-skills.ts` writes skills to `~/.claude/skills/<id>/`.
  Install targets are validated relative paths — absolute / `..` rejected.
  Unverified GitHub entries are expanded to the skill's **whole directory** at
  install time (`resolveSkillFiles`, one git-trees call); verified entries
  install exactly their audited `skill_files`.
- **stdout is reserved strictly for the JSON-RPC stream.** `server.ts` rebinds
  `console.log/info/debug` to stderr at startup; any stray stdout write corrupts
  the protocol and the client reports "failed to connect". Never `console.log`
  to stdout in server-path code.

**Behavior layer (not code)**
- `skills/omakase-chef/SKILL.md` is the proactive logic Claude follows
  ("observe → pick one → serve → install on approval"). `hooks/*.mjs`
  (session-start, repetition detector, prompt suggester) nudge the chef.
- **Silence is the default.** The suggest hook's gate is `pickSuggestion` in
  `hooks/retrieval.mjs` (quality floor + "prompt names the skill or contains a
  whole synonym phrase") — deliberately stricter than `rank()`, which serves
  explicit `find_skill` searches. The nudge budget is per kind
  (`nudgeAllowed(session, kind)`/`recordNudge` in `hooks/_shared.mjs`):
  suggest 1 and repetition 1 per session, onboarding/prune share 1 "start"
  nudge, and `OMAKASE_NUDGES_PER_SESSION` caps the session total (default 3;
  0 = all off, keep that for bot profiles). No daily cap unless
  `OMAKASE_NUDGES_PER_DAY` is set. Loosening the gate or the budget needs replay
  numbers from `scripts/eval-suggest.mjs --table`. `OMAKASE_TRACE=1` turns on a
  local trace (`trace()` in `_shared.mjs`, `src/core/trace.ts`; prompt text is
  never stored) summarized by `scripts/trace-report.mjs`. The MCP never
  auto-installs — approval happens at the LLM layer.

**Plugin packaging (the repo is also a Claude Code plugin + marketplace)**
- `.claude-plugin/plugin.json` + `.claude-plugin/marketplace.json` make the repo
  installable via `/plugin marketplace add gyuch-an02/claude-omakase` →
  `/plugin install claude-omakase@omakase`. The plugin bundles the MCP server
  (`.mcp.json`, runs `npx -y claude-omakase@latest`), the chef skill
  (`skills/omakase-chef/`, the plugin default path), and the three hooks
  auto-registered via `hooks/hooks.json`.
- Plugin hooks read `${CLAUDE_PLUGIN_ROOT}/hooks/`, whose `../catalog.json`
  fallback resolves to the committed catalog — no cache seeding needed.
- `scripts/installer-contract.test.mjs` pins the seams: plugin.json version ==
  package.json version, hooks.json files exist, events/matcher parity with the
  manual snippet, chef skill path shared by both install channels.

## Conventions

- **Catalog entries are never trusted by eye.** Any LLM-generated `Entry`
  (a `handpicked/*.json`, adapter output, or `propose_new_skill` scaffold) must
  pass the three gates in [`docs/ai-protocol.md`](docs/ai-protocol.md):
  schema-valid (`src/types.ts`), install-resolvable (HTTP 200 / registry lookup),
  HTTPS-only source. `verified: true` reflects a **human audit**
  (`handpicked/README.md` checklist), not a green CI run — never flip it to pass
  a check.
- Adapter failures are non-fatal: `fetchAll` logs and skips a failing adapter so
  one bad source can't sink the build.
- ESM throughout (`"type": "module"`). Relative imports use `.js` extensions
  (TS source, compiled output) even though the files are `.ts`.

## Out of scope

GUI catalog browser as a product (the `web/` dir is a dev aid), hand-curated
catalog entries, multi-model support, auto-updates. See `docs/` for the v0.2 PRD.
