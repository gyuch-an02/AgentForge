#!/usr/bin/env bash
# Publish a catalog to the orphan `catalog` branch as ONE force-pushed commit:
#   catalog.json       the catalog clients fetch (DEFAULT_CATALOG_URL)
#   catalog.prev.json  what was published before — the rollback copy
# No history is kept on purpose: the file is ~8 MB and changes daily.
#
#   publish-catalog.sh <new catalog.json> <previously published catalog.json>
set -euo pipefail

new="$1"
prev="$2"
repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
token="${GH_TOKEN:?GH_TOKEN is required}"

# Never publish something that is not a catalog.
node -e '
  const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  if (!Array.isArray(c.entries) || c.entries.length < 500) {
    console.error("refusing to publish: not a catalog or fewer than 500 entries");
    process.exit(1);
  }
' "$new"

work="$(mktemp -d)"
cp "$new" "$work/catalog.json"
cp "$prev" "$work/catalog.prev.json"
cd "$work"
git init -q -b catalog
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git add catalog.json catalog.prev.json
git commit -q -m "catalog: $(node -p 'require("./catalog.json").generated_at')"
git push -q --force "https://x-access-token:${token}@github.com/${repo}.git" catalog
echo "published $(node -p 'require("./catalog.json").entries.length') entries to the catalog branch"
