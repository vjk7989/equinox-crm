#!/usr/bin/env bash
# Usage: ci/run.sh <PLAN_FLAG> <command...>  -- runs the command only if the plan flag is 1.
set -euo pipefail
flag="$1"; shift
# shellcheck disable=SC1091
source /workspace/.ci/plan.env
if [ "${!flag}" = "1" ]; then
  exec "$@"
fi
echo "skip ($flag=0): $*"
