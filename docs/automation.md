# Automation runbook

## Adapter auto-merge

Adapter-only pull requests can opt into auto-merge by applying the `adapter`
label. The `.github/workflows/adapter-auto-merge.yml` workflow runs on
`pull_request`, does not check out or execute PR code, and asks GitHub to
auto-merge the PR with a squash merge after required checks pass. It acts only on
branches pushed to this repository: fork PRs are skipped and need a maintainer to
merge them.

The trigger is `pull_request` because GitHub blocks `pull_request_target` on
public repositories by default (enforced 2026-12-02; every run ended in
`startup_failure`). The cost: the workflow file is read from the PR, so its
adapter-path check is a guard against mislabeling, not a security boundary.
Anyone who can push a branch here already has write access and could enable
auto-merge by hand. Branch protection's required `CI / build` check is the
boundary.

Required setup:

- Repository auto-merge must be enabled in GitHub settings.
- Branch protection should require the `CI / build` check on `main`. Note: as of
  the matrixed CI, `build` is an **aggregate gate** that goes green only after
  every Node matrix leg (`checks`) passes — so requiring `CI / build` alone still
  gates on the full matrix. No branch-protection change is needed.
- The pull request must be open, non-draft, and labeled `adapter`.

Verification:

1. Open a throwaway adapter PR.
2. Apply the `adapter` label.
3. Confirm the workflow enables auto-merge.
4. Confirm the PR merges only after `CI / build` passes.

## Catalog refresh (daily, self-publishing)

`.github/workflows/catalog-refresh.yml` runs at 00:13 UTC (just after the
skillsmp quota reset; GitHub often starts scheduled runs hours late). It commits
nothing to `main`: an ~8 MB file rewritten daily would bloat every clone.

1. **Seed.** The published catalog (`catalog` branch) is copied over the repo's
   `catalog.json` — the build's "previous" catalog must be the published one,
   not main's release-time snapshot.
2. `build:catalog --probe` federates every adapter, prunes dead URLs (404/410
   only), fills repo stars, and dedupes. Previous entries a run did not return
   are kept (a run samples its sources) until their URL dies or they go unseen
   for 365 days — so an adapter that fails or returns nothing loses nothing.
   `github-skills` is the exception: it is a rolling sample, retained only when
   it failed. A result >30% smaller than the published catalog is refused, and
   nothing is published.
3. `enrich:catalog --limit 1000` adds EN/KO `search_terms` to entries that have
   none (most-installed first) with `claude-haiku-5-5`. Skipped when the
   `ANTHROPIC_API_KEY` secret is absent; failures do not block the refresh —
   unenriched entries are retried the next day.
4. **Gate.** `scripts/catalog-contract.test.mjs` must pass, or nothing is
   published.
5. **Publish.** `scripts/publish-catalog.sh` force-pushes one commit to the
   orphan `catalog` branch: `catalog.json` and the previously published one as
   `catalog.prev.json`. Servers follow
   `raw.githubusercontent.com/<repo>/catalog/catalog.json`. The built catalog is
   also uploaded as a 30-day artifact.
6. **Last**, the job fails if any adapter produced nothing. A red run that
   published means "published what worked, one source needs attention" — read
   the *Federate catalog* step log.

Manual runs: `gh workflow run catalog-refresh.yml -f adapters=handpicked,skills-sh`
refreshes a subset (the others keep their published entries);
`-f rollback=true` republishes the previous catalog.

`catalog.json` on `main` is a snapshot: the offline fallback for the plugin
hooks and the input of the contract test in CI. `publish.yml` bundles the
published catalog into the npm package at release time; refresh main's copy in a
release PR with `git fetch origin catalog && git show FETCH_HEAD:catalog.json > catalog.json`.

Secrets: `CLAUDE_OMAKASE_SKILLSMP_TOKEN` (optional; without it skillsmp runs on
the anonymous quota) and `ANTHROPIC_API_KEY` (optional; without it new entries
get no search synonyms). `GITHUB_TOKEN` is automatic and is what pushes the
`catalog` branch.

When a run is red:

| Log line | Meaning | Fix |
| --- | --- | --- |
| `skillsmp: … failed: HTTP 400` on every seed | API contract changed (in 2026 the max `limit` dropped 100→50) | Re-read `https://skillsmp.com/openapi.json`, update `src/adapters/skillsmp.ts` |
| `consecutive 429s … quota exhausted` | Anonymous/daily quota spent | Add or rotate `CLAUDE_OMAKASE_SKILLSMP_TOKEN` |
| `GitHub code search failed: HTTP 4xx` | Code-search rate limit (10/min) | Usually transient; the adapter already retries once |
| Enrich step: `failed/empty` equals the batch size | Every Claude call failed (key, quota, request shape) | Read the `failed <id>: …` lines; rotate the key or fix `askClaude` in `scripts/enrich-catalog.mjs` |
| `Refusing to write: catalog would shrink` | Several sources broke at once | Fix the sources; `--allow-shrink` only for a deliberate prune |

## Dependency updates

`.github/workflows/dependabot-auto-merge.yml` enables auto-merge on Dependabot
PRs that are **not** a semver-major bump; they merge when `CI / build` passes.
Majors wait for a human.

## Catalog rollback

A bad published catalog is rolled back by republishing the previous one, which
the `catalog` branch keeps beside the current one as `catalog.prev.json`:

```bash
gh workflow run catalog-refresh.yml -f rollback=true
```

That skips the build and swaps the two files. Servers pick it up within their
6-hour cache TTL. For anything older, each run's `catalog` artifact is kept for
30 days: download it and run `scripts/publish-catalog.sh` with it. The next
scheduled run rebuilds on top of whatever is published, so fix the cause (or
disable the workflow) before it runs again.
