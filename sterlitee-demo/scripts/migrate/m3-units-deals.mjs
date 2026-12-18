// M3: cleans up crm_units (duplicates such as 51/52, missing area/dimension/facing) and gives every sold unit a deal.
// Runs after M0. Dry-run by default; the dry-run report lists what a human must decide. Inputs (both optional):
//   input/units-fix.csv   unitNo,dimension,facing,plotArea,action      action: keep | delete | merge-into=<unitNo>
// --mock fills sold units' missing area/dimension/facing and unknown buyers with placeholders (placeholder: true) that an admin edits later.
//   input/sold-deals.csv  unitNo,leadId,stage,price                    price optional (rate card otherwise)
// Pricing and lists come from the compiled functions code (npm --prefix functions run build), so the figures match the cost sheet.
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PROJECT_ID, createClient, runMigration, setWrite, toFields } from './lib.mjs'

export const ID = 'm3-units-deals'
const INPUT = join(dirname(fileURLToPath(import.meta.url)), 'input')
const docName = path => `projects/${PROJECT_ID}/databases/(default)/documents/${path}`
const patchWrite = (path, data) => ({ update: { name: docName(path), fields: toFields(data) }, updateMask: { fieldPaths: Object.keys(data) } })
const deleteWrite = path => ({ delete: docName(path) })

// Same as normaliseUnitNo in m0-collections.mjs and normUnit in firestore.rules.
export const normaliseUnitNo = unitNo => String(unitNo ?? '').toLowerCase().replace(/ /g, '').replace(/[/&]/g, '-')
const text = value => (typeof value === 'string' ? value.trim() : '')
const lower = value => text(value).toLowerCase()

export function parseCsv(content) {
  const rows = content.split(/\r?\n/).filter(line => line.trim()).map(line => {
    const cells = []
    let cell = '', quoted = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (quoted) { if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++ } else if (ch === '"') quoted = false; else cell += ch }
      else if (ch === '"') quoted = true
      else if (ch === ',') { cells.push(cell.trim()); cell = '' }
      else cell += ch
    }
    return [...cells, cell.trim()]
  })
  const [header = [], ...body] = rows
  const keys = header.map(name => name.trim())
  return body.map(cells => Object.fromEntries(keys.map((key, index) => [key, cells[index] ?? ''])))
}

export const parseUnitsFix = content => parseCsv(content).filter(row => row.unitNo)
export const parseSoldDeals = content => parseCsv(content).filter(row => row.unitNo)

const tokensOf = unitNo => String(unitNo ?? '').match(/\d+/g) ?? []

// Leads whose own notes or timeline mention the unit number as a whole word (so "51" does not match "151").
export function candidateLeads(unit, leads, notesByLead, isSoldLike) {
  const pattern = new RegExp(`(^|[^0-9a-z])${String(unit.unitNo).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*')}($|[^0-9a-z])`, 'i')
  return leads.filter(lead => isSoldLike(lead.data.status)).filter(lead => {
    const own = ['remarks', 'notes', 'note', 'comment', 'message'].map(key => text(lead.data[key])).join('\n')
    return pattern.test(`${own}\n${(notesByLead.get(lead.id) ?? []).join('\n')}`)
  }).map(lead => ({ leadId: lead.id, name: text(lead.data.name), status: lead.data.status }))
}

/**
 * Pure planner. data = { units, leads, deals, activities: [{id,data}], settings, leadSettings } (crm_* docs as {id, data});
 * options = { lists (sanitised), priceUnit(unitData) -> total villa cost | null, unitsFix, soldDeals, now }.
 */
