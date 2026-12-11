<!-- ────────────────────────────  HERO  ──────────────────────────── -->

<p align="center">
  <img src="assets/banner.png" alt="Claude Omakase — The chef picks. You approve." width="720">
</p>

<p align="center">
  A Claude skill that <strong>curates your other skills</strong>.<br/>
  It notices when you repeat a task by hand, offers the one skill that fits,<br/>
  installs it once you approve, and offers to remove the skills you stop using.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/claude-omakase"><img src="https://img.shields.io/npm/v/claude-omakase.svg" alt="npm version"></a>
  <a href="https://github.com/gyuch-an02/claude-omakase/actions/workflows/ci.yml"><img src="https://github.com/gyuch-an02/claude-omakase/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/skills-daily_catalog-ff6b6b.svg" alt="Daily skill catalog">
  <img src="https://img.shields.io/badge/MCP-stdio-blueviolet.svg" alt="MCP stdio">
</p>

<p align="center">
  <a href="#install"><b>Install</b></a> ·
  <a href="#how-it-works"><b>How it works</b></a> ·
  <a href="#manage-your-skills"><b>Manage your skills</b></a> ·
  <a href="docs/TRUST.md"><b>Trust</b></a>
</p>

<!-- DEMO — uncomment once assets/demo.gif is recorded (kit: docs/demo/)
<p align="center">
  <img src="assets/demo.gif" alt="Claude notices a repeated task and offers the matching skill — the user just says yes." width="720">
</p>
-->

<!-- ──────────────────────────────────────────────────────────────── -->

## How it works

*An evening at the counter.*

*Omakase* means "I'll leave it to you": the chef chooses each course for you.
Claude Omakase gives Claude that job for skills. It is three small pieces: a
behavior skill (`omakase-chef`) that tells Claude how to act, an MCP server that
finds, installs and removes skills, and three hooks that notice when it's worth
speaking up.

| The chef… | What Omakase does | What runs it |
|---|---|---|
| **watches the counter** | Notices when you repeat the same task three times, or ask for something an established skill does. Silent by default: at most one unprompted nudge per session. | repetition + suggest hooks |
| **starts a new guest with a first course** | In a fresh setup, offers a four-skill starter pack as a checkbox picker. | session-start hook → `recommend_skills` |
| **serves one dish at a time** | Picks the single best match and offers just that one: *Install / Not now / Never recommend*. | `find_skill` → `offer_skill` |
| **waits for your nod** | Tells you first whether the skill is human-verified, from an official source, or community-made, and installs only after you say yes. | `offer_skill` → `install_skill` |
| **cooks off the menu** | When nothing in the catalog fits, drafts a new `SKILL.md` for your task. | `propose_new_skill` |
| **clears the plates you're done with** | Asks before removing a skill it installed that you haven't used in 30+ days. Never touches skills you wrote or got elsewhere. | session-start hook → `uninstall_skill` |
| **remembers the regular** | Keeps your role and tools, and never re-offers what you turned down for good. | `set_profile`, `offer_skill` |

Every step asks first. Nothing is installed or removed without your yes.

**Search that speaks your language.** `find_skill` ranks the catalog with a **character n-gram index** (it matches Korean inflections like `크롤링해서` without a particle table), then returns 15 one-line candidates and lets **Claude rerank them by reading the descriptions** — so a query like `웹사이트 크롤링` or "scrape a site" both land on the right web-scraping skill, even when its description is in the other language. Search only has to surface the answer somewhere in the top few; Claude (already in the loop) picks the best fit — no extra model at serving time.

## Install

### Paste this into Claude Code

```text
Install the claude-omakase plugin. Run exactly these two commands, nothing else:
  claude plugin marketplace add gyuch-an02/claude-omakase
  claude plugin install claude-omakase@omakase
Show me each command before you run it. If the `claude` CLI isn't available,
tell me to type /plugin marketplace add gyuch-an02/claude-omakase and then
/plugin install claude-omakase@omakase myself. When done, tell me it activates
in my next session.
```

