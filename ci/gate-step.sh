#!/usr/bin/env bash
# Usage: ci/gate-step.sh <all|full|filter> <name> <command...>
# Runs the command and records "<rc> <seconds>" in /workspace/.gate/<name>; always exits 0, so parallel steps all finish
# and ci/gate-summary.sh reports every failure together. full = skipped when GATE_FILTER is set; filter = only then.
mode="$1"; name="$2"; shift 2
mkdir -p /workspace/.gate
if { [ "$mode" = full ] && [ -n "${GATE_FILTER:-}" ]; } || { [ "$mode" = filter ] && [ -z "${GATE_FILTER:-}" ]; }; then
  echo "skip x" > "/workspace/.gate/$name"; echo "skip $name ($mode, filter='${GATE_FILTER:-}')"; exit 0
fi
start=$SECONDS
"$@"; rc=$?
echo "$rc $((SECONDS - start))" > "/workspace/.gate/$name"
echo "== $name finished rc=$rc"
exit 0
