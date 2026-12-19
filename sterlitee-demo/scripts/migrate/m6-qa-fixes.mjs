// M6: data fixes from the QA report. Dry-run by default; --apply --backup=gs://... writes (see lib.mjs).
//  1. Villas whose deal is at a stage that maps to a unit status get that status and the deal's id (QA-02).
//  2. Stored cost-sheet terms: maintenance line says "per sq. ft. per month" (QA-12). No stored terms = the code default, already correct.
//  3. Lead statuses: "Site visit scheduled" schedulesVisit true, Negotiation dealDriven false (QA-05/06).
//  4. The example projects Sterlitee Heights / Greens / Business Bay are hidden (lists.projects only; every other list keeps falling back to its default).
//  5. Leads still owned by a deactivated user go round-robin to executives who can be picked (Active or Invited), with an activity entry each.
//  6. Report only: "Site visit scheduled" leads with no open visit.
// Every write is a field-masked patch with updatedBy 'system:qa-fix', and a re-run finds nothing to change.
import { pathToFileURL } from 'node:url'
import { createClient, PROJECT_ID, runMigration, toFields } from './lib.mjs'

export const ID = 'm6-qa-fixes'
export const BY = 'system:qa-fix'
const DEFAULT_UNIT_STATUS = { 'Token Paid': 'Booked', Agreement: 'Booked', Registration: 'Sold', Possession: 'Sold' }
const DEFAULT_PROJECTS = ['Sterlitee Regal Park', 'Sterlitee Heights', 'Sterlitee Greens', 'Sterlitee Business Bay']
const WATCHED_PROJECTS = ['Sterlitee Heights', 'Sterlitee Greens', 'Sterlitee Business Bay']
const text = value => (typeof value === 'string' ? value.trim() : '')
const lower = value => text(value).toLowerCase()
const isReleased = deal => ['lost', 'cancelled'].includes(lower(deal.status))

