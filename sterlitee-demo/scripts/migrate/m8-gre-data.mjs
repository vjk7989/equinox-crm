// M8: post-deploy data for the GRE desk. Dry-run by default; --apply --backup=gs://... writes (see lib.mjs).
//  1. lists.budgetRanges -> the five villa bands (old items stay as inactive entries, so stored lead values still display).
//  2. crm_units "59 & 60" (combined plots, standard factor) when no unit with that number exists, shaped like the cost-sheet import.
//  3. The rows added to the Regal Park workbook after the first import: leads matched by phoneKey get a registration (nothing
//     overwritten), others are created; walk-ins also get a done legacy visit on their date. Owner by sheet name, else round-robin.
// Options: --leads=<xlsx> --costsheet=<xlsx>. Console output is counts only; no lead data is printed.
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { existsSync, readFileSync } from 'node:fs'
import ExcelJS from 'exceljs'
import { buildCpCustomerWalkins, buildCpLeadRegistrations, buildDirectWalkins, buildIvrCalls, cellToPlain, mergeLeads, rowsFromMatrix } from '../regal-park-parse.mjs'
import { buildVillas, readCostSheet } from '../cost-sheet-parse.mjs'
import { ASSIGNEES, buildExecMap, normaliseUnitNo, parseExecCsv, phoneKey } from './m0-collections.mjs'
import { createClient, PROJECT_ID, runMigration, setWrite, toFields } from './lib.mjs'

