Local embedding probe for design C (no paid API). Needs `npm i @huggingface/transformers`
in a scratch directory (not a repo dependency) and downloads Xenova/multilingual-e5-small
(q8, ~118 MB) from Hugging Face on first run. Run from that scratch directory:
build-vectors.mjs -> vecs.json, then eval-e5.mjs / eval-hybrid.mjs. The scripts hard-code
the exp worktree path; edit `W` before reuse.

`e5.mjs` (job 1408) replaces the hard-coded path with `--deps <dir>` (or `OMK_E5_DEPS`):
`node evals/judges/embed/e5.mjs build --deps <dir> --out <dir>/vecs.json [--text design|when]`,
then `node --import tsx evals/judges/compare-plans.mjs --e5 <dir>/vecs.json --deps <dir> A E E5only`.
See DESIGN.md §11.
