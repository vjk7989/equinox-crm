// M23: records the partner of every existing lead that has one, so that with first-partner approval on, a lead
// without a record can be taken as not yet approved. Run it (even with nothing to write) before turning approval on.
// Dry-run by default; --apply --backup=gs://... writes (see lib.mjs). Deploy the partner record trigger first.
import { pathToFileURL } from 'node:url'
import { createClient, PROJECT_ID, runMigration, toFields } from './lib.mjs'

export const ID = 'm23-partner-records'

/** Pure. leads: [{ id, data }], records: [{ id }]. Leads already recorded are left alone. */
export function buildPlan({ leads, records, now = new Date() }) {
  const recorded = new Set(records.map(record => record.id))
  const writes = []
  const report = { scanned: leads.length, withPartner: 0, alreadyRecorded: 0, toCreate: 0 }
  for (const { id, data } of leads) {
    // As writtenPartner in functions/src/partners/verifiedLib.ts.
    const partner = typeof data.partner === 'string' ? data.partner.trim() : ''
    if (!partner) continue
    report.withPartner += 1
    if (recorded.has(id)) {
      report.alreadyRecorded += 1
      continue
    }
    report.toCreate += 1
    writes.push({
      update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/lead_partners/${id}`, fields: toFields({ partner, how: 'backfill', by: '', at: now.toISOString() }) },
      // Never over a record the trigger made meanwhile.
      currentDocument: { exists: false },
    })
  }
  return { report, writes }
}

const ATTEMPTS = 5
const isStale = error => / -> (404|409) |FAILED_PRECONDITION|ALREADY_EXISTS/.test(error.message)

const plan = async client => buildPlan({ leads: await client.list('crm_leads', ['partner']), records: await client.list('lead_partners', ['how']) })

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
  console.log(`leads scanned: ${report.scanned}, with a partner: ${report.withPartner}, already recorded: ${report.alreadyRecorded}, to record: ${report.toCreate}`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
