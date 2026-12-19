#!/usr/bin/env bash
# Usage: cd sterlitee-demo && bash ../ci/rules-shard.sh <index> <count>   (index is 1-based)
# Runs one shard of the rules tests on its own emulators (ports from ci/rules-shards.mjs). Shards run as parallel
# Cloud Build steps on one VM, so each gets its own HOME and JRE: no shared jar download, no shared install dir.
set -euo pipefail
index="$1"; count="$2"
seed=/workspace/home/.cache/firebase/emulators   # restored from the cache bucket by restore-emulators
export HOME="/workspace/home-$index"
export JAVA_DIR="/workspace/java-$index"
mkdir -p "$HOME/.cache/firebase"
if [ -d "$seed" ]; then cp -a "$seed" "$HOME/.cache/firebase/"; fi
# shellcheck disable=SC1091
source ../ci/install-java.sh
files="$(node ../ci/rules-shards.mjs files tests/rules "$index" "$count")"
[ -n "$files" ] || { echo "rules shard $index/$count has no test files"; exit 1; }
config=".rules-shard-$index.firebase.json"
node ../ci/rules-shards.mjs config firebase.json "$index" > "$config"
trap 'rm -f "$config"' EXIT
echo "rules shard $index/$count: $files"
npx firebase emulators:exec --config "$config" --only firestore,storage --project demo-regal-park \
  "npx vitest run --config vitest.rules.config.mjs $files"
