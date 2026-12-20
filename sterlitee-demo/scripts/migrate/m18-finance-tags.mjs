// M18: stamps unitId (from the booking) on old receipts, demands and documents so finance records can be tagged by unit.
// Dry-run by default; --apply --backup=gs://... writes (see lib.mjs).
//  - Only unitId is written, and only where it is missing. A record whose booking is gone or has no unit is reported, never guessed.
import { pathToFileURL } from 'node:url'
import { createClient, PROJECT_ID, runMigration, toFields } from './lib.mjs'

export const ID = 'm18-finance-tags'
export const COLLECTIONS = ['crm_receipts', 'crm_demands', 'crm_documents']
const text = value => (typeof value === 'string' ? value.trim() : '')

const patch = (path, data) => ({
  update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/${path}`, fields: toFields(data) },
  updateMask: { fieldPaths: Object.keys(data) },
})

/** Pure. records: { [collection]: [{ id, data }] }, bookings: [{ id, data }]. */
export function buildPlan({ records, bookings }) {
  const unitOf = new Map(bookings.map(booking => [booking.id, text(booking.data.unitId)]))
  const writes = []
  const report = { byCollection: {}, unmatched: [] }
  for (const collection of COLLECTIONS) {
    const stats = { scanned: 0, alreadyTagged: 0, stamped: 0, unmatched: 0 }
    for (const row of records[collection] ?? []) {
      stats.scanned += 1
      if (text(row.data.unitId)) { stats.alreadyTagged += 1; continue }
      const bookingId = text(row.data.bookingId)
      const unitId = unitOf.get(bookingId)
      if (!unitId) {
        stats.unmatched += 1
        report.unmatched.push({ collection, id: row.id, bookingId, reason: !bookingId ? 'no booking' : unitOf.has(bookingId) ? 'booking has no unit' : 'booking not found' })
        continue
      }
      stats.stamped += 1
      writes.push(patch(`${collection}/${row.id}`, { unitId }))
    }
    report.byCollection[collection] = stats
  }
  return { report, writes }
}

async function main(argv) {
  const result = await runMigration(ID, argv, async client => {
    const [bookings, ...lists] = await Promise.all([client.list('crm_bookings', ['unitId']), ...COLLECTIONS.map(collection => client.list(collection, ['bookingId', 'unitId']))])
    return buildPlan({ bookings, records: Object.fromEntries(COLLECTIONS.map((collection, index) => [collection, lists[index]])) })
  }, { client: createClient() })
  const { report } = result
  console.log(`mode: ${report.mode}  writes: ${report.writeCount}  applied: ${result.applied}`)
  console.log(`by collection: ${JSON.stringify(report.byCollection)}  unmatched: ${report.unmatched.length}`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