const patch = (path, data) => ({
  update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/${path}`, fields: toFields(data) },
  updateMask: { fieldPaths: Object.keys(data) },
})

// Stage id -> unit status: the admin's stored mapping when a stage has one, else the defaults.
export function stageMapping(crmSettings) {
  const stored = crmSettings?.doc?.lists?.dealStages
  const mapping = new Map(Object.entries(DEFAULT_UNIT_STATUS))
  if (Array.isArray(stored)) for (const stage of stored) if (typeof stage?.id === 'string' && typeof stage.unitStatus === 'string') mapping.set(stage.id, stage.unitStatus)
  return mapping
}

const REPLACEMENTS = [[/per sq\.? ?ft\.? for /i, 'per sq. ft. per month for ']]
export function fixMaintenanceLine(line) {
  if (!/maintenance/i.test(line) || /per month/i.test(line)) return line
  return REPLACEMENTS.reduce((current, [pattern, next]) => current.replace(pattern, next), line)
}

export function buildPlan({ units, deals, rates, leadSettings, crmSettings, access, leads, visits }, now = new Date()) {
  const writes = []
  const report = { villas: { changes: [], skipped: [], unchanged: 0 }, terms: {}, leadStatuses: [], projects: {}, reassign: {}, scheduledWithoutVisit: {} }
  const mapping = stageMapping(crmSettings)

  const unitsById = new Map(units.map(unit => [unit.id, unit]))
  const wanted = new Map()
  for (const deal of deals) {
    const unitId = text(deal.data.unitId)
    const status = mapping.get(text(deal.data.stage)) ?? ''
    if (!unitId || !status || status === 'Available' || isReleased(deal.data)) continue
    const rows = wanted.get(unitId) ?? []
    rows.push({ dealId: deal.id, stage: deal.data.stage, status })
    wanted.set(unitId, rows)
  }
  for (const [unitId, rows] of wanted) {
    const unit = unitsById.get(unitId)
    if (!unit) { report.villas.skipped.push({ unitId, reason: 'villa not found', deals: rows.map(row => row.dealId) }); continue }
    if (rows.length > 1) { report.villas.skipped.push({ unitId, reason: 'several live deals on this villa', deals: rows.map(row => row.dealId) }); continue }
    const [row] = rows
    const held = text(unit.data.dealId)
    if (held && held !== row.dealId) { report.villas.skipped.push({ unitId, reason: `villa belongs to deal ${held}`, deals: [row.dealId] }); continue }
    if (unit.data.status === row.status && held === row.dealId) { report.villas.unchanged += 1; continue }
    report.villas.changes.push({ unitId, from: unit.data.status, to: row.status, dealId: row.dealId, stage: row.stage })
    writes.push(patch(`crm_units/${unitId}`, { status: row.status, dealId: row.dealId, updatedBy: BY, updated: now }))
  }

  const terms = rates?.doc?.rates?.terms
  if (!Array.isArray(terms)) report.terms = { stored: false, note: 'no stored terms; the code default is used and already says "per sq. ft. per month"' }
  else {
    const next = terms.map(line => (typeof line === 'string' ? fixMaintenanceLine(line) : line))
    const changed = next.map((line, index) => ({ index, before: terms[index], after: line })).filter(item => item.before !== item.after)
    report.terms = { stored: true, changed }
    if (changed.length) writes.push(patch('shared_documents/rates', { doc: { ...rates.doc, rates: { ...rates.doc.rates, terms: next } }, updatedBy: BY }))
  }

  const statuses = leadSettings?.doc?.statuses
  if (Array.isArray(statuses)) {
    const edits = [['sm-sv-scheduled', 'schedulesVisit', true], ['sm-negotiation', 'dealDriven', false]]
    const nextStatuses = statuses.map(status => {
      const edit = edits.find(([id]) => id === status.id)
      if (!edit || status[edit[1]] === edit[2]) return status
      report.leadStatuses.push({ id: status.id, field: edit[1], from: status[edit[1]] ?? null, to: edit[2] })
      return { ...status, [edit[1]]: edit[2] }
    })
    if (report.leadStatuses.length) writes.push(patch('shared_documents/lead_settings', { doc: { ...leadSettings.doc, statuses: nextStatuses, updatedAt: now.getTime() }, updatedAt: now.getTime(), updatedBy: BY }))
  }

  // Only lists.projects is written; sanitizeLists falls back to the defaults for every list that is missing.
  const storedProjects = crmSettings?.doc?.lists?.projects
  const projects = Array.isArray(storedProjects) ? storedProjects : DEFAULT_PROJECTS.map(id => ({ id, label: id, active: true, system: true }))
  const hidden = []
  const nextProjects = projects.map(item => {
    if (!WATCHED_PROJECTS.includes(item.id) || item.active === false) return item
    hidden.push(item.id)
    return { ...item, active: false }
  })
  report.projects = {
    source: Array.isArray(storedProjects) ? 'saved list' : 'no saved settings: built-in default list',
    hide: hidden,
    stored: WATCHED_PROJECTS.map(name => ({ name, units: units.filter(unit => unit.data.project === name).length, leads: leads.filter(lead => lead.data.project === name).length })),
  }
  if (hidden.length) {
    const doc = { version: 1, ...(crmSettings?.doc ?? {}), updatedAt: now.getTime(), lists: { ...(crmSettings?.doc?.lists ?? {}), projects: nextProjects } }
    writes.push(patch('shared_documents/crm_settings', { doc, updatedAt: now.getTime(), updatedBy: BY }))
  }

  const users = access?.doc?.users ?? []
  const deactivated = new Set(users.filter(user => lower(user.status) === 'deactivated').map(user => lower(user.email)))
  // Executives that the assign picker offers; the demo and QA accounts are left out.
  const seen = new Set()
  const staff = users.filter(user => user.roleId === 'executive' && ['active', 'invited'].includes(lower(user.status)) && !/demo|qa/i.test(`${user.name} ${user.email}`))
    .map(user => ({ email: lower(user.email), name: user.name })).filter(person => !seen.has(person.email) && seen.add(person.email))
  const orphans = leads.filter(lead => deactivated.has(lower(lead.data.execEmail))).sort((x, y) => x.id.localeCompare(y.id))
  report.reassign = { staff: staff.map(person => person.name), leads: [] }
  if (staff.length) orphans.forEach((lead, index) => {
    const person = staff[index % staff.length]
    report.reassign.leads.push({ id: lead.id, name: lead.data.name, from: lead.data.exec, to: person.name })
    writes.push(patch(`crm_leads/${lead.id}`, { exec: person.name, execEmail: person.email, updatedBy: BY }))
    writes.push(patch(`lead_activities/qa-reassign-${lead.id}`, {
      lead_id: lead.id, at: now.toISOString(), kind: 'system', author_email: BY, author_name: 'System', edited_at: null,
      body: `Reassigned from ${lead.data.exec || lead.data.execEmail} (deactivated) to ${person.name}`, meta: { reassign: true, from: lead.data.execEmail, to: person.email },
    }))
  })
  else if (orphans.length) report.reassign.problem = 'no pickable executives'

  const openVisitLeads = new Set(visits.filter(visit => ['', 'Scheduled'].includes(text(visit.data.status)) || lower(visit.data.status) === 'scheduled').map(visit => visit.data.leadId))
  const missing = leads.filter(lead => lead.data.status === 'sm-sv-scheduled' && lead.data.archived !== true && !openVisitLeads.has(lead.id))
  report.scheduledWithoutVisit = { count: missing.length, leads: missing.map(lead => ({ id: lead.id, name: lead.data.name, exec: lead.data.execEmail })) }
  return { report, writes }
}

const load = client => Promise.all([
  client.list('crm_units'), client.list('crm_deals'), client.list('crm_leads'), client.list('crm_visits'),
  client.get('shared_documents/rates'), client.get('shared_documents/lead_settings'), client.get('shared_documents/crm_settings'), client.get('shared_documents/access'),
])

async function main(argv) {
  const result = await runMigration(ID, argv, async client => {
    const [units, deals, leads, visits, rates, leadSettings, crmSettings, access] = await load(client)
    return buildPlan({ units, deals, leads, visits, rates, leadSettings, crmSettings, access })
  }, { client: createClient() })
  console.log(JSON.stringify(result.report, null, 2))
  console.log(`applied: ${result.applied}\nreport: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
