#!/usr/bin/env bash
# Usage: bash ci/plan-from-git.sh [app dir] [out dir]   (from the repo root; defaults sterlitee-demo, .ci)
# Plans against the "deployed/main" git tag (the last fully deployed commit, moved by the deploy job): hashes that
# commit's tree with ci/plan.mjs and compares it with the working tree. No tag, no network, or FORCE_ALL=true: full run.
set -euo pipefail
app="${1:-sterlitee-demo}"; out="${2:-.ci}"
mkdir -p "$out"
prev=""
if git rev-parse --is-shallow-repository 2>/dev/null | grep -q true; then depth=(--depth=1); else depth=(); fi
if git fetch --quiet --no-tags "${depth[@]}" origin "+refs/tags/deployed/main:refs/tags/deployed/main" 2>/dev/null \
  || git rev-parse --verify --quiet refs/tags/deployed/main >/dev/null; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  if git archive refs/tags/deployed/main -- "$app" | tar -x -C "$tmp" 2>/dev/null; then
    node ci/plan.mjs "$tmp/$app" "$tmp/out" >/dev/null
    cp "$tmp/out/next-hashes.json" "$out/deployed-hashes.json"
    prev="$out/deployed-hashes.json"
    echo "deployed state: $(git rev-parse --short refs/tags/deployed/main)"
  fi
fi
[ -n "$prev" ] || echo "no deployed/main tag: full run"
node ci/plan.mjs "$app" "$out" ${prev:+"$prev"}
