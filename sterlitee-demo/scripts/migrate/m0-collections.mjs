// M0: copies the six record arrays in shared_documents into per-record crm_* collections.
// Dry-run by default. Never writes to shared_documents. Existing crm_* docs are skipped (so edits made after the
// first run survive a catch-up run) unless --overwrite-existing. --verify only compares what should exist.
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createClient, mergeOverlay, runMigration, setWrite, writeReport } from './lib.mjs'

export const ID = 'm0-collections'
const COLLECTIONS = { leads: 'crm_leads', deals: 'crm_deals', visits: 'crm_visits', tasks: 'crm_tasks', payments: 'crm_payments', inventory: 'crm_units' }
const OWNER_EMAIL = 'info@sterlitee.com'
const EXEC_CSV = join(dirname(fileURLToPath(import.meta.url)), 'input', 'exec-map.csv')

// Must stay identical to normaliseUnitNo in src/data/crmCollections.ts and normUnit in firestore.rules.
export const normaliseUnitNo = unitNo => String(unitNo).toLowerCase().replace(/ /g, '').replace(/[/&]/g, '-')
// Same as phoneKey in functions/src/leadIntake.ts.
export const phoneKey = raw => String(raw ?? '').replace(/\D/g, '').slice(-10)
const nameKey = name => String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
const isEmpty = value => value === undefined || value === null || value === '' || value === 0
const text = value => (typeof value === 'string' ? value.trim() : '')

// name -> email from the access doc (name shared by two people = null/ambiguous), then CSV overrides.
export function buildExecMap(accessDoc, csvRows = []) {
  const data = accessDoc?.doc ?? {}
  const removed = new Set((Array.isArray(data.removed) ? data.removed : []).filter(e => typeof e === 'string').map(e => e.trim().toLowerCase()))
  const people = []
  if (!removed.has(OWNER_EMAIL)) people.push({ name: 'Admin', email: OWNER_EMAIL })
  for (const user of Array.isArray(data.users) ? data.users : []) {
    const email = text(user?.email).toLowerCase()
    if (email && !removed.has(email) && text(user?.name)) people.push({ name: text(user.name), email })
  }
  const map = new Map()
  for (const person of people) {
    const key = nameKey(person.name)
    map.set(key, map.has(key) && map.get(key) !== person.email ? null : person.email)
  }
  for (const [name, email] of csvRows) map.set(nameKey(name), email.trim().toLowerCase())
  return map
}

export function parseExecCsv(content) {
  return content.split(/\r?\n/).map(line => line.split(',').map(cell => cell.trim().replace(/^"|"$/g, ''))).filter(([name, email]) => name && email && email.includes('@') && name.toLowerCase() !== 'name')
}

const recordsOf = doc => mergeOverlay([], doc?.doc ?? doc ?? {}).filter(row => row && typeof row === 'object' && row.id)

function parseCreated(row) {
  for (const key of ['created', 'when', 'start', 'due']) {
    const time = typeof row[key] === 'string' ? Date.parse(row[key]) : NaN
    if (!Number.isNaN(time)) return { date: new Date(time), source: key }
  }
  return null
}

