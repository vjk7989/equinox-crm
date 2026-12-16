import { describe, expect, it } from 'vitest'
import { buildRates, buildVillas, readCostSheet, reconcile, RELEASED_SITES } from '../cost-sheet-parse.mjs'

const LABELS = [
  'Base Sale Rate', 'Construction Rate', 'Clubhouse Charges', 'Infrastructure Charges', 'Bescom/ BWSSB', 'GST on Construction', 'GST on Additional',
  'Legal Charges (C)', 'Maintenance Rate', 'Maintenance Period', 'Corpus Fund', 'GST on Maintenance', 'Fallback BUA Factor',
]

// Synthetic Rates sheet in the fixed layout (1-based rows: labels B5:C17, FAR H5:J20, sizes B21:C24, PLC B29:C33).
function ratesMatrix() {
  const matrix = Array.from({ length: 33 }, () => Array(10).fill(null))
  const set = (row, column, value) => { matrix[row - 1][column - 1] = value }
  LABELS.forEach((label, index) => { set(5 + index, 2, label); set(5 + index, 3, index + 1) })
  for (let row = 5; row <= 20; row++) { set(row, 8, `30x${row}`); set(row, 9, row % 2 ? 'East' : 'West'); set(row, 10, 1000 + row) }
  for (let row = 21; row <= 24; row++) { set(row, 2, `S${row}`); set(row, 3, 1200 + row) }
  for (let row = 29; row <= 33; row++) { set(row, 2, `PLC${row}`); set(row, 3, row * 10) }
  return matrix
}

// Inventory row in columns A..O; rows 1-4 are header filler.
const inventoryRow = ({ unitNo, dimension = null, facing = 'East', plotArea = 1500, override = null, plc = null, status = null, note = null, plot1 = null, plot2 = null }) => {
  const row = Array(15).fill(null)
  Object.entries({ 0: unitNo, 1: dimension, 2: facing, 3: plotArea, 5: { formula: 'X', result: 2000 }, 6: override, 7: plc, 9: status, 10: 100, 11: 200, 12: note, 13: plot1, 14: plot2 })
    .forEach(([index, value]) => { row[+index] = value })
  return row
}
const inventory = rows => [[], [], [], ['Villa No'], ...rows.map(inventoryRow)]

const villa = (unitNo, extra = {}) => ({ unitNo: String(unitNo), plotArea: 1500, facing: 'East', buaOverride: 0, status: 'Available', cached: { bua: 0, baseSalePrice: 0, totalVillaCost: 0 }, ...extra })
const unit = (id, unitNo, status, extra = {}) => ({ id, project: 'P', tower: '', floor: 0, unitNo: String(unitNo), config: 'Villa', carpet: 0, sba: 0, facing: 'West', price: 0, rate: 0, status, rera: '', plotArea: 900, buaOverride: 0, ...extra })

// An unreleased plot number never in RELEASED_SITES, and two released ones.
const UNRELEASED = 1
const RELEASED_A = RELEASED_SITES[0]
const RELEASED_B = RELEASED_SITES[1]

describe('RELEASED_SITES', () => {
  it('has exactly 53 distinct sites', () => {
    expect(RELEASED_SITES).toHaveLength(53)
    expect(new Set(RELEASED_SITES).size).toBe(53)
  })

  it('does not include site 50', () => {
    expect(RELEASED_SITES).not.toContain(50)
  })

  it('all sites are positive integers and UNRELEASED fixture is not released', () => {
    expect(RELEASED_SITES.every(site => Number.isInteger(site) && site > 0)).toBe(true)
    expect(RELEASED_SITES).not.toContain(UNRELEASED)
  })
})

