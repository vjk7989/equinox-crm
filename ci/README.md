# Change-aware CI/CD

`cloudbuild-smart.yaml` builds, tests and deploys only what changed since the last fully successful deploy.

## How it works

1. `ci/affected.mjs` (pure) hashes input groups of `sterlitee-demo/` (CRLF normalised): `app`, `functions`, `firestoreRules`, `firestoreIndexes`, `storageRules`, `rulesTests`, `scripts`. `firebase.json` is in every group.
2. `ci/plan.mjs` compares with `gs://regal-park-crm-build-src/state/deployed-hashes.json` and writes `.ci/plan.env`. No state file, or `_FORCE_ALL=true`, means everything.
3. Each step reads the plan and skips itself when not needed. Cloud Build cannot drop steps, so skipped steps still start (a few seconds each).
4. The `deploy` step runs `firebase deploy --only <computed list>`. `open-callables` runs only if functions deployed.
5. `record-deployed` is the last step. It uploads the new hashes only if every earlier step passed, so a failure marks nothing deployed.
6. `node_modules` is cached as tarballs in `gs://.../cache/node_modules-<lockfile hash>.tgz` (root and functions separately).

Content hashes work the same for local `gcloud builds submit` and for a GitHub trigger on `main`, so there is no git-SHA mode.

| Changed group | Build | Tests | Deploy |
|---|---|---|---|
| app | `npm run build` (tsc + vite) | `vitest run` (excluding functions, scripts, tests) | hosting |
| questionnaire | `npm run q:build` | none | hosting:questionnaire (app deploys as hosting:crm; questions.json also redeploys functions) |
| functions | install + `tsc` | `vitest run functions/src` | functions, then open-callables |
| firestoreRules / firestoreIndexes / storageRules | none | rules tests (optional) | `firestore:rules` / `firestore:indexes` / `storage` |
| rulesTests | none | rules tests (optional) | none |
| scripts | none | `vitest run scripts` | none |

## Rules tests

The rules tests run on deploy when rules or their tests changed (`_RULES_TESTS=skip` is the kill switch). `ci/install-java.sh` fetches a Temurin JRE 21 because `node:22` has none; the emulator jars are cached in the state bucket like `node_modules`. Run locally with `npm run test:rules`.

In Cloud Build they run as three parallel shards (`test-rules-1..3`, `ci/rules-shard.sh <i> 3`): whole files split by size (`ci/rules-shards.mjs`), each shard on its own emulator ports, HOME and JRE. Only shard 1 saves the emulator cache.

## Callables and first deploys

`ci/plan.mjs` derives the public (onCall/onRequest) function list from `functions/src/index.ts` (`ci/callables.mjs`, follows `export *`) and passes it as `PLAN_CALLABLES`; open-callables and nothing else needs a list edit when you add a callable.

firebase-tools always requests an allUsers invoker binding when it creates a callable (the `invoker` option is ignored for `onCall`), which the deployer cannot set. `deploy` therefore tolerates a failure whose errors are all `Failed to set invoker function X` (`ci/invoker-errors.mjs`, fails closed on anything else); `open-callables` opens the new services and `deploy-converge` re-runs the same deploy to finish it.

## Cloud gate (nothing heavy on the PC)

`bash ci/cloud-gate.sh [vitest-filter]` (or `npm run gate` in `sterlitee-demo`) uploads the tree and runs `cloudbuild-gate.yaml` on E2_HIGHCPU_8: build (tsc + vite), functions build, q:build, the three vitest suites and the rules tests, in parallel. A filter runs only tsc plus `vitest run <filter>`. Each call is its own build on its own VM, tagged with the branch/worktree name, so several can run at once. The cache is read-only there; only the deploy pipeline refreshes it. It prints a PASS/FAIL line per step and exits non-zero on failure. Logs go to `gs://regal-park-crm-build-src/gate-logs`.

## Run locally

```
gcloud builds submit . --project regal-park-crm --config cloudbuild-smart.yaml \
  --ignore-file=ci/gcloudignore --gcs-source-staging-dir=gs://regal-park-crm-build-src/source \
  --service-account=projects/regal-park-crm/serviceAccounts/cloudbuild-deployer@regal-park-crm.iam.gserviceaccount.com \
  --region=asia-south1 --substitutions=_FORCE_ALL=false
```

Force a full run with `_FORCE_ALL=true`. Preview the plan without building: `cd sterlitee-demo && node ../ci/plan.mjs . /tmp/ci-out <deployed-hashes.json>`.

## GitHub auto-deploy

Repo: https://github.com/vjk7989/equinox-crm (private; moved from buckleson/equinox-crm).

Push to `main` -> GitHub webhook -> Cloud Build webhook trigger `deploy-main` (asia-south1) -> clones main with a read-only deploy key (Secret Manager `github-deploy-key`) -> `gcloud builds submit` of `cloudbuild-smart.yaml` -> smart pipeline. Every push to main starts it; the plan step skips what did not change. Its inline config is `ci/deploy-main-trigger.yaml` (header explains how to update the trigger). No GitHub Actions are used.

Force everything:
```
gcloud builds triggers run deploy-main --region asia-south1 --project regal-park-crm --substitutions=_FORCE_ALL=true
```
If `run` rejects the webhook trigger, use the local submit above with `_FORCE_ALL=true`.

## Limits

- Local submits can race with a webhook-triggered build on the state file (last writer wins). Webhook runs are not serialized either; avoid pushing twice in quick succession.
- Root dependency changes (`package.json`/lockfile) count as `app` only. Use `_FORCE_ALL=true` if they affect functions tests.
- To reset state: delete `state/deployed-hashes.json` in the bucket.

## Function deploy batching and quota retry
`deploy` and `deploy-converge` run `ci/deploy-functions.mjs`. firebase-tools has no deploy-concurrency setting (executors are fixed at 40 function / 2 Cloud Run operations), so functions deploy in batches of 20 (`DEPLOY_BATCH_SIZE`) with a 30 s pause (`DEPLOY_BATCH_PAUSE_S`); function names come from the built manifest. Failures that are only invoker errors or Google quota errors ("Quota Exceeded", Cloud Run CPU quota, 429 rate limits) are tolerated: quota-failed functions are redeployed after 75 s (`DEPLOY_QUOTA_WAIT_S`), up to 3 rounds (`DEPLOY_QUOTA_ROUNDS`); invoker failures go to open-callables, then converge redeploys just those. Anything else fails the build (`classifyDeployFailure` in `ci/invoker-errors.mjs`). Hosting and rules deploy after the functions. Preview: `cd sterlitee-demo && node ../ci/deploy-functions.mjs deploy --plan "hosting:crm,functions" --dry-run`.