const count = (items, pick) => Object.entries(items.reduce((acc, item) => ({ ...acc, [pick(item)]: (acc[pick(item)] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1])

/**
 * Pure planner. shared = { leads, deals, visits, tasks, payments, inventory, access, lead_settings } (raw shared_documents data);
 * existing = { crm_leads: Set<id>, ... }. Returns { report, writes }.
 */
export const ASSIGNEES = ['Sushma', 'Archana', 'Nishanth', 'Sudeep', 'Arnab', 'Surumi', 'Kalpajit', 'Subhangini'].map(name => ({ name, email: `${name.toLowerCase()}@sterlitee.com` }))

export function buildPlan(shared, existing, { now = new Date(), csvRows = [], overwrite = false, assignUnassigned = false } = {}) {
  const execMap = buildExecMap(shared.access, csvRows)
  const rows = Object.fromEntries(Object.keys(COLLECTIONS).map(key => [key, recordsOf(shared[key])]))
  const report = { counts: {}, unmatchedExec: [], unassignedLeads: [], assignments: [], duplicateUnits: [], invalidPhones: [], oddCreated: [], missingCreated: [], cities: [], leadStatuses: [], skippedExisting: {} }
  const resolve = name => (name ? execMap.get(nameKey(name)) ?? '' : '')

  const leadEmail = new Map()
  const assigned = new Map()
  const unmatched = new Map()
  for (const lead of rows.leads) {
    const email = resolve(lead.exec)
    if (lead.exec && !email) unmatched.set(lead.exec, (unmatched.get(lead.exec) ?? 0) + 1)
    leadEmail.set(String(lead.id), email)
    if (!email) report.unassignedLeads.push({ id: lead.id, name: lead.name, exec: lead.exec ?? '' })
    // Round-robin only leads with no salesperson at all; a misspelt exec name stays unmatched in the report.
    if (!email && assignUnassigned && !text(lead.exec)) {
      const pick = ASSIGNEES[report.assignments.length % ASSIGNEES.length]
      assigned.set(String(lead.id), pick)
      leadEmail.set(String(lead.id), pick.email)
      report.assignments.push({ id: lead.id, name: lead.name, exec: pick.name, execEmail: pick.email })
    }
    if (lead.phone && !/^[0-9]{10}$/.test(String(lead.phone))) report.invalidPhones.push({ id: lead.id, name: lead.name, phone: lead.phone })
  }
  report.unmatchedExec = [...unmatched].map(([name, leads]) => ({ name, leads })).sort((a, b) => b.leads - a.leads)
  report.cities = count(rows.leads, lead => String(lead.city ?? '') || '(empty)').map(([city, leads]) => ({ city, leads }))
  const statuses = shared.lead_settings?.doc?.statuses
  report.leadStatuses = Array.isArray(statuses) ? statuses.map(s => ({ id: s.id, label: s.label, group: s.group, isFinal: s.isFinal === true })) : 'lead_settings has no stored statuses (app defaults in use)'

  const byPhone = new Map(rows.leads.filter(l => phoneKey(l.phone).length === 10).map(l => [phoneKey(l.phone), String(l.id)]))
  const leadOf = row => {
    if (row.leadId && leadEmail.has(String(row.leadId))) return String(row.leadId)
    const suffix = rows.leads.find(l => String(row.id).endsWith(`-${l.id}`))
    if (suffix) return String(suffix.id)
    return row.phone ? byPhone.get(phoneKey(row.phone)) : undefined
  }
  const dealEmail = new Map()
  const emailFor = (key, row) => {
    const own = resolve(row.exec)
    if (own) return own
    if (key === 'payments') return dealEmail.get(String(row.booking)) ?? ''
    const lead = key === 'leads' ? String(row.id) : leadOf(row)
    return (lead && leadEmail.get(lead)) || ''
  }

  // Unit doc ids become the normalised unitNo, so deals pointing at an old unit id are re-pointed.
  const unitDocId = new Map(rows.inventory.filter(u => u.unitNo).map(u => [String(u.id), normaliseUnitNo(u.unitNo)]))

  const writes = []
  for (const [key, collection] of Object.entries(COLLECTIONS)) {
    const present = existing[collection] ?? new Set()
    const chosen = new Map()
    if (key === 'inventory') {
      const groups = new Map()
      for (const unit of rows.inventory) {
        const docId = normaliseUnitNo(unit.unitNo ?? '')
        if (!docId) continue
        groups.set(docId, [...(groups.get(docId) ?? []), unit])
      }
      for (const [docId, units] of groups) {
        // A booked or sold row wins over an available duplicate; ties keep the first.
        const winner = units.find(unit => unit.status && unit.status !== 'Available') ?? units[0]
        // Merge: the winner keeps its status and links; empty fields (blank or 0) are filled from the other rows.
        const merged = { ...winner }
        const filled = []
        for (const other of units.filter(unit => unit !== winner)) {
          for (const [field, value] of Object.entries(other)) {
            if (field === 'id' || isEmpty(value) || !isEmpty(merged[field])) continue
            merged[field] = value
            filled.push(field)
          }
        }
        chosen.set(docId, merged)
        if (units.length > 1) report.duplicateUnits.push({ docId, rows: units.map(u => ({ id: u.id, unitNo: u.unitNo, status: u.status, project: u.project, plotArea: u.plotArea, leadId: u.leadId, dealId: u.dealId })), written: winner.id, mergedFields: filled })
      }
    } else for (const row of rows[key]) chosen.set(String(row.id), row)
    report.counts[collection] = { source: rows[key].length, toWrite: 0, existing: 0 }
    for (const [docId, row] of chosen) {
      if (present.has(docId) && !overwrite) { report.counts[collection].existing++; continue }
      const { id: _id, ...fields } = row
      const created = parseCreated(row)
      if (!created) report.missingCreated.push({ collection, id: row.id })
      else if (created.date > now || created.date.getFullYear() < 2015) report.oddCreated.push({ collection, id: row.id, value: row[created.source] })
      const data = { ...fields, execEmail: emailFor(key, row), created: created?.date ?? now, migratedAt: now }
      if (key === 'leads' && assigned.has(docId)) data.exec = assigned.get(docId).name
      if (key === 'deals' && unitDocId.has(String(row.unitId))) data.unitId = unitDocId.get(String(row.unitId))
      if (key === 'leads') data.phoneKey = phoneKey(row.phone)
      if (key === 'deals') dealEmail.set(String(row.id), data.execEmail)
      writes.push(setWrite(`${collection}/${docId}`, data))
      report.counts[collection].toWrite++
    }
  }
  return { report, writes }
}

async function load(client, existingIds = true) {
  const shared = {}
  for (const id of [...Object.keys(COLLECTIONS), 'access', 'lead_settings']) shared[id] = await client.get(`shared_documents/${id}`)
  const existing = {}
  if (existingIds) for (const collection of Object.values(COLLECTIONS)) existing[collection] = new Set((await client.list(collection)).map(item => item.id))
  return { shared, existing }
}

const csv = () => (existsSync(EXEC_CSV) ? parseExecCsv(readFileSync(EXEC_CSV, 'utf8')) : [])

export async function verify(client, now = new Date()) {
  const { shared, existing } = await load(client)
  const { report } = buildPlan(shared, existing, { now, csvRows: csv(), overwrite: false })
  const missing = Object.fromEntries(Object.entries(report.counts).map(([collection, c]) => [collection, c.toWrite]))
  return { counts: report.counts, missing, ok: Object.values(missing).every(n => n === 0) }
}

async function main(argv) {
  const own = new Set(['--verify', '--overwrite-existing', '--assign-unassigned'])
  const rest = argv.filter(arg => !own.has(arg))
  const client = createClient()
  if (argv.includes('--verify')) {
    const result = await verify(client)
    console.log(JSON.stringify(result, null, 2))
    console.log(`report: ${writeReport(`${ID}-verify`, result)}`)
    process.exitCode = result.ok ? 0 : 1
    return
  }
  const overwrite = argv.includes('--overwrite-existing')
  const result = await runMigration(ID, rest, async c => {
    const { shared, existing } = await load(c)
    return buildPlan(shared, existing, { csvRows: csv(), overwrite, assignUnassigned: argv.includes('--assign-unassigned') })
  }, { client })
  const { report } = result
  console.log(`mode: ${report.mode}  writes: ${report.writeCount}  applied: ${result.applied}`)
  console.log('counts:', JSON.stringify(report.counts))
  console.log(`unmatched exec names: ${report.unmatchedExec.length}, unassigned leads: ${report.unassignedLeads.length}, assigned round-robin: ${report.assignments.length}, duplicate units: ${report.duplicateUnits.length}, invalid phones: ${report.invalidPhones.length}, odd created: ${report.oddCreated.length}, missing created: ${report.missingCreated.length}`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