It runs the same two commands as the section below — read it before you paste it, as with any prompt that runs commands.

### As a Claude Code plugin (recommended)

One command installs everything — the MCP server, the omakase-chef skill, and all three proactive hooks, auto-registered:

```
/plugin marketplace add gyuch-an02/claude-omakase
/plugin install claude-omakase@omakase
```

Restart Claude Code and ask “Run Omakase’s `doctor_skills` tool.” A health report confirms the MCP server is connected, even when it lists zero skills. To check hook registration, open `/hooks` and look for Omakase under `SessionStart`, `PostToolUse`, and `UserPromptSubmit`.

The plugin registers these hooks automatically. No `settings.json` editing, no separate installer.

### Manual install (Claude Desktop / other MCP hosts, or à la carte)

```bash
# 1. Install the omakase-chef skill + copy the hooks
npx -y -p claude-omakase@latest claude-omakase-install

# 2. Add the MCP server to your Claude Code config
claude mcp add omakase -- npx -y claude-omakase@latest
```

The manual path copies the hooks but **does not register them** — opt in by pasting the printed snippet into your `settings.json` (see [Proactive hooks](#proactive-hooks-optional)). Don't combine both paths: the plugin already registers the hooks, so adding the snippet too would run every hook twice.

**Requirements:** Node.js 20.12+, Claude Code (or another MCP host that supports stdio servers).

### Host support matrix

| Capability | Claude Code (plugin) | Claude Code (manual) | Claude Desktop / Cursor / Gemini CLI / other stdio MCP hosts |
|---|---|---|---|
| MCP tools (`find_skill`, `install_skill`, `doctor_skills`, etc.) | Yes | Yes | Yes |
| Interactive checkbox/choice picker (`elicitation`) | Yes (host-dependent) | Yes (host-dependent) | Falls back loudly to text checklist/choices when unsupported |
| Deterministic CLI hooks (`SessionStart`, `PostToolUse`, `UserPromptSubmit`) | Auto-registered | Opt-in (`settings.json`) | Not supported by host — uses MCP `instructions` + Prompts (`omakase_session_start`, `omakase_check_health`, `omakase_suggest`) |
| Skill install destination & auto-activation | `$CLAUDE_CONFIG_DIR/skills/` (auto-loads next session) | `$CLAUDE_CONFIG_DIR/skills/` (auto-loads next session) | Writes to `$CLAUDE_CONFIG_DIR/skills/` (or `CLAUDE_OMAKASE_SKILLS_DIR`); host auto-loading depends on client |

<details>
<summary>Manual MCP config (Claude Desktop or other hosts)</summary>

Add this to your MCP host config file and restart the host:

```json
{
  "mcpServers": {
    "omakase": {
      "command": "npx",
      "args": ["-y", "claude-omakase@latest"]
    }
  }
}
```

</details>

## Use cases

*A night at the counter, course by course.*

### 1. First session — onboarding from zero

```
You:     (start a new Claude session, no skills installed)
Claude:  New here — want to set up a starter pack? I'll pop up a picker.
         → [native checkbox dialog appears]
            [x] Quick Review     — one-line, severity-tagged diff feedback
            [x] Understand Anything — deep explanations that lead with WHY
            [ ] Grill Me         — stress-test a plan by getting interviewed
            [ ] Write a Skill    — turn a workflow into a new skill
You:     (check two boxes, submit)
Claude:  Installed Quick Review and Understand Anything to ~/.claude/skills/. Active next session.
```

On clients with MCP elicitation (e.g. Claude Code), `recommend_skills` shows a **real interactive checkbox dialog** and installs exactly what you check. The same tool drives this for both a brand-new user (the full pack) and a returning user with gaps (just the missing staples). On clients without elicitation it says so and returns the skills as a Markdown checklist for you to pick from.

### 2. Repeated manual work — proactive nudge

```
You:     (run `git diff`, review by hand; repeat across three PRs in one session)
Claude:  You've reviewed three diffs by hand this session. There's a Quick Review skill
         that gives one-line severity-tagged feedback — want me to install it?
You:     yes
Claude:  Done. Say "review this diff" next session to use it.
```

### 3. Intent in your prompt — suggestion without asking

```
You:     I need to automate browser testing across Chrome and Firefox
Claude:  That lines up with a browser-testing skill in the catalog (not installed yet) —
         want me to add it? (otherwise I'll just help directly)
```

### 4. Nothing matches — draft a new skill

```
You:     I keep reformatting our weird internal changelog format by hand
Claude:  No catalog skill covers that. Want me to draft one? I'll write a SKILL.md
         tailored to your changelog format and we'll iterate.
```

### 5. Clearing the plates — skills you stopped using

```
         (a new session; you installed csv-cleaner two months ago and haven't used it since)
Claude:  You haven't used the csv-cleaner skill in over a month. Want me to uninstall it
         to keep things tidy, or keep it?
You:     drop it
Claude:  Removed csv-cleaner and its install receipt.
```

Say "keep it" and nothing happens; that skill isn't asked about again for 30 days.
Skills you wrote yourself are never part of this. See [Manage your skills](#manage-your-skills) for the exact rules.

### 6. Manage it all yourself

```bash
npx claude-omakase tui
```

An interactive terminal app to **list** installed skills, **health-check** them,
**update** them from the catalog, and **remove** the ones Omakase installed, all
with arrow keys and checkboxes.

## Starter pack

When you have no skills installed, `recommend_skills` returns four universally useful skills:

| Skill | What it does |
|---|---|
| **Grill Me** | Stress-tests your plans — Claude interviews you relentlessly, one hard question at a time |
| **Understand Anything** | Deep explanations of code, systems, or concepts, leading with WHY |
| **Write a Skill** | Turns any recurring workflow into a reusable Claude skill |
| **Quick Review** | Fast, severity-tagged code review (`🔴 bug`, `🟡 perf`, `🔵 style`) |

Install any of them: *"Install the Grill Me skill"* → Claude calls `install_skill("grill-me")`.

## Manage your skills

*Clearing the table.*

Omakase keeps track of what it served, so it can check on it, refresh it, and
clear it away when you're done.

**What gets offered for clearing.** At the start of a session, the chef may ask
about **one** skill that:

- Omakase installed (it has an install receipt),
- was installed more than 30 days ago, and
- hasn't been used for 30+ days. Use means invoking the skill, Claude reading its files, or naming it in a prompt, as recorded locally by the Claude Code hooks. Idle time only counts from when that recording began, and where the hooks don't run, nothing is offered for clearing.

Starter-pack staples and `omakase-chef` itself are never offered. Each skill is
asked about at most once every 30 days, and the question spends the same
one-per-session nudge as any other suggestion. Nothing is removed unless you say so.

**Yours stay yours.** A skill without an Omakase receipt (one you wrote, copied,
or installed with another tool) is reported as `unmanaged`. It is never offered
for clearing and never overwritten by an update, and `uninstall_skill` refuses
it unless you explicitly confirm. There is no backup, so Omakase won't guess.

**Health check.** `doctor_skills` (or the TUI) reports one status per skill:

| Status | Meaning |
|---|---|
| `healthy` | `SKILL.md` is present and non-empty, and Omakase installed it |
| `needs_setup` | Intact, but a binary or environment variable it needs is missing; comes with the setup commands |
| `broken` | `SKILL.md` is missing or empty; reinstall it |
| `unmanaged` | Not installed by Omakase; listed, not counted as an issue |

It also warns when a `SKILL.md` has no frontmatter `description`, since Claude
uses that line to decide when to trigger the skill.

### Terminal UI

A terminal UI for the day-to-day lifecycle, no Claude session required:

```bash
npx claude-omakase tui      # or: omakase tui
```

It shows a health dashboard for every installed skill and lets you act on them:

```
┌  🍱  Claude Omakase — skill manager
│
◇  4 installed · 2 healthy · 1 need attention ───────────╮
│      Skill                  SKILL.md  Receipt  Catalog │
│   ──────────────────────────────────────────────────── │
│   ✅  quick-review           ✓         ✓        ✓       │
│   🔄  grill-me               ✓         ✓        update! │
│   ⚠️  understand-anything    ✗ missing ✓        ✓       │
│   👤  my-release-notes       ✓         — yours  —       │
╰────────────────────────────────────────────────────────╯
│
◇  What would you like to do?
│  ● Re-run health check
│  ○ Install skill(s) from catalog (search)
│  ○ Update skill(s) from catalog
│  ○ Remove skill(s)
│  ○ Quit
```

- **Health check**: the statuses above, plus 🔄 when the catalog now installs a skill from a different source than the one you got (a new pinned commit, a moved file). A skill that tracks a branch changes upstream without being flagged. Your own skills show as 👤 *yours*.
- **Install**: search the catalog by keywords (same ranking as `find_skill`) and install picked matches (multi-select). Safety notes and setup commands are printed after each install.
- **Update**: re-downloads selected skills' files from the catalog (multi-select). Lists every skill Omakase installed that is still in the catalog, flagged ones first.
- **Remove**: deletes selected skills and their receipts, with a confirmation prompt. Only skills Omakase installed are listed.

The same operations are available to Claude as the `find_skill`/`install_skill`, `doctor_skills`, `update_skill`, and `uninstall_skill` MCP tools.

## MCP tools

| Tool | Description |
|---|---|
| `find_skill` | Search the catalog by task description (keyword + EN/KO synonym match, IDF-weighted); returns the top-K candidates for Claude to rerank and pick from |
| `offer_skill` | Offer one found skill with an interactive **Install / Not now / Never recommend** picker (MCP elicitation), showing its trust status, source and install scope first; "never" blocks it from future `find_skill`/`recommend_skills` |
| `install_skill` | Download and install a skill (the whole skill directory, not just `SKILL.md`) to `~/.claude/skills/<id>/`, after a safety lint; reports missing prerequisites with setup commands |
| `recommend_skills` | Ranked suggestions based on your profile, context, and install state. With no context it drives **starter-pack onboarding** (full pack for a new user, missing staples for a returning one) via a real checkbox picker (MCP elicitation), or a Markdown checklist on clients without it |
| `list_installed_skills` | List installed skills and install receipts |
| `doctor_skills` | Health report per skill: `healthy` / `needs_setup` / `broken` / `unmanaged`, catalog presence, whether an update is available, missing prerequisites |
| `update_skill` | Re-download a skill Omakase installed from the catalog and refresh its receipt; never overwrites your own skills |
| `uninstall_skill` | Remove a skill Omakase installed and its receipt; refuses skills it didn't install unless you confirm (`force`) |
| `set_profile` | Save your role, languages, and tools so recommendations improve over time |
| `propose_new_skill` | Draft a new SKILL.md from scratch using MCP sampling; never overwrites an existing skill |

## Proactive hooks (optional)

Three [Claude Code hooks](https://docs.claude.com/en/docs/claude-code/hooks) make discovery deterministic instead of relying on Claude noticing on its own. **Plugin installs register them automatically** (`hooks/hooks.json`) — skip this section. On the manual path, the installer copies them to `~/.claude/hooks/omakase/` (a stable path) but **never registers them for you** — you opt in by pasting the snippet it prints into your `settings.json`.

| Hook | Event | What it does |
|---|---|---|
| `omakase-session-start.mjs` | `SessionStart` | At the start of a fresh session (`startup`/`clear`, not resume), does at most one thing: if a skill Omakase installed has gone unused for 30+ days, asks Claude to offer clearing it; otherwise, if your starter pack is incomplete, tells Claude to run the chef's onboarding routine, so new users get the starter pack without asking. Fires at most once per cooldown window. |
| `omakase-repetition.mjs` | `PostToolUse` (Bash + edits; Skill/Read for usage tracking) | Tracks command workflows (single commands **and** multi-step chains via n-gram detection) **and repeated edits to the same file** (`edit:<name>`, counted once per session) in one **cross-session** file with timestamps; when a task recurs 3× within a rolling window, nudges Claude to find a matching skill. Primitive tools (`grep`, `cut`, `find`, …) and VCS/build plumbing (`git status`, `npm run`, `gh pr`, …) are filtered out, so only whole tasks trigger it. Stays silent if no catalog is available. |
| `omakase-suggest.mjs` | `UserPromptSubmit` | Stays silent unless a prompt clearly asks for something an **established** skill does — human-verified, or widely installed (skills.sh) in a well-starred repo — and you don't have it. One stray matching word never qualifies; a skill shown once isn't shown again for 30 days. |

**Nudge budget, per kind.** Each kind of unprompted nudge gets its own allowance per session, so a weak prompt suggestion can't use up the turn a real repetition hint needed:

| Kind | Per session | Env |
|---|---|---|
| prompt suggestion (`omakase-suggest`) | 1 | `OMAKASE_SUGGEST_PER_SESSION` |
| repetition hint (`omakase-repetition`) | 1 | `OMAKASE_REPETITION_PER_SESSION` |
| session start (onboarding or prune, `omakase-session-start`) | 1, shared by both; does not use up the two above | — (plus its 24 h cooldown) |
| **all kinds together** | **3** | `OMAKASE_NUDGES_PER_SESSION` |

`OMAKASE_NUDGES_PER_SESSION=0` turns every nudge off (useful for bot or scheduled sessions); `=1` brings back the old single shared budget, where the first nudge of any kind wins. A per-kind value of `0` turns off just that kind. There is no daily cap unless you set one (`OMAKASE_NUDGES_PER_DAY`, a rolling 24 h cap over all kinds). Measure it on your own history with `node scripts/eval-suggest.mjs` (replays `~/.claude/history.jsonl` locally and prints what would have fired; `--table` compares the old shared budget with the per-kind one, with and without onboarding replayed; `--table-day` compares per-session caps 1–3 with and without a 3/day cap).

Register them in your Claude Code `settings.json` (the installer prints this block with your real paths filled in):

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [
        { "type": "command", "command": "node ~/.claude/hooks/omakase/omakase-session-start.mjs" }
      ] }
    ],
    "PostToolUse": [
      { "matcher": "Bash|Edit|Write|MultiEdit|NotebookEdit|Skill|Read", "hooks": [
        { "type": "command", "command": "node ~/.claude/hooks/omakase/omakase-repetition.mjs" }
      ] }
    ],
    "UserPromptSubmit": [
      { "hooks": [
        { "type": "command", "command": "node ~/.claude/hooks/omakase/omakase-suggest.mjs" }
      ] }
    ]
  }
}
```

Tunable via env vars: `OMAKASE_SUGGEST_PER_SESSION` (default 1), `OMAKASE_REPETITION_PER_SESSION` (default 1), `OMAKASE_NUDGES_PER_SESSION` (default 3 over all kinds; 0 = off) and `OMAKASE_NUDGES_PER_DAY` (default unset = no daily cap; a number turns on a rolling 24 h cap) for the nudge budget; `OMAKASE_SESSION_COOLDOWN_HOURS` (default 24), `OMAKASE_REPETITION_THRESHOLD` (default 3), `OMAKASE_REPETITION_WINDOW_DAYS` (default 14), `OMAKASE_SUGGEST_MIN_INSTALLS` (default 1000), `OMAKASE_SUGGEST_MIN_STARS` (default 200), `OMAKASE_SUGGEST_REPEAT_DAYS` (default 30). All are local-only — no network, no telemetry.

**Measuring it (opt-in local trace).** Set `OMAKASE_TRACE=1` and every hook run, and every `find_skill` / `install_skill` / `offer_skill` / `recommend_skills` call of the MCP server, appends one JSON line to `~/.claude/omakase-state/trace.jsonl` (rotated to `trace.1.jsonl` at `OMAKASE_TRACE_MAX_BYTES`, default 2 MB). Prompts are never written: only their length and a 16-hex SHA-256 prefix; the working directory is stored as a 10-hex hash. `find_skill` queries are stored verbatim: they are search keywords Claude wrote, but Claude may copy words from your request into them. Nothing leaves the machine. Summarize with `node scripts/trace-report.mjs` (calls and latency per hook and registration path, branch counts, double registration, `find_skill` queries, nudge → search → install). To turn it on, add it to the `env` block of the settings file Claude Code actually reads:

```json
{ "env": { "OMAKASE_TRACE": "1" } }
```

## Catalog

*Where the ingredients come from.*

```
   Claude Code
   ┌────────────────┐           ┌──────────────────────┐
   │ omakase-chef   │           │ claude-omakase MCP   │
   │ SKILL.md       │ calls ──▶ │ server (stdio)       │
   │ (the behavior) │           │ (registry + install) │
   └────────────────┘           └──────────────────────┘
                                           │
                                           │ fetched at build time
                                           ▼
   ┌─────────────────────────────────────────────────┐
   │ Daily federated catalog                         │
   │ ├── handpicked/        verified seeds + overlay │
   │ ├── skills-sh          install leaderboard      │
   │ ├── skillsmp           public marketplace       │
   │ └── github-skills      GitHub SKILL.md search   │
   └─────────────────────────────────────────────────┘
