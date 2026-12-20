#!/usr/bin/env bash
# Usage: bash ci/local-gate.sh [--full] [--no-rules] [vitest-filter...]
# The CI gate on this PC, one job at a time, for a low-RAM machine. Same commands as .github/workflows/ci.yml.
# Default: only what changed since the last deploy (git tag deployed/main; no tag or no network = everything).
#   --full      ignore what changed
#   --no-rules  skip the emulator tests (needs Java 21+); reported as "skip", never silently
#   filter      only tsc plus `vitest run <filter>` (quick feedback)
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=3072}"
full=0; rules=1; filter=()
for a in "$@"; do
  case "$a" in
    --full) full=1 ;;
    --no-rules) rules=0 ;;
    *) filter+=("$a") ;;
  esac
done
out="$root/.ci"
[ "$full" = 1 ] && export FORCE_ALL=true
bash ci/plan-from-git.sh sterlitee-demo "$out"
# shellcheck disable=SC1091
source "$out/plan.env"

results=()
fail=0
step() { # <name> <plan flag value> <dir> <command...>
  local name="$1" flag="$2" dir="$3"; shift 3
  if [ "$flag" != 1 ]; then results+=("skip  $name"); return; fi
  echo "=== $name"
  local start=$SECONDS
  if (cd "$root/$dir" && "$@"); then results+=("PASS  $name $((SECONDS - start))s")
  else results+=("FAIL  $name $((SECONDS - start))s"); fail=1; fi
}

if [ "${#filter[@]}" -gt 0 ]; then
  (cd sterlitee-demo && [ -d node_modules ] || npm ci --no-audit --no-fund)
  step tsc 1 sterlitee-demo bash -c 'npx tsc --noEmit && (cd functions && npx tsc --noEmit)'
  step test-filter 1 sterlitee-demo npx vitest run --maxWorkers=1 "${filter[@]}"
else
  if [ "$PLAN_INSTALL" = 1 ]; then
    (cd sterlitee-demo && [ -d node_modules ] || npm ci --no-audit --no-fund)
    if [ "$PLAN_INSTALL_FUNCTIONS" = 1 ]; then (cd sterlitee-demo/functions && [ -d node_modules ] || npm ci --no-audit --no-fund); fi
  fi
  step build "$PLAN_BUILD_APP" sterlitee-demo npm run build
  step build-functions "$PLAN_BUILD_FUNCTIONS" sterlitee-demo/functions npm run build
  step build-questionnaire "$PLAN_BUILD_QUESTIONNAIRE" sterlitee-demo npm run q:build
  step test-app "$PLAN_TEST_APP" sterlitee-demo npx vitest run --maxWorkers=1 --exclude 'functions/**' --exclude 'scripts/**' --exclude 'tests/**' --exclude '**/node_modules/**' --exclude 'dist/**'
  step test-functions "$PLAN_TEST_FUNCTIONS" sterlitee-demo npx vitest run --maxWorkers=1 functions/src
  step test-scripts "$PLAN_TEST_SCRIPTS" sterlitee-demo npx vitest run --maxWorkers=1 scripts
  for shard in 1 2 3; do
    if [ "$rules" = 1 ]; then step "test-rules-$shard" "$PLAN_TEST_RULES" sterlitee-demo bash ../ci/rules-shard.sh "$shard" 3
    else results+=("skip  test-rules-$shard (--no-rules)"); fi
  done
fi

echo "================ LOCAL GATE SUMMARY ================"
printf '%s\n' "${results[@]}"
[ "$fail" = 0 ] && echo "GATE: PASS" || echo "GATE: FAIL"
exit "$fail"
