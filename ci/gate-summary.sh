#!/usr/bin/env bash
# Prints one pass/fail line per gate step and fails if any step failed or never reported.
fail=0
echo "================ GATE SUMMARY (run: ${RUN_NAME:-?}) ================"
for name in "$@"; do
  f="/workspace/.gate/$name"
  if [ ! -f "$f" ]; then printf 'FAIL  %-18s did not run\n' "$name"; fail=1; continue; fi
  read -r rc secs < "$f"
  if [ "$rc" = skip ]; then printf 'skip  %s\n' "$name"
  elif [ "$rc" = 0 ]; then printf 'PASS  %-18s %4ss\n' "$name" "$secs"
  else printf 'FAIL  %-18s %4ss (rc=%s)\n' "$name" "$secs" "$rc"; fail=1; fi
done
[ "$fail" = 0 ] && echo "GATE: PASS" || echo "GATE: FAIL"
exit "$fail"
