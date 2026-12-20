#!/usr/bin/env bash
# Usage: cd sterlitee-demo && bash ../ci/rules-shard.sh <index> <count>   (index is 1-based)
# Runs one shard of the rules tests on its own emulators (ports from ci/rules-shards.mjs), so shards can run as
# parallel CI jobs or one after another (ci/local-gate.sh). Needs Java 21+ on PATH.
set -euo pipefail
index="$1"; count="$2"
if [ -d /workspace ]; then
  # Cloud Build only (goes away with cloudbuild-*.yaml): shards share one VM, so each gets its own HOME and JRE
  seed=/workspace/home/.cache/firebase/emulators
  export HOME="/workspace/home-$index"
  export JAVA_DIR="/workspace/java-$index"
  mkdir -p "$HOME/.cache/firebase"
  if [ -d "$seed" ]; then cp -a "$seed" "$HOME/.cache/firebase/"; fi
  # shellcheck disable=SC1091
  source ../ci/install-java.sh
fi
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
