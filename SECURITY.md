# Security policy

## Reporting a vulnerability

Email `gyuch.an02@kaist.ac.kr` with:

1. A minimal reproducer or proof-of-concept.
2. The version / commit you tested against.
3. Any constraints on disclosure timing on your end.

Do **not** open a public GitHub issue for security reports.

We aim to acknowledge within **72 hours** and ship a fix or mitigation within **30 days** for confirmed reports. Coordinated disclosure preferred.

## Threat model

> For the full trust boundary — what runs automatically vs. requires a human, what
> `verified: true` means, the auto-merge guardrails, and rollback — see
> [`docs/TRUST.md`](docs/TRUST.md). The summary below is the security-report view.

- **Malicious catalog entry → arbitrary code execution.** An attacker submits an adapter PR or `handpicked/` overlay whose `skill_files` source URL points at attacker-controlled content. Mitigation: every `verified: true` flag goes through human review; community entries display the source URL before install; the MCP server never auto-installs without explicit Claude→user approval.
- **Skill file write outside the sandbox.** A bug in `installer/code-skills.ts` could write outside `~/.claude/skills/<id>/`. Mitigation: target paths are resolved and rejected if they escape the per-id directory. Adding to the write path requires tests.
- **Profile / observation data exfiltration.** Mitigation: data stays on disk under `$CLAUDE_CONFIG_DIR` (default `~/.claude`), `~/.local/share`, and `~/.config`; outbound calls are limited to the public catalog refresh (`raw.githubusercontent.com`), user-approved skill downloads (`api.github.com` / HTTPS `skill_files`), and package-name existence checks (`registry.npmjs.org` / `pypi.org`) when validating a draft in `propose_new_skill`.

Out of scope:

- Vulnerabilities in upstream skills the user installs through us — report those upstream.
- Issues that require the attacker to already have local code execution.
- Edits to Claude Desktop / Claude Code host config files. We do not write to those.

## What `claude-omakase` writes

| Path | Purpose |
|---|---|
| `$CLAUDE_CONFIG_DIR/skills/<id>/` (default `~/.claude/skills/<id>/`) | Skill files dropped by `install_skill` (or drafted by `propose_new_skill`). |
| `$CLAUDE_CONFIG_DIR/omakase-state/` | Local hook state (`nudges.json`, `repetition.json`, `suggest.json`, `session.json`, `usage.json`, `prune.json`). |
| `~/.config/claude-omakase/profile.json` | User profile. |
| `~/.local/share/claude-omakase/installed/<id>.json` | Install receipts. |
| `~/.local/share/claude-omakase/declined.json` | Permanently declined ("never recommend") skill ids. |
| `~/.cache/claude-omakase/catalog.json` | Cached catalog with 6h TTL. |

Nothing else.
