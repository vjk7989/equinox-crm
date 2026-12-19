#!/usr/bin/env bash
# Usage: ci/cache.sh restore|save <marker> <object prefix> <dir> <lockfile>
# Caches <dir> as a tarball in $CACHE_BUCKET/cache, keyed by the lockfile hash. Never fails the build.
set -uo pipefail
mode="$1"; marker="$2"; prefix="$3"; dir="$4"; lock="$5"
obj="${CACHE_BUCKET}/cache/${prefix}-$(sha256sum "$lock" | cut -c1-32).tgz"
mkdir -p .ci
case "$mode" in
  restore)
    if gcloud storage cp "$obj" ".ci/$marker.tgz" 2>/dev/null; then
      mkdir -p "$(dirname "$dir")" && tar xzf ".ci/$marker.tgz" -C "$(dirname "$dir")" && touch ".ci/$marker-hit" && echo "cache hit: $obj"
      rm -f ".ci/$marker.tgz"
    else
      echo "cache miss: $obj"
    fi ;;
  save)
    if [ -f ".ci/$marker-hit" ] || [ ! -d "$dir" ]; then echo "cache save skipped ($marker)"; exit 0; fi
    tar czf ".ci/$marker.tgz" -C "$(dirname "$dir")" "$(basename "$dir")" \
      && gcloud storage cp ".ci/$marker.tgz" "$obj" || echo "cache save failed (non-fatal)"
    rm -f ".ci/$marker.tgz" ;;
esac
exit 0