describe('buildRates', () => {
  it('parses the fixed layout', () => {
    const rates = buildRates(ratesMatrix())
    expect(rates.baseRate).toBe(1)
    expect(rates.fallbackFactor).toBe(13)
    expect(rates.far).toHaveLength(16)
    expect(rates.far[0]).toEqual({ dimension: '30x5', facing: 'East', bua: 1005 })
    expect(rates.sizes).toHaveLength(4)
    expect(rates.plc).toHaveLength(5)
  })

  it('label match ignores case and extra spaces', () => {
    const matrix = ratesMatrix()
    matrix[4][1] = '  base   SALE rate '
    expect(buildRates(matrix).baseRate).toBe(1)
  })

  it('throws when a parameter label moved by one row', () => {
    const matrix = ratesMatrix()
    matrix.splice(5, 0, Array(10).fill(null))
    expect(() => buildRates(matrix)).toThrow(/B6 is .*expected "Construction Rate"/)
  })

  it('throws when two labels are swapped', () => {
    const matrix = ratesMatrix()
    ;[matrix[4][1], matrix[5][1]] = [matrix[5][1], matrix[4][1]]
    expect(() => buildRates(matrix)).toThrow(/B5/)
  })

  it('throws when a value is not a number', () => {
    const matrix = ratesMatrix()
    matrix[4][2] = '5000'
    expect(() => buildRates(matrix)).toThrow(/not a number/)
  })

  it('throws on an incomplete FAR row, empty size row and empty PLC row', () => {
    const far = ratesMatrix(); far[19][8] = null
    expect(() => buildRates(far)).toThrow(/FAR row 20/)
    const size = ratesMatrix(); size[23][1] = null
    expect(() => buildRates(size)).toThrow(/size row 24/)
    const plc = ratesMatrix(); plc[32][1] = null
    expect(() => buildRates(plc)).toThrow(/PLC row 33/)
  })

  it('throws on an empty matrix', () => {
    expect(() => buildRates([])).toThrow(/B5/)
  })
})

describe('buildVillas', () => {
  it('parses rows from row 5 and stops at the first blank villa number', () => {
    const matrix = inventory([{ unitNo: 'V1' }, { unitNo: 'V2' }])
    matrix.push(inventoryRow({ unitNo: null }), inventoryRow({ unitNo: 'V9' }))
    expect(buildVillas(matrix).map(item => item.unitNo)).toEqual(['V1', 'V2'])
  })

  it('keeps dimension only when it is literal text', () => {
    const [typed, computed, numeric, blank] = buildVillas(inventory([
      { unitNo: 'V1', dimension: ' 30x40 ' },
      { unitNo: 'V2', dimension: { formula: 'Rates!H5', result: '30x50' } },
      { unitNo: 'V3', dimension: 3040 },
      { unitNo: 'V4', dimension: '   ' },
    ]))
    expect(typed.dimension).toBe('30x40')
    expect(computed).not.toHaveProperty('dimension')
    expect(numeric).not.toHaveProperty('dimension')
    expect(blank).not.toHaveProperty('dimension')
  })

  it('note strips the "Added by you. " prefix, keeps other notes, caps length at 120', () => {
    const [stripped, kept, long, none] = buildVillas(inventory([
      { unitNo: 'V1', note: 'Added by you. corner plot' },
      { unitNo: 'V2', note: 'Garden facing' },
      { unitNo: 'V3', note: 'x'.repeat(200) },
      { unitNo: 'V4', note: 'Added by you. ' },
    ]))
    expect(stripped.note).toBe('corner plot')
    expect(kept.note).toBe('Garden facing')
    expect(long.note).toHaveLength(120)
    expect(none).not.toHaveProperty('note')
  })

  it('plot1/plot2 for clubbed villas, absent otherwise', () => {
    const [clubbed, single] = buildVillas(inventory([{ unitNo: 'V1', plot1: 11, plot2: 12 }, { unitNo: 'V2' }]))
    expect(clubbed).toMatchObject({ plot1: '11', plot2: '12' })
    expect(single).not.toHaveProperty('plot1')
    expect(single).not.toHaveProperty('plot2')
  })

  it('defaults: status Available, buaOverride only when positive, cached formula results', () => {
    const [plain, overridden, negative] = buildVillas(inventory([
      { unitNo: 7 },
      { unitNo: 8, override: 2500, status: 'Blocked', plc: 'Corner' },
      { unitNo: 9, override: -1 },
    ]))
    expect(plain).toMatchObject({ unitNo: '7', status: 'Available', buaOverride: 0, cached: { bua: 2000, baseSalePrice: 100, totalVillaCost: 200 } })
    expect(plain).not.toHaveProperty('plc')
    expect(overridden).toMatchObject({ buaOverride: 2500, status: 'Blocked', plc: 'Corner' })
    expect(negative.buaOverride).toBe(0)
  })

  it('empty or header-only matrix → no villas', () => {
    expect(buildVillas([])).toEqual([])
    expect(buildVillas(inventory([]))).toEqual([])
  })
})