export const ID = 'm8-gre-data'
export const BY = 'system:gre-data'
export const BUDGET_BANDS = ['Below ₹4 Cr', '₹4 – 4.5 Cr', '₹4.5 – 5 Cr', '₹5 – 6 Cr', '₹6 Cr +']
const DEFAULT_BUDGET_LABELS = ['Under ₹50L', '₹50L–1Cr', '₹1–1.5Cr', '₹1.5–2Cr', '₹2Cr+']
const WALKIN_SHEETS = new Set(['Direct Walk IN', 'CP Customer Walk IN'])
const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_LEADS_FILE = 'C:/Users/vijay/Downloads/Regal Park (1).xlsx'
const DEFAULT_COST_FILE = 'C:/Users/vijay/Downloads/Regal_Park_Auto_Cost_Sheet (2).xlsx'
const text = value => (typeof value === 'string' ? value.trim() : '')
const lower = value => text(value).toLowerCase()
const nameKey = name => lower(name).replace(/\s+/g, ' ')
const patch = (path, data) => ({
  update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/${path}`, fields: toFields(data) },
  updateMask: { fieldPaths: Object.keys(data) },
})

const bandId = label => 'c-' + label.toLowerCase().replace(/[^a-z0-9]/g, '').padEnd(4, 'x').slice(0, 20)
export const budgetBand = rupees => (!(rupees > 0) ? '' : rupees < 4e7 ? BUDGET_BANDS[0] : rupees < 4.5e7 ? BUDGET_BANDS[1] : rupees < 5e7 ? BUDGET_BANDS[2] : rupees < 6e7 ? BUDGET_BANDS[3] : BUDGET_BANDS[4])

// ---- 1. budget bands ----
export function planBudgetBands(crmSettings, now) {
  const stored = crmSettings?.doc?.lists?.budgetRanges
  const current = Array.isArray(stored) ? stored : DEFAULT_BUDGET_LABELS.map(label => ({ id: label, label, active: true, system: true }))
  const wanted = new Set(BUDGET_BANDS)
  const bands = BUDGET_BANDS.map(label => current.find(item => item.label === label) ?? { id: bandId(label), label, active: true })
    .map(item => ({ ...item, active: true }))
  const retired = current.filter(item => !wanted.has(item.label)).map(item => ({ ...item, active: false }))
  const next = [...bands, ...retired]
  const unchanged = JSON.stringify(next) === JSON.stringify(current)
  const report = { source: Array.isArray(stored) ? 'saved list' : 'built-in default list', bands: BUDGET_BANDS.length, retired: retired.length, unchanged }
  if (unchanged) return { report, writes: [] }
  const doc = { version: 1, ...(crmSettings?.doc ?? {}), updatedAt: now.getTime(), lists: { ...(crmSettings?.doc?.lists ?? {}), budgetRanges: next } }
  return { report, writes: [patch('shared_documents/crm_settings', { doc, updatedAt: now.getTime(), updatedBy: BY })] }
}

// ---- 2. villa 59 & 60 ----
const plotsOf = unit => [unit.plot1, unit.plot2].filter(Boolean).map(String)
export function planVilla(units, villa, now) {
  const docId = normaliseUnitNo(villa.unitNo)
  const report = { unitNo: villa.unitNo, docId, action: 'none', overlapping: 0, shapeKeysMissing: [] }
  if (!villa || units.some(unit => unit.id === docId)) return { report: { ...report, action: 'exists' }, writes: [] }
  const plots = new Set(plotsOf(villa))
  const overlapping = units.filter(unit => plotsOf(unit.data).some(plot => plots.has(plot)) || plots.has(String(unit.data.unitNo)))
  if (overlapping.length) return { report: { ...report, action: 'skipped: a unit already covers these plots', overlapping: overlapping.length }, writes: [] }
  const data = {
    id: `U-RP-${[villa.plot1, villa.plot2].filter(Boolean).join('-')}`, project: 'Sterlitee Regal Park', tower: '', floor: 0, unitNo: villa.unitNo, config: 'Villa', carpet: 0, sba: 0,
    facing: villa.facing, price: 0, rate: 0, status: villa.status, rera: '', plotArea: villa.plotArea, buaOverride: villa.buaOverride,
    ...(villa.note ? { note: villa.note } : {}), plot1: villa.plot1, plot2: villa.plot2, execEmail: '', created: now, migratedAt: now,
  }
  // The reference combined villa (51/52) shows which keys the live documents carry.
  const reference = units.find(unit => unit.id === normaliseUnitNo('51 & 52'))
  if (reference) report.shapeKeysMissing = Object.keys(reference.data).filter(key => !(key in data) && !['dealId', 'leadId', 'plc', 'dimension'].includes(key))
  return { report: { ...report, action: 'create' }, writes: [setWrite(`crm_units/${docId}`, data)] }
}

// ---- 3. new lead rows ----
export function selectCandidates(sheets) {
  const sheet = name => {
    const key = Object.keys(sheets).find(item => item.trim().toLowerCase() === name.toLowerCase())
    if (!key) throw new Error(`Sheet "${name}" not found in the leads workbook`)
    return sheets[key]
  }
  const day = new Date().toISOString().slice(0, 10)
  const direct = rowsFromMatrix(sheet('Direct Walk IN')).filter(row => row._row >= 69 && row._row <= 74)
  return [
    ...buildDirectWalkins(direct, day),
    ...buildCpCustomerWalkins(rowsFromMatrix(sheet('CP Customer Walk IN')), day).slice(-1),
    ...buildCpLeadRegistrations(rowsFromMatrix(sheet('CP LEAD REGISTRATION')), day).slice(-5),
    ...buildIvrCalls(rowsFromMatrix(sheet('IVR Calls'), 1), day).slice(-1),
  ]
}

const dayOf = iso => String(iso).slice(0, 10)

export function planLeads({ candidates, leads, visits, execMap, doneVisitStatus, now }) {
  const report = { candidates: candidates.length, withoutValidPhone: 0, newLeads: 0, existingLeads: 0, existingArchived: 0, registrationsAdded: 0, registrationsAlreadyThere: 0,
    visits: 0, visitsAlreadyThere: 0, activities: 0, ownerMatched: 0, ownerRoundRobin: 0, ownerUnmatched: 0, unmatchedOwnerNames: [] }
  const writes = []
  const byPhone = new Map(leads.filter(lead => text(lead.data.phoneKey).length === 10).map(lead => [lead.data.phoneKey, lead]))
  const visitDays = new Set(visits.map(visit => `${visit.data.leadId}|${dayOf(visit.data.when)}`))
  const groups = new Map()
  for (const item of candidates) groups.set(item.key, [...(groups.get(item.key) ?? []), item])
  const unmatched = new Map()
  let robin = 0
  const note = (leadId, id, item) => {
    writes.push(setWrite(`lead_activities/${id}`, { lead_id: leadId, at: `${item.date || now.toISOString().slice(0, 10)}T00:00:00.000Z`, kind: 'note', author_email: 'import@sterlitee.com', author_name: 'Import', body: `[${item.sheet}${item.date ? ` · ${item.date}` : ''}] ${item.text}`.slice(0, 2000), meta: { import: true, sheet: item.sheet, m8: true }, edited_at: null }))
    report.activities += 1
  }

  for (const [key, items] of groups) {
    const { lead, remarks } = mergeLeads(items)[0]
    if (!key.startsWith('phone:')) report.withoutValidPhone += 1
    const walkIn = items.some(item => WALKIN_SHEETS.has(item.sheet))
    const dates = [...new Set(items.filter(item => WALKIN_SHEETS.has(item.sheet)).map(item => item.date).filter(Boolean))]
    const existing = key.startsWith('phone:') ? byPhone.get(phoneKey(lead.phone)) : undefined
    let leadId = lead.id
    let owner = { exec: '', execEmail: '' }
    if (existing) {
      leadId = existing.id
      report.existingLeads += 1
      if (existing.data.archived === true) report.existingArchived += 1
      owner = { exec: text(existing.data.exec), execEmail: lower(existing.data.execEmail) }
      const entries = Array.isArray(existing.data.registrations) ? existing.data.registrations : []
      const fresh = items.map(item => ({ at: `${item.date || now.toISOString().slice(0, 10)}T00:00:00.000Z`, source: item.lead.source ?? 'Walk-in', campaign: `Regal Park sheet · ${item.sheet}` }))
        .filter(entry => !entries.some(have => have.at === entry.at && have.campaign === entry.campaign))
      report.registrationsAlreadyThere += items.length - fresh.length
      if (fresh.length) {
        report.registrationsAdded += fresh.length
        writes.push(patch(`crm_leads/${existing.id}`, { registrations: [...entries, ...fresh] }))
      }
    } else {
      report.newLeads += 1
      const email = lead.exec ? execMap.get(nameKey(lead.exec)) ?? '' : ''
      if (email) { owner = { exec: lead.exec, execEmail: email }; report.ownerMatched += 1 }
      else if (!lead.exec) {
        const pick = ASSIGNEES[robin++ % ASSIGNEES.length]
        owner = { exec: pick.name, execEmail: pick.email }
        report.ownerRoundRobin += 1
      } else {
        unmatched.set(lead.exec, (unmatched.get(lead.exec) ?? 0) + 1)
        owner = { exec: lead.exec, execEmail: '' }
        report.ownerUnmatched += 1
      }
      const data = { ...lead, ...owner, phoneKey: phoneKey(lead.phone), created: new Date(lead.created), migratedAt: now, ...(budgetBand(lead.budget) ? { budgetRange: budgetBand(lead.budget) } : {}) }
      delete data.id
      writes.push(setWrite(`crm_leads/${leadId}`, data))
    }
    remarks.forEach((item, index) => note(leadId, `m8-${leadId}-${index}`, item))
    if (walkIn) for (const date of dates.length ? dates : [lead.created.slice(0, 10)]) {
      if (visitDays.has(`${leadId}|${date}`)) { report.visitsAlreadyThere += 1; continue }
      const id = `m8-visit-${leadId}-${date}`
      writes.push(setWrite(`crm_visits/${id}`, { id, leadId, lead: lead.name, exec: owner.exec, execEmail: owner.execEmail, project: lead.project, when: `${date}T00:00:00.000Z`, status: doneVisitStatus, legacy: true, created: now, migratedAt: now }))
      report.visits += 1
    }
  }
  report.unmatchedOwnerNames = [...unmatched].map(([name, count]) => ({ name, count }))
  return { report, writes }
}

export function buildPlan({ crmSettings, units, leads, visits, access, villa, candidates, doneVisitStatus = 'Completed', csvRows = [] }, now = new Date()) {
  const execMap = buildExecMap(access, csvRows)
  const budget = planBudgetBands(crmSettings, now)
  const unit = planVilla(units, villa, now)
  const people = planLeads({ candidates, leads, visits, execMap, doneVisitStatus, now })
  return { report: { budgetBands: budget.report, villa: unit.report, leads: people.report }, writes: [...budget.writes, ...unit.writes, ...people.writes] }
}

// ---- IO ----
async function readLeadsWorkbook(file) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(file)
  const sheets = {}
  for (const sheet of workbook.worksheets) {
    sheets[sheet.name] = Array.from({ length: sheet.rowCount }, (_, r) => Array.from({ length: sheet.columnCount }, (__, c) => cellToPlain(sheet.getRow(r + 1).getCell(c + 1).value)))
  }
  return sheets
}

function doneVisitStatusOf(settings) {
  const require = createRequire(import.meta.url)
  const { sanitizeLists } = require(join(HERE, '..', '..', 'functions', 'lib', 'crm', 'listsLib.js'))
  const done = sanitizeLists(settings?.doc?.lists).visitStatuses.filter(item => item.state === 'done')
  return (done.find(item => item.id === 'Completed') ?? done[0])?.id ?? 'Completed'
}

async function main(argv) {
  const option = name => argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
  const rest = argv.filter(arg => !arg.startsWith('--leads=') && !arg.startsWith('--costsheet='))
  const leadsFile = option('leads') ?? DEFAULT_LEADS_FILE
  const costFile = option('costsheet') ?? DEFAULT_COST_FILE
  const csvFile = join(HERE, 'input', 'exec-map.csv')
  const candidates = selectCandidates(await readLeadsWorkbook(leadsFile))
  const villa = buildVillas((await readCostSheet(costFile)).Inventory).find(item => normaliseUnitNo(item.unitNo) === normaliseUnitNo('59 & 60'))
  if (!villa) throw new Error('Villa "59 & 60" not found in the cost sheet Inventory')
  const result = await runMigration(ID, rest, async client => {
    const [crmSettings, access, units, leads, visits] = await Promise.all([
      client.get('shared_documents/crm_settings'), client.get('shared_documents/access'), client.list('crm_units'),
      client.list('crm_leads', ['phoneKey', 'archived', 'registrations', 'exec', 'execEmail']), client.list('crm_visits', ['leadId', 'when']),
    ])
    return buildPlan({ crmSettings, units, leads, visits, access, villa, candidates, doneVisitStatus: doneVisitStatusOf(crmSettings), csvRows: existsSync(csvFile) ? parseExecCsv(readFileSync(csvFile, 'utf8')) : [] })
  }, { client: createClient() })
  const { budgetBands, villa: unit, leads } = result.report
  console.log(`mode: ${result.report.mode}  writes: ${result.report.writeCount}  applied: ${result.applied}`)
  console.log(`budget bands: ${budgetBands.unchanged ? 'already set' : `set ${budgetBands.bands}, retire ${budgetBands.retired}`}; villa: ${unit.action}`)
  console.log(`leads: ${JSON.stringify({ ...leads, unmatchedOwnerNames: leads.unmatchedOwnerNames.length })}`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
