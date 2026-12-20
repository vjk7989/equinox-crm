#!/usr/bin/env bash
# Usage: cd sterlitee-demo && bash ../ci/rules-shard.sh <index> <count>   (index is 1-based)
# Runs one shard of the rules tests on its own emulators (ports from ci/rules-shards.mjs), so shards can run as
# parallel CI jobs or one after another (ci/local-gate.sh). Needs Java 21+ on PATH.
set -euo pipefail
index="$1"; count="$2"
command -v java >/dev/null || { echo "Java 21+ is required for the Firebase emulators"; exit 1; }
java -version 2>&1 | head -1
files="$(node ../ci/rules-shards.mjs files tests/rules "$index" "$count")"
[ -n "$files" ] || { echo "rules shard $index/$count has no test files"; exit 1; }
config=".rules-shard-$index.firebase.json"
node ../ci/rules-shards.mjs config firebase.json "$index" > "$config"
trap 'rm -f "$config"' EXIT
echo "rules shard $index/$count: $files"
npx firebase emulators:exec --config "$config" --only firestore,storage --project demo-regal-park \
  "npx vitest run --config vitest.rules.config.mjs $files"
