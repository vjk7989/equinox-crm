#!/usr/bin/env bash
# Usage: bash ci/cloud-gate.sh [vitest-filter...]
# Full gate in Cloud Build from this working tree (nothing heavy runs locally). With a filter: tsc + `vitest run <filter>` only.
# Each call is an isolated build on its own VM, tagged with the worktree/branch name, so several can run at once.
set -euo pipefail
cd "$(dirname "$0")/.."
run="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
[ -n "$run" ] && [ "$run" != HEAD ] || run="$(basename "$PWD")"
run="$(printf '%s' "$run" | tr 'A-Z/' 'a-z-' | tr -c 'a-z0-9_.\n-' '-' | cut -c1-40)"
exec gcloud builds submit . --project regal-park-crm --region asia-south1 --config cloudbuild-gate.yaml \
  --ignore-file=ci/gcloudignore --gcs-source-staging-dir=gs://regal-park-crm-build-src/source \
  --service-account=projects/regal-park-crm/serviceAccounts/cloudbuild-deployer@regal-park-crm.iam.gserviceaccount.com \
  --substitutions="_RUN=$run,_FILTER=$*"
