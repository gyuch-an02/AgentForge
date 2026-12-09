Local embedding probe for design C (no paid API). Needs `npm i @huggingface/transformers`
in a scratch directory (not a repo dependency) and downloads Xenova/multilingual-e5-small
(q8, ~118 MB) from Hugging Face on first run. Run from that scratch directory:
build-vectors.mjs -> vecs.json, then eval-e5.mjs / eval-hybrid.mjs. The scripts hard-code
the exp worktree path; edit `W` before reuse.