const median = values => {
  const sorted = values.slice().sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length ? (sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2) : 0
}
const mostCommon = values => [...values.reduce((map, value) => map.set(value, (map.get(value) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0]?.[0]

// Placeholder values for a sold unit: typical area, the dimension that area usually has, and TBC for facing.
export function mockUnitFields(unit, allUnits) {
  const areas = allUnits.map(other => Number(other.data.plotArea)).filter(area => area > 0)
  const fields = {}
  const plotArea = Number(unit.data.plotArea) > 0 ? Number(unit.data.plotArea) : Math.round(median(areas))
  if (!(Number(unit.data.plotArea) > 0) && plotArea > 0) fields.plotArea = plotArea
  if (!text(unit.data.dimension)) fields.dimension = mostCommon(allUnits.filter(other => Number(other.data.plotArea) === plotArea && text(other.data.dimension)).map(other => text(other.data.dimension))) ?? 'TBC'
  if (!text(unit.data.facing)) fields.facing = 'TBC'
  return fields
}

export function buildPlan(data, { lists, priceUnit = () => null, unitsFix = [], soldDeals = [], now = new Date(), mock = false }) {
  const writes = []
  const report = { duplicates: [], soldMissingFields: [], soldWithoutDeal: [], candidates: {}, applied: { units: [], deals: [], skipped: [] } }
  const lockedStatuses = new Set(lists.unitStatuses.filter(status => status.locked).map(status => status.id))
  const bookingStage = lists.dealStages.find(stage => stage.countsAsBooking)?.id ?? ''
  const soldLike = new Set((data.leadSettings ?? []).filter(status => status.isFinal && /sold|book/i.test(`${status.id} ${status.label ?? ''}`)).map(status => status.id))
  soldLike.add('sm-sold')
  const isSoldLike = status => soldLike.has(status)

  const units = new Map(data.units.map(unit => [unit.id, { ...unit, data: { ...unit.data } }]))
  const deals = new Map(data.deals.map(deal => [deal.id, deal]))
  const dealsByUnit = new Map()
  for (const deal of data.deals) {
    const key = text(deal.data.unitId)
    dealsByUnit.set(key, [...(dealsByUnit.get(key) ?? []), deal])
  }
  const notesByLead = new Map()
  for (const activity of data.activities ?? []) notesByLead.set(activity.data.lead_id, [...(notesByLead.get(activity.data.lead_id) ?? []), text(activity.data.body)])

  // Duplicates: units that share a number, e.g. "51", "52" and "51/52".
  const byToken = new Map()
  for (const unit of units.values()) for (const token of new Set(tokensOf(unit.data.unitNo))) byToken.set(token, [...(byToken.get(token) ?? []), unit])
  const seenGroups = new Set()
  for (const [token, group] of byToken) {
    const key = group.map(unit => unit.id).sort().join('|')
    if (group.length < 2 || seenGroups.has(key)) continue
    seenGroups.add(key)
    report.duplicates.push({
      token,
      units: group.map(unit => ({ id: unit.id, unitNo: unit.data.unitNo, status: unit.data.status, dealId: unit.data.dealId ?? null, deals: (dealsByUnit.get(unit.id) ?? []).map(deal => deal.id) })),
    })
  }

  // 1. Operator decisions from units-fix.csv.
  const byNo = new Map([...units.values()].map(unit => [normaliseUnitNo(unit.data.unitNo), unit]))
  const patches = new Map()
  const removed = new Set()
  const patch = (unit, fields) => { patches.set(unit.id, { ...(patches.get(unit.id) ?? {}), ...fields }); Object.assign(unit.data, fields) }
  for (const row of unitsFix) {
    const unit = byNo.get(normaliseUnitNo(row.unitNo))
    const action = text(row.action) || 'keep'
    if (!unit) { report.applied.skipped.push({ unitNo: row.unitNo, reason: 'no such unit' }); continue }
    if (action === 'delete') {
      if (unit.data.dealId || (dealsByUnit.get(unit.id) ?? []).length) { report.applied.skipped.push({ unitNo: row.unitNo, reason: 'has a deal; use merge-into' }); continue }
      removed.add(unit.id); continue
    }
    const merge = /^merge-into=(.+)$/.exec(action)
    if (merge) {
      const target = byNo.get(normaliseUnitNo(merge[1]))
      if (!target || target.id === unit.id) { report.applied.skipped.push({ unitNo: row.unitNo, reason: `merge target ${merge[1]} not found` }); continue }
      const inherited = {}
      for (const key of ['dimension', 'facing', 'plotArea', 'dealId']) if (!target.data[key] && unit.data[key]) inherited[key] = unit.data[key]
      if (Object.keys(inherited).length) patch(target, inherited)
      for (const deal of dealsByUnit.get(unit.id) ?? []) writes.push(patchWrite(`crm_deals/${deal.id}`, { unitId: target.id, unit: target.data.unitNo }))
      removed.add(unit.id); continue
    }
    const fields = {}
    if (text(row.dimension)) fields.dimension = text(row.dimension)
    if (text(row.facing)) fields.facing = text(row.facing)
    if (Number(row.plotArea) > 0) fields.plotArea = Number(row.plotArea)
    if (Object.keys(fields).some(key => unit.data[key] !== fields[key])) patch(unit, fields)
  }

  // 2. Sold units: what is missing, and who might have bought.
  const soldRows = new Map(soldDeals.map(row => [normaliseUnitNo(row.unitNo), row]))
  for (const unit of units.values()) {
    if (removed.has(unit.id) || !lockedStatuses.has(unit.data.status)) continue
    const missing = []
    if (!(Number(unit.data.plotArea) > 0)) missing.push('plotArea')
    if (!text(unit.data.dimension)) missing.push('dimension')
    if (!text(unit.data.facing)) missing.push('facing')
    const csvRow = soldRows.get(normaliseUnitNo(unit.data.unitNo))
    const csvPrice = Number(csvRow?.price)
    const sheetPrice = priceUnit(unit.data)
    if (!(csvPrice > 0) && !(sheetPrice > 0)) missing.push('price')
    if (missing.length) report.soldMissingFields.push({ id: unit.id, unitNo: unit.data.unitNo, missing })
    if (mock) {
      const fields = mockUnitFields(unit, [...units.values()])
      if (Object.keys(fields).length) { patch(unit, { ...fields, placeholder: true }) }
    }
    const price = csvPrice > 0 ? csvPrice : priceUnit(unit.data)
    const linked = (dealsByUnit.get(unit.id) ?? []).length > 0 || (unit.data.dealId && deals.has(unit.data.dealId))
    if (linked) continue
    const candidates = candidateLeads(unit.data, data.leads, notesByLead, isSoldLike)
    report.soldWithoutDeal.push({ id: unit.id, unitNo: unit.data.unitNo, status: unit.data.status })
    report.candidates[unit.data.unitNo] = candidates

    const lead = csvRow?.leadId ? data.leads.find(item => item.id === csvRow.leadId) : undefined
    const leadId = lead?.id ?? (text(csvRow?.leadId) || 'unknown')
    const dealId = `D-${unit.id}-${leadId}`
    if (deals.has(dealId)) continue
    const value = price > 0 ? price : 0
    const stage = text(csvRow?.stage) || bookingStage
    const deal = {
      id: dealId, unit: text(unit.data.unitNo), unitId: unit.id, customer: text(lead?.data.name) || (mock ? 'To be confirmed' : ''), phone: text(lead?.data.phone), email: text(lead?.data.email),
      value, exec: text(lead?.data.exec), execEmail: lower(lead?.data.execEmail), stage, project: text(unit.data.project), leadId: lead?.id ?? '',
      created: now, needsVerification: true, legacy: true, migratedAt: now,
      ...(mock && !lead ? { placeholder: true } : {}),
    }
    writes.push(setWrite(`crm_deals/${dealId}`, deal))
    deals.set(dealId, { id: dealId, data: deal })
    patch(unit, { dealId })
    report.applied.deals.push({ dealId, unitNo: unit.data.unitNo, leadId, value, stage, priceSource: csvPrice > 0 ? 'csv' : price > 0 ? 'rate card' : 'none' })
  }

  for (const [id, fields] of patches) if (!removed.has(id)) { writes.push(patchWrite(`crm_units/${id}`, fields)); report.applied.units.push({ id, ...fields }) }
  for (const id of removed) { writes.push(deleteWrite(`crm_units/${id}`)); report.applied.units.push({ id, deleted: true }) }
  return { report, writes }
}

const optional = file => (existsSync(join(INPUT, file)) ? readFileSync(join(INPUT, file), 'utf8') : '')

async function load(client) {
  const [units, leads, deals, activities, settings, rates, leadSettings] = await Promise.all([
    client.list('crm_units'), client.list('crm_leads'), client.list('crm_deals'), client.list('lead_activities', ['lead_id', 'body']),
    client.get('shared_documents/crm_settings'), client.get('shared_documents/rates'), client.get('shared_documents/lead_settings'),
  ])
  return { units, leads, deals, activities, settings, rates, leadSettings }
}

// The compiled functions code is the one source of pricing and list rules.
function loadEngine(settings, rates) {
  const require = createRequire(import.meta.url)
  const dist = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'functions', 'lib', 'crm')
  const { sanitizeLists } = require(join(dist, 'listsLib.js'))
  const { priceVilla } = require(join(dist, 'pricingLib.js'))
  const { sanitizeRates } = require(join(dist, 'ratesLib.js'))
  const priceable = sanitizeRates(rates?.doc?.rates)
  const priceUnit = unit => (priceable ? priceVilla({ plotArea: Number(unit.plotArea), facing: String(unit.facing ?? ''), dimension: unit.dimension, buaOverride: unit.buaOverride, plc: unit.plc, plot1: unit.plot1 }, priceable)?.totalVillaCost ?? null : null)
  return { lists: sanitizeLists(settings?.doc?.lists), priceUnit }
}

async function main(args) {
  const mock = args.includes('--mock')
  const argv = args.filter(arg => arg !== '--mock')
  const result = await runMigration(ID, argv, async client => {
    const data = await load(client)
    const engine = loadEngine(data.settings, data.rates)
    return buildPlan({ ...data, leadSettings: data.leadSettings?.doc?.statuses ?? [] }, { ...engine, unitsFix: parseUnitsFix(optional('units-fix.csv')), soldDeals: parseSoldDeals(optional('sold-deals.csv')), mock })
  }, { client: createClient() })
  const { report } = result
  console.log(`mode: ${report.mode}  writes: ${report.writeCount}  applied: ${result.applied}`)
  console.log(`duplicate groups: ${report.duplicates.length}, sold units missing fields: ${report.soldMissingFields.length}, sold without deal: ${report.soldWithoutDeal.length}`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
