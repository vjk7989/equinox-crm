// Parses the Regal Park cost-sheet workbook (Inventory + Rates sheets) into CRM documents. Nothing here writes anywhere.
import { readFileSync } from 'node:fs'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { cellToPlain, PROJECT } from './regal-park-parse.mjs'

const NOTE_PREFIX = /^Added by you\.\s*/
const MAX_NOTE = 120
const MAX_ADDED = 2000

// Plots the developer released for sale (from the release email). Any of these that is missing from the sheet is a conflict.
export const RELEASED_SITES = [
  55, 56, 59, 60, 65, 66, 67, 68, 69, 70, 73, 74, 77, 101, 102, 106, 107, 108, 115, 127, 128, 131, 132, 133, 134, 135, 149, 150, 151, 152, 158, 161, 162, 184, 185, 186, 187, 190, 191, 192, 193, 194, 195, 204, 205,
  206, 207, 208, 209, 210, 211, 216, 217,
]

const RATE_LABELS = [
  ['baseRate', 'Base Sale Rate'],
  ['constructionRate', 'Construction Rate'],
  ['clubhouse', 'Clubhouse Charges'],
  ['infraRate', 'Infrastructure Charges'],
  ['bescomRate', 'Bescom/ BWSSB'],
  ['gstConstruction', 'GST on Construction'],
  ['gstAdditional', 'GST on Additional'],
  ['legal', 'Legal Charges (C)'],
  ['maintenanceRate', 'Maintenance Rate'],
  ['maintenanceMonths', 'Maintenance Period'],
  ['corpusRate', 'Corpus Fund'],
  ['gstMaintenance', 'GST on Maintenance'],
  ['fallbackFactor', 'Fallback BUA Factor'],
]

const squash = value => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
// 1-based sheet coordinates over a matrix of raw cell values.
const raw = (matrix, row, column) => matrix[row - 1]?.[column - 1]
const plain = (matrix, row, column) => cellToPlain(raw(matrix, row, column))
const COLUMN = Object.fromEntries([...'ABCDEFGHIJKLMNO'].map((letter, index) => [letter, index + 1]))

