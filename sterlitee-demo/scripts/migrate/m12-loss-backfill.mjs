// M12: back-fills lostAt on old lost leads so the Lost widget counts them (reason stays blank = "No reason recorded").
// Dry-run by default; --apply --backup=gs://... writes (see lib.mjs).
//  - A loss status is one with needsLossReason (False enquiry gets that flag here, so new False-enquiry changes ask for a reason, bulk too).
//  - Only leads in a loss status with no lostAt are touched. lostAt = time of the last status change into that status,
//    else migratedAt, else created. lossFrom '' only when unset. lossReason, status and an existing lostAt are never written.
import { pathToFileURL } from 'node:url'
import { createClient, PROJECT_ID, runMigration, toFields } from './lib.mjs'

export const ID = 'm12-loss-backfill'
export const BY = 'system:m12'
export const FALSE_ENQUIRY_ID = 'pre-false-enquiry'
const text = value => (typeof value === 'string' ? value.trim() : '')
const ms = value => { const time = new Date(value).getTime(); return text(value) && Number.isFinite(time) ? time : NaN }

const patch = (path, data) => ({
  update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/${path}`, fields: toFields(data) },
  updateMask: { fieldPaths: Object.keys(data) },
})

/** Pure. Returns { at, from } for one lead: where the lostAt value came from is reported, never the value's source text. */
export function lostAtFor(lead, activities) {
  const times = activities
    .filter(item => item.data.lead_id === lead.id && item.data.kind === 'status' && item.data.meta?.to === lead.data.status)
    .map(item => ms(item.data.at)).filter(Number.isFinite)
  if (times.length) return { at: new Date(Math.max(...times)).toISOString(), from: 'activity' }
  for (const key of ['migratedAt', 'created']) if (Number.isFinite(ms(lead.data[key]))) return { at: new Date(ms(lead.data[key])).toISOString(), from: key }
  return null
}

export function buildPlan({ leads, activities, leadSettings }, now = new Date()) {
  const writes = []
  const statuses = Array.isArray(leadSettings?.doc?.statuses) ? leadSettings.doc.statuses : []
  const flagged = statuses.find(status => status.id === FALSE_ENQUIRY_ID && status.needsLossReason !== true)
  const lossIds = new Set(statuses.filter(status => status.needsLossReason === true || status.id === FALSE_ENQUIRY_ID).map(status => status.id))
  const report = { lossStatuses: [...lossIds], candidates: 0, backfilled: [], skipped: { alreadyHasLostAt: 0, noDate: 0 }, bySource: { activity: 0, migratedAt: 0, created: 0 }, falseEnquiryNeedsReason: Boolean(flagged) }
  for (const lead of leads) {
    if (!lossIds.has(lead.data.status)) continue
    if (text(lead.data.lostAt)) { report.skipped.alreadyHasLostAt += 1; continue }
    report.candidates += 1
    const found = lostAtFor(lead, activities)
    if (!found) { report.skipped.noDate += 1; continue }
    const data = { lostAt: found.at, updatedBy: BY }
    if (lead.data.lossFrom === undefined || lead.data.lossFrom === null) data.lossFrom = ''
    report.bySource[found.from] += 1
    report.backfilled.push(lead.id)
    writes.push(patch(`crm_leads/${lead.id}`, data))
  }
  if (flagged) {
    const doc = { ...leadSettings.doc, statuses: statuses.map(status => (status.id === FALSE_ENQUIRY_ID ? { ...status, needsLossReason: true } : status)), updatedAt: now.getTime() }
    writes.push(patch('shared_documents/lead_settings', { doc, updatedAt: now.getTime(), updatedBy: BY }))
  }
  return { report, writes }
}

async function main(argv) {
  const result = await runMigration(ID, argv, async client => {
    const [leads, activities, leadSettings] = await Promise.all([
      client.list('crm_leads', ['status', 'lostAt', 'lossFrom', 'migratedAt', 'created']),
      client.list('lead_activities', ['lead_id', 'kind', 'at', 'meta']),
      client.get('shared_documents/lead_settings'),
    ])
    return buildPlan({ leads, activities, leadSettings })
  }, { client: createClient() })
  const { report } = result
  console.log(`mode: ${report.mode}  writes: ${report.writeCount}  applied: ${result.applied}`)
  console.log(`candidates: ${report.candidates}, backfilled: ${report.backfilled.length}, sources: ${JSON.stringify(report.bySource)}, skipped: ${JSON.stringify(report.skipped)}, falseEnquiryFlag: ${report.falseEnquiryNeedsReason}`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
