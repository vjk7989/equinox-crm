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
| app | `npm run build` (tsc + vite) | `vitest run src` | hosting |
| functions | install + `tsc` | `vitest run functions/src` | functions, then open-callables |
| firestoreRules / firestoreIndexes / storageRules | none | rules tests (optional) | `firestore:rules` / `firestore:indexes` / `storage` |
| rulesTests | none | rules tests (optional) | none |
| scripts | none | `vitest run scripts` | none |

## Rules tests

`node:22` has no Java, which the emulators need. By default (`_RULES_TESTS=skip`) CI skips them, as `npm test` already did. Run them locally before changing rules: `npm run test:rules`. `_RULES_TESTS=run` installs a JRE via apt in that step (adds roughly 30-60 s, untested here).

## Run locally

```
gcloud builds submit . --project regal-park-crm --config cloudbuild-smart.yaml \
  --ignore-file=ci/gcloudignore --gcs-source-staging-dir=gs://regal-park-crm-build-src/source \
  --service-account=projects/regal-park-crm/serviceAccounts/cloudbuild-deployer@regal-park-crm.iam.gserviceaccount.com \
  --region=asia-south1 --substitutions=_FORCE_ALL=false
```

Force a full run with `_FORCE_ALL=true`. Preview the plan without building: `cd sterlitee-demo && node ../ci/plan.mjs . /tmp/ci-out <deployed-hashes.json>`.

## GitHub auto-deploy

`.github/workflows/deploy.yml` runs on push to `main` (paths: sterlitee-demo, ci, cloudbuild-smart.yaml, the workflow). It authenticates with Workload Identity Federation as `gh-actions-trigger` (no secrets) and runs the same synchronous `gcloud builds submit`, so build failures fail the GitHub run. Force everything via Actions > deploy > Run workflow > force_all. Runs queue (concurrency group `deploy`), which also protects the state file from races.

## Limits

- Builds started locally while a GitHub run is active can race on the state file (last writer wins).
- Root dependency changes (`package.json`/lockfile) count as `app` only. Use `_FORCE_ALL=true` if they affect functions tests.
- To reset state: delete `state/deployed-hashes.json` in the bucket.
