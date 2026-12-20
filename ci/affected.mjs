import { createHash } from 'node:crypto'

// Paths are relative to sterlitee-demo/. A trailing "/" means "every file under".
// firebase.json is in every group: changing it can change what any deploy does.
const COMMON = ['firebase.json']

export const GROUPS = {
  app: [
    'src/', 'public/', 'index.html', 'vite.config.ts', 'tsconfig.json',
    'vitest.config.mjs', 'package.json', 'package-lock.json',
  ],
  // questions.json is bundled into the functions at build (qConfig fallback)
  functions: ['functions/src/', 'functions/package.json', 'functions/package-lock.json', 'functions/tsconfig.json', 'functions/copy-bank.cjs', 'questionnaire/questions.json', 'questionnaire/sample.json'],
  // the public questionnaire site (its build shares the root node_modules)
  questionnaire: ['questionnaire/', 'functions/src/qLib.ts'],
  // the read-only client progress site (static; progress/build.mjs output is committed)
  progress: ['progress/'],
  firestoreRules: ['firestore.rules'],
  firestoreIndexes: ['firestore.indexes.json'],
  storageRules: ['storage.rules'],
  rulesTests: ['tests/rules/', 'vitest.rules.config.mjs'],
  scripts: ['scripts/'],
}

export const GROUP_NAMES = Object.keys(GROUPS)

export function belongsTo(path, group) {
  return [...GROUPS[group], ...COMMON].some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p))
}

// CRLF -> LF so a Windows upload and a Linux checkout hash the same.
export function normalizeContent(content) {
  const text = Buffer.isBuffer(content) ? content.toString('utf8') : String(content)
  return text.replace(/\r\n/g, '\n')
}

// files: Map<relativePath, string|Buffer>. Returns { group: sha256 hex }.
export function computeHashes(files) {
  const paths = [...files.keys()].sort()
  const hashes = {}
  for (const group of GROUP_NAMES) {
    const h = createHash('sha256')
    for (const path of paths.filter((p) => belongsTo(p, group))) {
      h.update(`${path}\0${normalizeContent(files.get(path))}\0`)
    }
    hashes[group] = h.digest('hex')
  }
  return hashes
}

export function changedGroups(current, deployed, forceAll = false) {
  if (forceAll || !deployed) return new Set(GROUP_NAMES)
  return new Set(GROUP_NAMES.filter((g) => current[g] !== deployed[g]))
}

// Decides which Cloud Build steps do work. Pure: no I/O.
export function computePlan(current, deployed, { forceAll = false } = {}) {
  const changed = changedGroups(current, deployed, forceAll)
  const has = (g) => changed.has(g)

  const deploy = []
  if (has('app')) deploy.push('hosting:crm')
  if (has('questionnaire')) deploy.push('hosting:questionnaire')
  if (has('progress')) deploy.push('hosting:progress')
  if (has('firestoreRules')) deploy.push('firestore:rules')
  if (has('firestoreIndexes')) deploy.push('firestore:indexes')
  if (has('storageRules')) deploy.push('storage')
  if (has('functions')) deploy.push('functions')

  const plan = {
    changed: [...changed],
    // tsc (typecheck) runs inside both builds
    buildApp: has('app'),
    // scripts/migrate tests require functions/lib, so a scripts change builds (and installs) functions too; deploy is unaffected
    buildFunctions: has('functions') || has('scripts'),
    buildQuestionnaire: has('questionnaire'),
    // the site tests live under questionnaire/ and share qLib with the functions, so either side's tests run for a questionnaire change
    testApp: has('app') || has('questionnaire'),
    testFunctions: has('functions') || has('questionnaire'),
    testScripts: has('scripts'),
    testRules: has('firestoreRules') || has('storageRules') || has('rulesTests'),
    deploy,
    openCallables: has('functions'),
  }
  plan.installFunctions = plan.buildFunctions || plan.testFunctions
  plan.install = plan.buildApp || plan.buildFunctions || plan.buildQuestionnaire || plan.testScripts || plan.testRules || deploy.length > 0
  plan.nothingToDo = !plan.install
  plan.firebaseOnly = deploy.join(',')
  return plan
}

// Flat KEY=value lines the bash steps can `source`.
export function planToEnv(plan) {
  const flag = (b) => (b ? '1' : '0')
  return [
    `PLAN_INSTALL=${flag(plan.install)}`,
    `PLAN_INSTALL_FUNCTIONS=${flag(plan.installFunctions)}`,
    `PLAN_BUILD_APP=${flag(plan.buildApp)}`,
    `PLAN_BUILD_FUNCTIONS=${flag(plan.buildFunctions)}`,
    `PLAN_BUILD_QUESTIONNAIRE=${flag(plan.buildQuestionnaire)}`,
    `PLAN_TEST_APP=${flag(plan.testApp)}`,
    `PLAN_TEST_FUNCTIONS=${flag(plan.testFunctions)}`,
    `PLAN_TEST_SCRIPTS=${flag(plan.testScripts)}`,
    `PLAN_TEST_RULES=${flag(plan.testRules)}`,
    `PLAN_OPEN_CALLABLES=${flag(plan.openCallables)}`,
    `PLAN_DEPLOY=${plan.firebaseOnly}`,
    '',
  ].join('\n')
}