describe('reconcile', () => {
  it('new unit of released plots is Available even if the sheet says otherwise', () => {
    const { doc, stats } = reconcile([villa(RELEASED_A, { status: 'Blocked' })])
    expect(doc.added).toHaveLength(1)
    expect(doc.added[0]).toMatchObject({ id: `U-RP-${RELEASED_A}`, status: 'Available', config: 'Villa' })
    expect(stats.created).toBe(1)
  })

  it('new unit with an unreleased plot keeps the sheet status', () => {
    const { doc } = reconcile([villa(UNRELEASED, { status: 'Blocked' })])
    expect(doc.added[0].status).toBe('Blocked')
  })

  it('new clubbed unit is Available only when every plot is released', () => {
    const both = reconcile([villa('C1', { plot1: String(RELEASED_A), plot2: String(RELEASED_B), status: 'Blocked' })])
    expect(both.doc.added[0]).toMatchObject({ id: `U-RP-${RELEASED_A}-${RELEASED_B}`, status: 'Available' })
    const partial = reconcile([villa('C2', { plot1: String(RELEASED_A), plot2: String(UNRELEASED), status: 'Blocked' })])
    expect(partial.doc.added[0].status).toBe('Blocked')
    expect(partial.conflicts.partiallyReleasedClub).toEqual(['C2'])
  })

  it('existing unit keeps its status but pricing inputs refresh from the sheet', () => {
    const current = { added: [unit(`U-RP-${UNRELEASED}`, UNRELEASED, 'Blocked', { note: 'old note', plc: 'Old' })], updated: {}, removed: [] }
    const { doc, stats } = reconcile([villa(UNRELEASED, { status: 'Available', plotArea: 1600, facing: 'North', buaOverride: 2200, dimension: '40x40' })], current)
    expect(doc.added).toHaveLength(1)
    expect(doc.added[0]).toMatchObject({ status: 'Blocked', plotArea: 1600, facing: 'North', buaOverride: 2200, dimension: '40x40' })
    expect(doc.added[0]).not.toHaveProperty('note')
    expect(doc.added[0]).not.toHaveProperty('plc')
    expect(stats.refreshed).toBe(1)
  })

  it('Sold is never changed, even when the plot is released and the sheet says Available', () => {
    const current = { added: [unit(`U-RP-${RELEASED_A}`, RELEASED_A, 'Sold')], updated: {}, removed: [] }
    const { doc, conflicts } = reconcile([villa(RELEASED_A, { status: 'Available', plotArea: 1700 })], current)
    expect(doc.added[0].status).toBe('Sold')
    expect(doc.added[0].plotArea).toBe(1700)
    expect(conflicts.releasedButSold).toEqual([String(RELEASED_A)])
  })

  it('does not mutate the current document', () => {
    const current = { added: [unit(`U-RP-${UNRELEASED}`, UNRELEASED, 'Blocked')], updated: {}, removed: [] }
    const snapshot = structuredClone(current)
    reconcile([villa(UNRELEASED, { plotArea: 1 }), villa(RELEASED_A)], current)
    expect(current).toEqual(snapshot)
  })

  it('releasedMissingFromSheet lists released sites not seen in the sheet, including via clubbed plots', () => {
    const { conflicts } = reconcile([villa('C1', { plot1: String(RELEASED_A), plot2: String(RELEASED_B) })])
    expect(conflicts.releasedMissingFromSheet).toEqual(RELEASED_SITES.slice(2))
    expect(reconcile(RELEASED_SITES.map(site => villa(site))).conflicts.releasedMissingFromSheet).toEqual([])
  })

  it('sheetVillaOverlapsSoldPlot: new villa touching a Sold plot is skipped', () => {
    const current = { added: [unit(`U-RP-${UNRELEASED}`, UNRELEASED, 'Sold')], updated: {}, removed: [] }
    const { doc, conflicts, stats } = reconcile([villa('C9', { plot1: String(UNRELEASED), plot2: '2' })], current)
    expect(conflicts.sheetVillaOverlapsSoldPlot).toEqual([{ villa: 'C9', plots: [UNRELEASED] }])
    expect(doc.added).toHaveLength(1)
    expect(stats.skipped).toBe(1)
  })

  it('Sold via the updated overlay also blocks overlapping new villas', () => {
    const current = { added: [unit(`U-RP-${UNRELEASED}`, UNRELEASED, 'Available')], updated: { [`U-RP-${UNRELEASED}`]: { status: 'Sold' } }, removed: [] }
    const { conflicts } = reconcile([villa('C9', { plot1: String(UNRELEASED), plot2: '2' })], current)
    expect(conflicts.sheetVillaOverlapsSoldPlot).toHaveLength(1)
  })

  it('releasedButSold also honours Sold set via the updated overlay', () => {
    const current = { added: [unit(`U-RP-${RELEASED_A}`, RELEASED_A, 'Available')], updated: { [`U-RP-${RELEASED_A}`]: { status: 'Sold' } }, removed: [] }
    const { conflicts } = reconcile([], current)
    expect(conflicts.releasedButSold).toEqual([String(RELEASED_A)])
  })

  it('idInRemoved: villa whose id was removed is skipped, not re-added', () => {
    const current = { added: [], updated: {}, removed: [`U-RP-${UNRELEASED}`] }
    const { doc, conflicts, stats } = reconcile([villa(UNRELEASED)], current)
    expect(conflicts.idInRemoved).toEqual([String(UNRELEASED)])
    expect(doc.added).toEqual([])
    expect(doc.removed).toEqual([`U-RP-${UNRELEASED}`])
    expect(stats.skipped).toBe(1)
  })

  it('no villas and no current doc → empty doc, every released site missing', () => {
    const { doc, conflicts, stats } = reconcile([])
    expect(doc).toEqual({ added: [], updated: {}, removed: [], version: 1 })
    expect(conflicts.releasedMissingFromSheet).toHaveLength(53)
    expect(stats).toEqual({ sheetVillas: 0, created: 0, refreshed: 0, skipped: 0 })
  })

  it('preserves existing units not on the sheet', () => {
    const current = { added: [unit('U-RP-999', 999, 'Blocked')], updated: {}, removed: [] }
    expect(reconcile([], current).doc.added.map(item => item.id)).toEqual(['U-RP-999'])
  })

  it('refuses more than 2000 units, allows exactly 2000', () => {
    const villas = count => Array.from({ length: count }, (_, index) => villa(10000 + index))
    expect(() => reconcile(villas(2000))).not.toThrow()
    expect(() => reconcile(villas(2001))).toThrow(/2001 units exceeds 2000/)
  })
})

// Parity check against the real workbook; values never leave this process.
describe.skipIf(!process.env.COST_SHEET_XLSX)('real cost sheet parity', () => {
  it('yields 51 villas and every released site is present', async () => {
    const sheets = await readCostSheet(process.env.COST_SHEET_XLSX)
    const name = Object.keys(sheets).find(sheet => /inventory/i.test(sheet))
    const villas = buildVillas(sheets[name])
    expect(villas).toHaveLength(51)
    expect(reconcile(villas).conflicts.releasedMissingFromSheet).toEqual([])
  }, 60000)
})
