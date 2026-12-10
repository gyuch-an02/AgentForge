## What changed

<!-- One sentence. "Adds X", "Fixes Y", "Removes Z". -->

## Why

<!-- Link the issue this closes or explain the motivation. -->
<!-- Use "Closes #NNN" to auto-close the issue on merge. -->

## How to test

<!-- Steps a reviewer can follow to verify the change works. -->
<!-- For adapter PRs: paste a snippet of `npm run build:catalog -- --adapter <name>` output. -->
<!-- For SKILL.md changes: describe the trigger phrase you tested. -->

<!-- Release PRs: if chef instructions or hook behavior changed since the previous release, run the behavior suite in evals/README.md before tagging. Record the model, pass/total counts, and your assessment of any failed cases here. -->

## Checklist

- [ ] `npm run lint && npm run typecheck && npm run build && npm test` pass locally
- [ ] New adapter: `src/adapters/<name>.test.ts` exists with fixture-based tests (do not commit `catalog.json` churn; CI publishes daily to the `catalog` branch)
- [ ] New `handpicked/` entry: pins raw GitHub URLs to a 40-char commit SHA and includes a complete `audit` block
