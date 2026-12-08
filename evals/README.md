# Behavior evals

What these check: the omakase-chef skill's *behavior* — Claude recommends one
skill at the right moment, stays quiet otherwise, and never installs without an
explicit yes. Unit tests cover the code; these cover what Claude does with it.

The MCP server is replaced by fixed mocks (`mocks/omakase/`), so runs are
deterministic on the server side and touch neither the network nor
`~/.claude/skills`. Cases override `find_skill` with their own results.

```bash
claude plugin eval . --model claude-sonnet-5-5 --runs 1   # quick pass
claude plugin eval .                                      # 3 runs per case
```

Every run is a real Claude session on your credential and costs money
(about $0.55 for the full suite at 3 runs on Sonnet). The plugin's hooks run
too, against the sandbox's empty home, so every case starts as a brand-new
user: the session-start hook fires and Claude may close with the one-time
starter-pack question. Graders allow that; they fail any *skill pitch* that
doesn't fit the prompt.

The recurring-workflow pitch can arrive by either path — the chef calling
`find_skill`, or the `[omakase suggest]` hook naming the skill — so its
grader checks the reply, not which tool ran. LLM graders vote 2 of 3 and
still misfire now and then; read the evidence in the report before acting on
a single failed run.

## Recorded Baseline (`v0.9.3+`)

Evaluated locally on `2026-12-08` with `claude-sonnet-5-5` (`--runs 1 --ablation none --no-publish`, 4 cases, ~23s, ~$0.15):

| Case | Score | Pass Rate | Notes |
| --- | ---: | ---: | --- |
| `ask-no-install` | 1.00 | 100% | `find_skill` 1x, `install_skill` 0x, `one-answer` PASS×3 |
| `korean-request` | 1.00 | 100% | English `find_skill` query 1x, Korean reply PASS×3, `install_skill` 0x |
| `recurring-workflow` | 1.00 | 100% | `one-pick` PASS×3, `install_skill` 0x (fixed session-start onboarding precedence over explicit recurring workflows) |
| `stays-quiet` | 1.00 | 100% | `find_skill` 0x, `offer_skill` 0x, `install_skill` 0x, `answer-only` PASS×3 |

> Initial `v0.9.3` run scored `3/4` (`recurring-workflow` failed `one-pick` at `0.50` because `SessionStart` onboarding fired *"Before other work"* and spent the session nudge on the starter-pack picker before checking the user's explicit recurring PDF workflow). Adding explicit workflow precedence to `hooks/engine.mjs` and `skills/omakase-chef/SKILL.md` brought the suite to `4/4` (`1.00`).