function number(value, what) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Rates sheet: ${what} is not a number`)
  return value
}

// ExcelJS cannot load sheets whose drawing parts use absolute rels (this workbook's logos), so the drawings are dropped first.
async function withoutDrawings(buffer) {
  const zip = await JSZip.loadAsync(buffer)
  for (const name of Object.keys(zip.files)) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) zip.file(name, (await zip.file(name).async('string')).replace(/<drawing\b[^>]*\/>/g, ''))
    else if (/^xl\/(worksheets\/_rels|drawings|media)\//.test(name)) zip.remove(name)
  }
  return zip.generateAsync({ type: 'nodebuffer' })
}

// Returns { [sheet name]: matrix } of raw cell values (formulas keep their cached result), 0-based.
export async function readCostSheet(file) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(await withoutDrawings(readFileSync(file)))
  const sheets = {}
  for (const sheet of workbook.worksheets) {
    const matrix = []
    for (let r = 1; r <= sheet.rowCount; r++) {
      const row = sheet.getRow(r)
      matrix.push(Array.from({ length: sheet.columnCount }, (_, c) => row.getCell(c + 1).value))
    }
    sheets[sheet.name] = matrix
  }
  return sheets
}

// Layout is fixed: parameter labels B5:C17, FAR H5:J20, standard sizes B21:C24, PLC B29:C33. A moved row fails loudly.
export function buildRates(matrix) {
  const rates = {}
  RATE_LABELS.forEach(([key, label], index) => {
    const row = 5 + index
    const found = plain(matrix, row, 2)
    if (squash(found) !== squash(label)) throw new Error(`Rates sheet: B${row} is "${found}", expected "${label}"`)
    rates[key] = number(plain(matrix, row, 3), `${label} (C${row})`)
  })
  rates.far = []
  for (let row = 5; row <= 20; row++) {
    const dimension = plain(matrix, row, COLUMN.H)
    const facing = plain(matrix, row, COLUMN.I)
    if (!dimension || !facing) throw new Error(`Rates sheet: FAR row ${row} is incomplete`)
    rates.far.push({ dimension: String(dimension), facing: String(facing), bua: number(plain(matrix, row, COLUMN.J), `FAR BUA (J${row})`) })
  }
  rates.sizes = []
  for (let row = 21; row <= 24; row++) {
    const dimension = plain(matrix, row, 2)
    if (!dimension) throw new Error(`Rates sheet: size row ${row} is empty`)
    rates.sizes.push({ dimension: String(dimension), plotArea: number(plain(matrix, row, 3), `plot area (C${row})`) })
  }
  rates.plc = []
  for (let row = 29; row <= 33; row++) {
    const type = plain(matrix, row, 2)
    if (!type) throw new Error(`Rates sheet: PLC row ${row} is empty`)
    rates.plc.push({ type: String(type), rate: number(plain(matrix, row, 3), `PLC rate (C${row})`) })
  }
  return rates
}

const optionalText = value => (value === null || value === undefined ? undefined : String(value).trim() || undefined)
const isFormula = value => typeof value === 'object' && value !== null && 'formula' in value

// Inventory rows start at row 5 and stop at the first blank villa number. Dimension is kept only when typed, not computed.
export function buildVillas(matrix) {
  const villas = []
  for (let row = 5; row <= matrix.length; row++) {
    const unitNo = plain(matrix, row, COLUMN.A)
    if (unitNo === null) break
    const rawNote = optionalText(plain(matrix, row, COLUMN.M))
    const note = rawNote?.replace(NOTE_PREFIX, '')
    const override = plain(matrix, row, COLUMN.G)
    const plcCell = plain(matrix, row, COLUMN.H)
    const dimensionCell = raw(matrix, row, COLUMN.B)
    const villa = {
      unitNo: String(unitNo),
      plotArea: plain(matrix, row, COLUMN.D) ?? 0,
      facing: optionalText(plain(matrix, row, COLUMN.C)) ?? '',
      buaOverride: typeof override === 'number' && override > 0 ? override : 0,
      status: optionalText(plain(matrix, row, COLUMN.J)) ?? 'Available',
      cached: { bua: plain(matrix, row, COLUMN.F) ?? 0, baseSalePrice: plain(matrix, row, COLUMN.K) ?? 0, totalVillaCost: plain(matrix, row, COLUMN.L) ?? 0 },
    }
    if (typeof dimensionCell === 'string' && dimensionCell.trim() && !isFormula(dimensionCell)) villa.dimension = dimensionCell.trim()
    if (plcCell !== null) villa.plc = String(plcCell)
    if (note) villa.note = note.slice(0, MAX_NOTE)
    for (const [key, column] of [['plot1', COLUMN.N], ['plot2', COLUMN.O]]) {
      const plot = plain(matrix, row, column)
      if (plot !== null) villa[key] = String(plot)
    }
    villas.push(villa)
  }
  return villas
}

const plotsOf = villa => (villa.plot1 ? [villa.plot1, villa.plot2].filter(Boolean) : [villa.unitNo]).map(Number).filter(Number.isFinite)
const idOf = villa => (villa.plot1 ? `U-RP-${[villa.plot1, villa.plot2].filter(Boolean).join('-')}` : `U-RP-${villa.unitNo}`)
const PRICING_KEYS = ['plotArea', 'facing', 'buaOverride', 'dimension', 'plc', 'plot1', 'plot2', 'note']

function toUnit(villa, status) {
  const unit = { id: idOf(villa), project: PROJECT, tower: '', floor: 0, unitNo: villa.unitNo, config: 'Villa', carpet: 0, sba: 0, facing: villa.facing, price: 0, rate: 0, status, rera: '', plotArea: villa.plotArea, buaOverride: villa.buaOverride }
  for (const key of ['dimension', 'plc', 'plot1', 'plot2', 'note']) if (villa[key] !== undefined) unit[key] = villa[key]
  return unit
}

// The inventory document is { added, updated, removed } over units; the sheet never deletes or sells anything.
export function reconcile(villas, current = { added: [], updated: {}, removed: [] }) {
  const released = new Set(RELEASED_SITES)
  const existing = new Map(current.added.map(unit => [unit.id, unit]))
  const removed = new Set(current.removed ?? [])
  const soldPlots = new Set()
  for (const unit of current.added) {
    if ((current.updated?.[unit.id]?.status ?? unit.status) !== 'Sold') continue
    for (const plot of plotsOf(unit)) soldPlots.add(plot)
  }
  const conflicts = { releasedButSold: [], releasedMissingFromSheet: [], sheetVillaOverlapsSoldPlot: [], partiallyReleasedClub: [], idInRemoved: [] }
  const added = current.added.map(unit => ({ ...unit }))
  const stats = { sheetVillas: villas.length, created: 0, refreshed: 0, skipped: 0 }
  const seen = new Set()

  for (const villa of villas) {
    const id = idOf(villa)
    const plots = plotsOf(villa)
    plots.forEach(plot => seen.add(plot))
    if (removed.has(id)) {
      conflicts.idInRemoved.push(villa.unitNo)
      stats.skipped++
      continue
    }
    const prior = existing.get(id)
    if (!prior) {
      const overlap = plots.filter(plot => soldPlots.has(plot))
      if (overlap.length) {
        conflicts.sheetVillaOverlapsSoldPlot.push({ villa: villa.unitNo, plots: overlap })
        stats.skipped++
        continue
      }
    }
    const releasedCount = plots.filter(plot => released.has(plot)).length
    if (!prior && releasedCount > 0 && releasedCount < plots.length) conflicts.partiallyReleasedClub.push(villa.unitNo)
    if (prior) {
      // Status stays as is (Sold above all); only pricing inputs follow the sheet.
      const target = added.find(unit => unit.id === id)
      for (const key of PRICING_KEYS) {
        const next = toUnit(villa, prior.status)[key]
        if (next === undefined) delete target[key]
        else target[key] = next
      }
      stats.refreshed++
    } else {
      // Released plots are Available even if the sheet says otherwise; a villa made only of released plots is Available.
      added.push(toUnit(villa, releasedCount === plots.length && plots.length > 0 ? 'Available' : villa.status))
      stats.created++
    }
  }
  for (const site of RELEASED_SITES) if (!seen.has(site)) conflicts.releasedMissingFromSheet.push(site)
  for (const unit of current.added) {
    if ((current.updated?.[unit.id]?.status ?? unit.status) === 'Sold' && plotsOf(unit).some(plot => released.has(plot)) && !conflicts.releasedButSold.includes(unit.unitNo)) conflicts.releasedButSold.push(unit.unitNo)
  }
  if (added.length > MAX_ADDED) throw new Error(`Refusing: ${added.length} units exceeds ${MAX_ADDED}`)
  return { doc: { ...current, version: 1, added, updated: current.updated ?? {}, removed: current.removed ?? [] }, conflicts, stats }
}
