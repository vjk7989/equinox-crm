// M9: copies attribution from meta_leads docs onto the crm_leads they created (new leads get it at intake).
// Dry-run by default; --apply --backup=gs://... writes (see lib.mjs). Leads that already have attribution are left alone, so a re-run finds nothing.
import { pathToFileURL } from 'node:url'
import { createClient, PROJECT_ID, runMigration, toFields } from './lib.mjs'

export const ID = 'm9-meta-attribution'
export const BY = 'system:meta-attribution'
const FIELDS = { campaignId: 'campaignId', campaignName: 'campaignName', adsetId: 'adsetId', adsetName: 'adsetName', adId: 'adId', adName: 'adName', formId: 'formId', platform: 'platform' }

const patch = (path, data) => ({
  update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/${path}`, fields: toFields(data) },
  updateMask: { fieldPaths: Object.keys(data) },
})

export const attributionOf = metaLead => {
  const attribution = { channel: 'meta' }
  for (const key of Object.keys(FIELDS)) if (typeof metaLead[key] === 'string' && metaLead[key].trim() !== '') attribution[key] = metaLead[key].trim()
  return attribution
}

// data = { metaLeads, leads } as {id, data}. Only meta_leads that created a lead (status 'created') are used.
export function buildPlan({ metaLeads, leads }, now = new Date()) {
  const byId = new Map(leads.map(lead => [lead.id, lead]))
  const report = { updated: [], skipped: { noLead: 0, alreadyHas: 0 } }
  const writes = []
  const planned = new Set()
  for (const meta of metaLeads) {
    if (meta.data.status !== 'created' || typeof meta.data.leadId !== 'string') continue
    const lead = byId.get(meta.data.leadId)
    if (!lead) { report.skipped.noLead += 1; continue }
    if (lead.data.attribution) { report.skipped.alreadyHas += 1; continue }
    // Added only when it happens, so a clean run keeps the two-key skipped report.
    if (planned.has(lead.id)) { report.skipped.duplicateRef = (report.skipped.duplicateRef ?? 0) + 1; continue }
    planned.add(lead.id)
    const attribution = attributionOf(meta.data)
    writes.push(patch(`crm_leads/${lead.id}`, { attribution, updatedAt: now, updatedBy: BY }))
    report.updated.push({ leadId: lead.id, leadgenId: meta.id, attribution })
  }
  return { report, writes }
}

async function main(argv) {
  const result = await runMigration(ID, argv, async client => {
    const [metaLeads, leads] = await Promise.all([client.list('meta_leads'), client.list('crm_leads', ['attribution'])])
    return buildPlan({ metaLeads, leads })
  }, { client: createClient() })
  const { report } = result
  console.log(`mode: ${report.mode}  writes: ${report.writeCount}  applied: ${result.applied}`)
  console.log(`leads: ${report.updated.length}, skipped: ${JSON.stringify(report.skipped)}`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
