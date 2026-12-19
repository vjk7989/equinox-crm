// M7: seed the Phase 2 lead-status fields into the live lead_settings. Dry-run by default; --apply --backup=gs://... writes (see lib.mjs).
// From src/crm/leadSettingsDefaults.json: needsLossReason + reactivatable (Not interested, Lost), probability + bookInMonths (open statuses).
// Statuses match by id; a field the status already has (any value) is never touched, and defaults ids missing live are reported.
// One field-masked patch with updatedBy 'system:phase2'; a re-run finds nothing to change.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createClient, PROJECT_ID, runMigration, toFields } from './lib.mjs'

export const ID = 'm7-phase2-settings'
export const BY = 'system:phase2'
export const FIELDS = ['needsLossReason', 'reactivatable', 'probability', 'bookInMonths']
const DEFAULTS_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'crm', 'leadSettingsDefaults.json')

const patch = (path, data) => ({
  update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/${path}`, fields: toFields(data) },
  updateMask: { fieldPaths: Object.keys(data) },
})

export const loadDefaults = () => JSON.parse(readFileSync(DEFAULTS_PATH, 'utf8')).statuses

export function buildPlan({ leadSettings }, defaults = loadDefaults(), now = new Date()) {
  const report = { settingsFound: Boolean(leadSettings?.doc), seeded: [], alreadySet: 0, missingLive: [] }
  const live = leadSettings?.doc?.statuses
  if (!Array.isArray(live)) return { report, writes: [] }
  const wanted = defaults.filter(status => FIELDS.some(field => field in status))
  for (const status of wanted) if (!live.some(item => item.id === status.id)) report.missingLive.push(status.id)
  const next = live.map(status => {
    const seed = wanted.find(item => item.id === status.id)
    if (!seed) return status
    const add = {}
    for (const field of FIELDS) {
      if (!(field in seed)) continue
      if (field in status) report.alreadySet += 1
      else add[field] = seed[field]
    }
    if (!Object.keys(add).length) return status
    report.seeded.push({ id: status.id, label: status.label, add })
    return { ...status, ...add }
  })
  const writes = report.seeded.length
    ? [patch('shared_documents/lead_settings', { doc: { ...leadSettings.doc, statuses: next, updatedAt: now.getTime() }, updatedAt: now.getTime(), updatedBy: BY })]
    : []
  return { report, writes }
}

async function main(argv) {
  const result = await runMigration(ID, argv, async client => buildPlan({ leadSettings: await client.get('shared_documents/lead_settings') }), { client: createClient() })
  console.log(JSON.stringify(result.report, null, 2))
  console.log(`applied: ${result.applied}\nreport: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
