# Change-aware CI/CD (GitHub Actions)

`.github/workflows/ci.yml` tests every PR and push to `main` and deploys on push to `main` (or a manual run from `main`). Only what changed since the last fully successful deploy is built, tested and deployed. `cloudbuild-*.yaml` and the Cloud Build trigger are legacy and are removed after the first green GitHub deploy (list at the end).

## Job graph

```
plan -> build-app / build-functions / build-questionnaire   (parallel)
     -> test-app / test-functions / test-scripts            (parallel)
     -> test-rules (matrix: shard 1, 2, 3)                   (parallel, Java 21 + cached emulators)
all of the above -> deploy (main only, concurrency deploy-main, never cancelled)
```

A job whose plan flag is 0 is skipped (costs no minutes). Skipped jobs do not block `deploy`; a failed one does. PR runs get no Google credentials (the deploy job is the only one with `id-token: write`).

## State record: git tag `deployed/main`

The last fully deployed commit is the git tag `deployed/main`, moved by the last step of the deploy job (so a failed gate or deploy marks nothing deployed). `ci/plan-from-git.sh` extracts that commit's `sterlitee-demo/` tree, hashes it with `ci/plan.mjs`, and compares with the current tree (same group hashes as before). No tag, or `full` input / `FORCE_ALL=true`: everything. PRs and local runs plan against the same tag, so they test at least what the next deploy will deploy. Before deploying, the job asks the GitHub API whether its commit is behind the tag; if so (a newer push deployed first) it does nothing, so older code never overwrites newer.

Seed the tag once to avoid a full first deploy (use the commit Cloud Build last deployed): `git tag deployed/main <sha> && git push origin deployed/main`. Reset state: `git push --delete origin deployed/main`.

## How it works

1. `ci/affected.mjs` (pure) hashes input groups of `sterlitee-demo/` (CRLF normalised): `app`, `functions`, `questionnaire`, `progress`, `firestoreRules`, `firestoreIndexes`, `storageRules`, `rulesTests`, `scripts`. `firebase.json` is in every group.
2. The `plan` job runs `ci/plan-from-git.sh` and exposes the flags as job outputs; `plan.env`/`plan.json` go to the deploy job as an artifact.
3. The deploy job downloads the built `dist` and `questionnaire/dist`, authenticates with Workload Identity Federation (`google-github-actions/auth`, no keys), and runs `ci/deploy-functions.mjs deploy` (hosting crm/questionnaire/progress, firestore rules/indexes, storage, functions), then open-callables, `deploy-converge`, smoke checks, and finally moves the tag. Its job summary lists targets, step timings and the plan.
4. `node_modules` (root and functions) are cached by lockfile hash (`.github/actions/setup-deps`); emulator jars are cached by root lockfile hash. Node 22 (matches functions `engines`).
5. Path filter: pushes and PRs touching only files outside `sterlitee-demo/`, `ci/`, `.github/` do not start a run (the tag diff catches them up next time). PR runs superseded by a newer push are cancelled.

| Changed group | Build | Tests | Deploy |
|---|---|---|---|
| app | `npm run build` (tsc + vite) | `vitest run` (excluding functions, scripts, tests) | hosting |
| questionnaire | `npm run q:build` | app and functions suites | hosting:questionnaire (questions.json also redeploys functions) |
| functions | `tsc` | `vitest run functions/src` | functions, then open-callables |
| firestoreRules / firestoreIndexes / storageRules | none | rules tests | `firestore:rules` / `firestore:indexes` / `storage` |
| rulesTests | none | rules tests | none |
| scripts | functions build | `vitest run scripts` | none |

## Rules tests

Three parallel jobs (`ci/rules-shard.sh <i> 3`): whole files split by size (`ci/rules-shards.mjs`), each on its own emulator ports. They need Java 21+ (`actions/setup-java` temurin 21 in CI). Single-process locally: `npm run test:rules` in `sterlitee-demo`.

## Callables and first deploys

`ci/plan.mjs` derives the public (onCall/onRequest) function list from `functions/src/index.ts` (`ci/callables.mjs`, follows `export *`) and passes it as `PLAN_CALLABLES`; open-callables needs no list edit when you add a callable.

firebase-tools always requests an allUsers invoker binding when it creates a callable (the `invoker` option is ignored for `onCall`), which the deployer cannot set. `deploy` therefore tolerates a failure whose errors are all `Failed to set invoker function X` (`ci/invoker-errors.mjs`, fails closed on anything else); open-callables opens the new services and `deploy-converge` re-runs the same deploy to finish it.

## Run locally (this PC)

```
bash ci/local-gate.sh                 # what changed since deployed/main, one job at a time
bash ci/local-gate.sh --full          # everything
bash ci/local-gate.sh --no-rules      # skip emulator tests (no Java 21)
bash ci/local-gate.sh <vitest-filter> # tsc + vitest run <filter>
```

`npm run gate` in `sterlitee-demo` is the same. It uses `NODE_OPTIONS=--max-old-space-size=3072` and `--maxWorkers=1`, and prints PASS/FAIL/skip per job. Preview only the plan: `bash ci/plan-from-git.sh sterlitee-demo .ci`. Preview a deploy: `cd sterlitee-demo && node ../ci/deploy-functions.mjs deploy --plan "hosting:crm,functions" --dry-run`.

Force a full test and deploy: Actions > ci > Run workflow > `full`, or `gh workflow run ci.yml --ref main -f full=true`.

## Actions minutes (private repo, 2,000 free min/month, billed per job rounded up to a minute)

Estimates, not measured: a full run is about 20 min (plan 1, builds 3x2, tests 3x2, rules 3x3, deploy 5 to 15). A typical app-only push is about 7, a functions push about 12, a rules-only push about 8, a docs-only push 0 (path filter). Roughly 150 typical pushes a month fit the free tier. Refine after the first runs from the Actions usage page.

## Limits

- Root dependency changes (`package.json`/lockfile) count as `app` only. Use the `full` input if they affect functions tests.
- Pins are commit SHAs of the major tags (`# v4`); bump them deliberately.

## Function deploy batching and quota retry
`deploy` and `deploy-converge` run `ci/deploy-functions.mjs`. firebase-tools has no deploy-concurrency setting (executors are fixed at 40 function / 2 Cloud Run operations), so functions deploy in batches of 20 (`DEPLOY_BATCH_SIZE`) with a 30 s pause (`DEPLOY_BATCH_PAUSE_S`); function names come from the built manifest. Failures that are only invoker errors or Google quota errors ("Quota Exceeded", Cloud Run CPU quota, 429 rate limits) are tolerated: quota-failed functions are redeployed after 75 s (`DEPLOY_QUOTA_WAIT_S`), up to 3 rounds (`DEPLOY_QUOTA_ROUNDS`); invoker failures go to open-callables, then converge redeploys just those. Anything else fails the build (`classifyDeployFailure` in `ci/invoker-errors.mjs`). Hosting and rules deploy after the functions. Preview: `cd sterlitee-demo && node ../ci/deploy-functions.mjs deploy --plan "hosting:crm,functions" --dry-run`.


## Legacy Cloud Build (to be deleted)

`cloudbuild-smart.yaml`, `cloudbuild-gate.yaml`, `ci/deploy-main-trigger.yaml`, `ci/run.sh`, `ci/cache.sh`, `ci/gate-step.sh`, `ci/gate-summary.sh`, `ci/gcloudignore` and `ci/install-java.sh` only serve Cloud Build. Do not run both pipelines: disable the `deploy-main` trigger before the first GitHub deploy, or two deploys race.