```

The catalog is federated from multiple sources in CI. Adapters generate entries; a daily CI job rebuilds the catalog and **publishes it to the repo's `catalog` branch once the catalog contract passes** (see [`docs/automation.md`](docs/automation.md)); the `catalog.json` on `main` is a release-time snapshot used as the offline fallback. **You never reinstall to get new skills:** the server follows the published catalog (one cached GET per 6 hours to `raw.githubusercontent.com`; set `CLAUDE_OMAKASE_CATALOG_URL=off` to stay on the bundled copy). The plugin pins its matching MCP server version in `.mcp.json` so hooks, skill, and server always stay in sync on `/plugin update`. It never scrapes upstream sources on your machine.

| Adapter | Source | Notes |
|---|---|---|
| `handpicked` | `handpicked/*.json` in this repo | Manually audited, `verified: true` |
| `skills-sh` | [skills.sh](https://skills.sh) leaderboard | The only source with a **per-skill** popularity signal (install count); requires `GITHUB_TOKEN` during catalog builds |
| `skillsmp` | [skillsmp.com](https://skillsmp.com) | Public marketplace, expanded daily in CI via category + intent seeds |
| `github-skills` | GitHub code search | Public `SKILL.md` files, requires `GITHUB_TOKEN` during catalog builds |

Only real Claude Code skills (entries with a resolvable `SKILL.md`) are kept — `build:catalog --probe` prunes anything that 404s. The build then **collapses duplicates** (the same file found by two sources, and mirror repos re-hosting an identical skill), fills in repo stars, and protects itself: each run is treated as a *sample* of its sources, so entries it didn't return are kept until their URL dies or they go unseen for a year — a source that fails loses nothing — and a result more than 30% smaller than the last catalog is refused.

**Skills install as whole directories.** Most skills point at scripts and reference files beside `SKILL.md`. For community skills, `install_skill` lists the skill's directory on GitHub at install time and mirrors every file (bounded: 80 files / 10 MiB; nothing is executed). Human-verified entries install exactly the audited files and nothing more. After federation, a build-time pass (`enrich:catalog`) asks an LLM for **English + Korean search synonyms** per skill and stores them on the entry, so search works in either language with no model at serving time.

Want to add a source? See `src/adapters/README.md` and run:

```bash
npm run scaffold:adapter -- <source-name>
```

## Privacy

Everything Omakase writes stays on your machine:

| Path | Contents |
|---|---|
| `$CLAUDE_CONFIG_DIR/skills/<id>/` (default `~/.claude/skills/<id>/`) | Installed skill files |
| `$CLAUDE_CONFIG_DIR/omakase-state/` | Local hook state (budget, repetition, suggestions, usage, pruning) |
| `$CLAUDE_CONFIG_DIR/omakase-state/queries.jsonl` | Opt-in query log (only with `CLAUDE_OMAKASE_QUERY_LOG=1`, see below) |
| `~/.config/claude-omakase/profile.json` | Your profile (role, languages, tools) |
| `~/.local/share/claude-omakase/installed/` | Install receipts |
| `~/.local/share/claude-omakase/declined.json` | Permanently declined ("never recommend") skill ids |
| `~/.cache/claude-omakase/catalog.json` | Cached copy of the published catalog |

### Query log (opt-in, local only)

To see what Claude actually types into `find_skill` and replay it in the evals, set `CLAUDE_OMAKASE_QUERY_LOG=1` in the MCP server's environment (e.g. `"env": { "CLAUDE_OMAKASE_QUERY_LOG": "1" }` in its `mcpServers` entry). It is off by default. Each `find_skill` and `recommend_skills` call (when it searches) adds one line to `$CLAUDE_CONFIG_DIR/omakase-state/queries.jsonl` with the time, an id of the server process (one per session), the query, and the returned ids with rank and score. Each `install_skill` (and an install made from `offer_skill` or the starter-pack picker) adds a line with the id and whether it succeeded. The file is created readable by you only, moves to `queries.jsonl.1` past 2 MB (one old copy kept), and is never sent anywhere. **The query is written by Claude from your conversation, so it can contain parts of what you typed.** Delete the files to clear it.

`node scripts/query-log.mjs` summarizes the log (sentence vs keyword queries, Korean/English/mixed, zero-result rate, search → install). `--export cases.json` writes the distinct queries in a label-ready form for the false-positive contrast set, and `node --import tsx scripts/query-log.mjs --eval cases.json` replays the ones you labeled (`evals/judges/DESIGN.md` §12).

No telemetry. No accounts. Outbound calls happen only for: (1) the catalog refresh (a plain GET of the public `catalog.json` on GitHub, at most every 6 hours; `CLAUDE_OMAKASE_CATALOG_URL=off` disables it), (2) when you approve an install, the skill's directory listing (`api.github.com`) and file downloads, and (3) when drafting a new skill via `propose_new_skill`, existence checks against `registry.npmjs.org` / `pypi.org` for any install command referenced in the draft.

## Trust & safety

Omakase installs third-party content into `~/.claude/skills/`, so it treats the
catalog as a supply-chain surface. Two things are **never** automated: marking an
entry `verified: true` (human audit only) and writing a skill to disk (you approve
every install). Catalog entries pass three automated gates — schema, install
resolvability, HTTPS-only sources — before they're trusted or merged.

Full trust boundary, the `verified` definition, auto-merge guardrails, and the
rollback path: [`docs/TRUST.md`](docs/TRUST.md).

## Develop

```bash
git clone https://github.com/gyuch-an02/claude-omakase
cd claude-omakase
npm install
npm run build              # compile TypeScript
npm run build:catalog -- --probe   # fetch adapters → catalog.json, drop dead SKILL.md URLs
npm run enrich:catalog     # add EN/KO search synonyms (ANTHROPIC_API_KEY, or any OpenAI-compatible endpoint); CI does this daily for new entries
npm run typecheck          # type check without emitting
npm test                   # run all tests
```

Register your local build with Claude Code:

```bash
claude mcp add omakase -- node /path/to/claude-omakase/dist/server.js
```

## Contributing

All contributions are welcome — from first-timers to seasoned TypeScript developers.

**Good first issues:** look for the [`good first issue`](https://github.com/gyuch-an02/claude-omakase/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) label.

**Quick ways to contribute:**

- **New adapter:** `npm run scaffold:adapter -- <name>` → implement `fetch(): Promise<Entry[]>` → register in `src/adapters/index.ts` → PR.
- **New handpicked entry:** add a JSON file to `handpicked/` following the `Entry` shape in `src/types.ts`.
- **Bug or feature:** open an issue or PR — all contributions welcome.

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the full guide, including the PR checklist and local dev loop.

We follow the [Contributor Covenant](CODE_OF_CONDUCT.md). Please read it before participating.

## License

MIT. © 2026 Claude Omakase contributors.
