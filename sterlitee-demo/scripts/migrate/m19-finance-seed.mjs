// M19: seeds finance settings, commission clawback and the departments list from the questionnaire answers.
// Dry-run by default; --apply --backup=gs://... writes (see lib.mjs).
//  - Merge only: a value the admin already stored is never replaced; "Not sure" answers are skipped.
//  - Answers from several respondents are read oldest first, so the newest answer to a question wins.
// Reports hold counts and setting paths only.
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PROJECT_ID, createClient, runMigration, toFields } from './lib.mjs'
export const ID = 'm19-finance-seed'
export const BY = 'system:m19'
const HERE = dirname(fileURLToPath(import.meta.url))
const text = value => (typeof value === 'string' ? value.trim() : '')
const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value)

const CHOICES = {
  'finance.over-budget': [['finance', 'budget', 'overBudget'], { 'Just flag it': 'flag', 'Needs approval': 'approval', 'Blocked until budget is raised': 'block' }],
  'finance.budget-period': [['finance', 'budget', 'period'], { Monthly: 'month', Quarterly: 'quarter', Yearly: 'year' }],
  'finance.cash-horizon': [['finance', 'cash', 'horizonMonths'], { '3 months': 3, '6 months': 6, '12 months': 12 }],
  'finance.cost-alloc': [['finance', 'profit', 'costAlloc'], { 'Built-up area': 'bua', 'Equal share': 'equal', 'Sale value': 'saleValue', 'Not spread': 'none' }],
  'finance.cancel-charge': [['finance', 'refund', 'kind'], { 'Percentage of price': 'percent', 'Fixed amount': 'fixed', 'Token forfeited': 'token-forfeit', 'Depends on the stage': 'by-stage' }],
  'partners.comm-recover': [['commission', 'clawback', 'enabled'], { 'We deduct it from the next payout': true, 'We ask for it back': false, 'We do nothing': false }],
}
// Answered but not mappable: a commission rule needs a rate, so these become notes for the admin.
const NOTES = { 'partners.comm-basis': 'commission basis' }
const TDS_ID = /\((\d{3}[A-Z]?)\)/

const hasPath = (root, path) => path.reduce((node, key) => (isRecord(node) && key in node ? node[key] : undefined), root) !== undefined
function setPath(root, path, value) {
  let node = root
  for (const key of path.slice(0, -1)) node = isRecord(node[key]) ? node[key] : (node[key] = {})
  node[path.at(-1)] = value
}

/** Newest answer per question, as a string (single) or string array (multi). */
export function latestAnswers(responses) {
  const ordered = [...responses].sort((a, b) => text(a.data.updated).localeCompare(text(b.data.updated)))
  const out = {}
  for (const response of ordered) for (const [id, value] of Object.entries(isRecord(response.data.answers) ? response.data.answers : {})) out[id] = value
  return out
}
const picked = value => (Array.isArray(value) ? value : [value]).map(text).filter(item => item && !item.startsWith('Not sure'))
const itemId = label => `c-${createHash('sha1').update(label.toLowerCase()).digest('hex').slice(0, 8)}`

/** Pure. data = { responses, crmSettings, lists: { departments, tdsDefaults } }. Returns { report, writes }. */
export function buildPlan({ responses, crmSettings, lists }, now = new Date()) {
  const answers = latestAnswers(responses)
  const doc = structuredClone(crmSettings?.doc ?? {})
  const report = { responses: responses.length, set: [], keptAdminValue: [], departmentsAdded: 0, notes: [] }
  const apply = (id, path, value) => {
    if (hasPath(doc, path)) report.keptAdminValue.push(`${id} -> ${path.join('.')}`)
    else { setPath(doc, path, value); report.set.push(path.join('.')) }
  }
  for (const [id, [path, map]] of Object.entries(CHOICES)) {
    const [choice] = picked(answers[id])
    if (choice !== undefined && choice in map) apply(id, path, map[choice])
  }
  for (const [id, name] of Object.entries(NOTES)) for (const choice of picked(answers[id]).slice(0, 1)) report.notes.push(`${name} answered as ${choice}; set the rate in Settings`)
  const sections = picked(answers['finance.tds-sections']).map(label => TDS_ID.exec(label)?.[1]).filter(Boolean)
  if (sections.length && lists?.tdsDefaults) apply('finance.tds-sections', ['finance', 'tax', 'tdsSections'], lists.tdsDefaults.map(section => ({ ...section, active: sections.includes(section.id) })))
  const current = lists?.departments ?? []
  const have = new Set(current.map(item => text(item.label).toLowerCase()))
  const added = []
  for (const raw of picked(answers['finance.departments'])) {
    const label = raw.replace(/^Other:\s*/i, '').trim()
    if (!label || have.has(label.toLowerCase())) continue
    have.add(label.toLowerCase())
    added.push({ id: itemId(label), label, active: true })
  }
  report.departmentsAdded = added.length
  if (added.length) doc.lists = { ...(doc.lists ?? {}), departments: [...current, ...added] }
  const changed = report.set.length > 0 || added.length > 0
  const writes = changed ? [{
    update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/shared_documents/crm_settings`, fields: toFields({ doc, updatedAt: now.getTime(), updatedBy: BY }) },
    updateMask: { fieldPaths: ['doc', 'updatedAt', 'updatedBy'] },
  }] : []
  return { report, writes }
}

function libOf() {
  const require = createRequire(import.meta.url)
  const base = join(HERE, '..', '..', 'functions', 'lib', 'crm')
  return { lists: require(join(base, 'listsLib.js')), finance: require(join(base, 'financeSettingsLib.js')) }
}

async function main(argv) {
  const result = await runMigration(ID, argv, async client => {
    const [responses, crmSettings] = await Promise.all([client.list('questionnaire_responses', ['answers', 'updated']), client.get('shared_documents/crm_settings')])
    const { lists, finance } = libOf()
    const plan = buildPlan({ responses, crmSettings, lists: { departments: lists.sanitizeLists(crmSettings?.doc?.lists).departments, tdsDefaults: finance.DEFAULT_TDS_SECTIONS } })
    return { report: plan.report, writes: plan.writes }
  }, { client: createClient() })
  const { report } = result
  console.log(`mode: ${report.mode}  writes: ${report.writeCount}  applied: ${result.applied}`)
  console.log(`set: ${report.set.join(', ') || '-'}  kept admin values: ${report.keptAdminValue.length}  departments added: ${report.departmentsAdded}`)
  for (const note of report.notes) console.log(`note: ${note}`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
