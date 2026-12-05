# Automation runbook

## Adapter auto-merge

Adapter-only pull requests can opt into auto-merge by applying the `adapter`
label. The `.github/workflows/adapter-auto-merge.yml` workflow runs on
`pull_request_target`, does not check out or execute PR code, and asks GitHub to
auto-merge the PR with a squash merge after required checks pass.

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

## Catalog refresh (daily, self-merging)

`.github/workflows/catalog-refresh.yml` runs at 00:13 UTC (just after the skillsmp quota reset):

1. `build:catalog --probe` federates every adapter, prunes dead URLs, fills repo
   stars, and dedupes. Previous entries a run did not return are kept (a run
   samples its sources) until their URL dies or they go unseen for 365 days —
   so an adapter that fails or returns nothing loses nothing. `github-skills`
   is the exception: it is a rolling sample, retained only when it failed. A
   result >30% smaller than the committed catalog is refused.
2. `enrich:catalog --limit 1000` adds EN/KO `search_terms` to entries that have
   none (most-installed first) with `claude-haiku-5-5`. Skipped when the
   `ANTHROPIC_API_KEY` secret is absent; failures do not block the refresh —
   unenriched entries are retried the next day.
3. `create-pull-request` opens/updates `chore/catalog-refresh` (label `catalog`).
4. Squash auto-merge is enabled. The PR is opened with `CATALOG_PR_TOKEN` (a
   fine-grained PAT: this repo only, Contents + Pull requests write), so its
   `pull_request` CI runs like any human PR — including the offline catalog
   contract (`scripts/catalog-contract.test.mjs`). Without the PAT the PR is
   opened by `GITHUB_TOKEN`, its CI waits for approval in the Actions tab, and
   a dispatched CI run does **not** satisfy the required check (learned on #172).
5. **Last**, the job fails if any adapter produced nothing. A red run with a
   merged PR means "published what worked, one source needs attention" — read the
   *Federate catalog* step log.

Secrets: `CLAUDE_OMAKASE_SKILLSMP_TOKEN` (optional; without it skillsmp runs on
the anonymous quota, ≤60 requests/run) `CATALOG_PR_TOKEN` (needed for unattended merges; it expires — rotate it before
then), and `ANTHROPIC_API_KEY` (optional; without
it new entries get no search synonyms). `GITHUB_TOKEN` is automatic.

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

Catalog refresh PRs should only change `catalog.json`. If a refresh is merged
and later found bad, restore the previous catalog from `main` or the last known
good commit:

```bash
git switch -c rollback/catalog-refresh
git checkout <known-good-ref> -- catalog.json
npm run test:adapter -- --out adapter-smoke-report.json
git diff -- catalog.json
```

To verify the rollback path without touching the working tree, run:

```bash
npm run verify:catalog-rollback
```

The verifier creates a temporary detached worktree, writes a deliberately bad
`catalog.json`, restores `catalog.json` from `origin/main` or
`CATALOG_ROLLBACK_BASE`, and checks that the restored file exactly matches the
base ref.
