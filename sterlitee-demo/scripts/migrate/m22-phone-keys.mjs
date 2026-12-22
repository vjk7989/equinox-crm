// M22: sets phoneKey and altPhoneKey on existing leads where missing or wrong, so numbers are found by indexed queries.
// Dry-run by default; --apply --backup=gs://... writes (see lib.mjs). The lead triggers run once for every lead written.
import { pathToFileURL } from 'node:url'
import { createClient, PROJECT_ID, runMigration, toFields } from './lib.mjs'

export const ID = 'm22-phone-keys'
// As phoneKey in functions/src/leadIntake.ts.
export const phoneKey = raw => String(raw ?? '').replace(/\D/g, '').slice(-10)
const KEYS = { phoneKey: 'phone', altPhoneKey: 'altPhone' }

/** Pure. leads: [{ id, data, updateTime? }]. Leads whose keys are already right are skipped. */
export function buildPlan({ leads }) {
  const writes = []
  const report = { scanned: leads.length, leadsToFix: 0, phoneKey: { missing: 0, wrong: 0 }, altPhoneKey: { missing: 0, wrong: 0 }, triggerWillStampFirstSource: 0 }
  for (const { id, data, updateTime } of leads) {
    const changed = {}
    for (const [field, source] of Object.entries(KEYS)) {
      const key = phoneKey(data[source])
      const stored = String(data[field] ?? '')
      if (stored === key) continue
      report[field][stored ? 'wrong' : 'missing'] += 1
      changed[field] = key
    }
    if (!Object.keys(changed).length) continue
    report.leadsToFix += 1
    // Not written here: the existing lead trigger adds it on any write to a lead that has a source and no first source.
    if (!String(data.firstSource ?? '').trim() && String(data.source ?? '').trim()) report.triggerWillStampFirstSource += 1
    writes.push({
      update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/crm_leads/${id}`, fields: toFields(changed) },
      updateMask: { fieldPaths: Object.keys(changed) },
      // Refuses a row changed or deleted since it was read.
      currentDocument: updateTime ? { updateTime } : { exists: true },
    })
  }
  return { report, writes }
}

const ATTEMPTS = 5
const isStale = error => / -> (404|409) |FAILED_PRECONDITION/.test(error.message)

const plan = async client => buildPlan({ leads: await client.list('crm_leads', ['phone', 'altPhone', 'phoneKey', 'altPhoneKey', 'source', 'firstSource']) })

// A refused batch writes nothing and no marker, so plan again from what is there now.
async function migrate(argv) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await runMigration(ID, argv, plan, { client: createClient() })
    } catch (error) {
      if (attempt === ATTEMPTS || !isStale(error)) throw error
    }
  }
}

async function main(argv) {
  const result = await migrate(argv)
  const { report } = result
  console.log(`mode: ${report.mode}  writes: ${report.writeCount}  applied: ${result.applied}`)
  console.log(`leads scanned: ${report.scanned}, to fix: ${report.leadsToFix}, phoneKey: ${JSON.stringify(report.phoneKey)}, altPhoneKey: ${JSON.stringify(report.altPhoneKey)}`)
  console.log(`first source the lead trigger will also stamp: ${report.triggerWillStampFirstSource}`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
