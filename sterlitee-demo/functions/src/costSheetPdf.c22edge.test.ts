import { inflateSync } from 'node:zlib'
import { PDFDocument } from 'pdf-lib'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The fake transaction follows Firestore's contract: reads are validated at commit, a conflicting commit is retried,
// and a create on an existing document fails with ALREADY_EXISTS (not retried).
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  type Target = { name: string; value: unknown }
  const docs = new Map<string, Data>()
  const files = new Map<string, { data: Buffer; options: Record<string, unknown> }>()
  const state = { seq: 0, written: new Map<string, number>(), saveError: null as Error | null, deleteError: null as Error | null, attempts: 0, deletes: [] as string[] }
  const write = (path: string, data: Data | null) => {
    state.seq += 1
    state.written.set(path, state.seq)
    if (data) docs.set(path, data); else docs.delete(path)
  }
  const snapshot = (path: string) => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const query = (target: Target) => ({ docs: [...docs.entries()].filter(([path, data]) => path.startsWith(`${target.name}/`) && data.unitId === target.value).map(([, data]) => ({ data: () => structuredClone(data) })) })
  const db = {
    doc: (path: string) => ({
      path,
      get: async () => snapshot(path),
      delete: async () => { state.deletes.push(path); if (state.deleteError) throw state.deleteError; write(path, null) },
    }),
    collection: (name: string) => ({ where: (_field: string, _op: string, value: unknown) => ({ name, value }) }),
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
      for (let attempt = 0; attempt < 5; attempt++) {
        state.attempts += 1
        const start = state.seq
        const reads: Target[] = []
        const creates: [string, Data][] = []
        const result = await work({
          get: async (target: Target) => { reads.push(target); await Promise.resolve(); return query(target) },
          create: (ref: { path: string }, data: Data) => { creates.push([ref.path, structuredClone(data)]) },
        })
        await Promise.resolve()
        await Promise.resolve()
        const conflict = [...state.written].some(([path, at]) => at > start && reads.some(read => path.startsWith(`${read.name}/`)))
        if (conflict) continue
        for (const [path] of creates) if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
        for (const [path, data] of creates) write(path, data)
        return result
      }
      throw Object.assign(new Error('ABORTED'), { code: 10 })
    },
  }
  return { docs, files, db, state, handler: null as null | ((request: unknown) => Promise<Record<string, unknown>>) }
})
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db }))
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({ bucket: () => ({ name: 'test-bucket', file: (path: string) => ({ save: async (data: Buffer, options: Record<string, unknown>) => {
    if (fake.state.saveError) throw fake.state.saveError
    fake.files.set(path, { data, options })
  } }) }) }),
}))
vi.mock('firebase-functions/v2/https', () => ({
  HttpsError: class extends Error { code: string; constructor(code: string, message: string) { super(message); this.code = code } },
  onCall: (_options: unknown, handler: (request: unknown) => Promise<Record<string, unknown>>) => { fake.handler = handler; return handler },
}))
await import('./costSheetPdf')
const { renderCostSheetPdf, pdfRupees } = await import('./crm/costSheetPdfLib')
const { priceVilla } = await import('./crm/pricingLib')
type Rates = import('./crm/pricingLib').Rates
type CostSheetPdfInput = import('./crm/costSheetPdfLib').CostSheetPdfInput

function contentText(pdf: Uint8Array): string {
  const raw = Buffer.from(pdf)
  const chunks: string[] = []
  let at = 0
  while ((at = raw.indexOf('stream', at)) !== -1) {
    const start = raw[at + 6] === 0x0d ? at + 8 : at + 7
    const end = raw.indexOf('endstream', start)
    if (end === -1) break
    const body = raw.subarray(start, end)
    try { chunks.push(inflateSync(body).toString('latin1')) } catch { chunks.push(body.toString('latin1')) }
    at = end + 9
  }
  return chunks.join('\n').replace(/<([0-9A-Fa-f]+)>/g, (_match, hex: string) => Buffer.from(hex, 'hex').toString('latin1'))
}

const RATES = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }], sizes: [], plc: [{ type: 'East', rate: 500 }],
  premiums: [{ id: 'corner', label: 'Corner', basis: 'fixed', amount: 100000, taxable: true }],
  costSheetTemplate: { title: 'Offer', validityDays: 10 },
}
const TYPE = { id: 'v3', label: '3BHK', config: '3BHK', bua: 3200, carpet: 2000, specs: [], floorPlans: [], priceBasis: { baseRate: 11000 }, active: true }
const UNIT = { project: 'Palm Grove', unitNo: 'V-7', plotArea: 1500, facing: 'East', plc: 'East', villaTypeId: 'v3', premiumIds: ['corner'] }
const ALLOW_EXEC = { bookingRoles: ['manager', 'executive'], pricingRoles: [] }
const call = (unitId: unknown, email = 'exec@x.com') => fake.handler!({ data: { unitId }, auth: { token: { email, email_verified: true, name: 'Exec' } } })
const sheetRows = () => [...fake.docs.keys()].filter(path => path.startsWith('cost_sheets/')).sort()
const fileOf = (path: string) => new Uint8Array(fake.files.get(path)!.data)

beforeEach(() => {
  fake.docs.clear(); fake.files.clear()
  Object.assign(fake.state, { seq: 0, saveError: null, deleteError: null, attempts: 0, deletes: [] })
  fake.state.written.clear()
  fake.docs.set('allowlist/exec@x.com', { role: 'executive' })
  fake.docs.set('allowlist/mgr@x.com', { role: 'manager' })
  fake.docs.set('allowlist/head@x.com', { role: 'sales-head' })
  fake.docs.set('shared_documents/rates', { doc: { rates: RATES } })
  fake.docs.set('shared_documents/crm_settings', { doc: { villaTypes: [TYPE], permissions: ALLOW_EXEC } })
  fake.docs.set('crm_units/v-7', UNIT)
})

describe('issueCostSheet: concurrency and version numbers', () => {
  it('two concurrent issues on one villa give v1 and v2, never two v1s', async () => {
    const results = await Promise.all([call('v-7'), call('v-7')])
    expect(results.map(item => item.version).sort()).toEqual([1, 2])
    expect(sheetRows()).toEqual(['cost_sheets/v-7_v1', 'cost_sheets/v-7_v2'])
    expect([...fake.files.keys()].sort()).toEqual(['cost-sheets/v-7/v1.pdf', 'cost-sheets/v-7/v2.pdf'])
  })
  it('five concurrent issues get five distinct, gap-free numbers', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => call('v-7')))
    expect(results.map(item => item.version).sort((a, b) => Number(a) - Number(b))).toEqual([1, 2, 3, 4, 5])
  })
  it('concurrent issues on different villas do not consume each other\'s numbers', async () => {
    fake.docs.set('crm_units/v-8', { ...UNIT, unitNo: 'V-8' })
    const [a, b] = await Promise.all([call('v-7'), call('v-8')])
    expect([a.id, b.id]).toEqual(['v-7_v1', 'v-8_v1'])
  })
  it('v10 follows v9: the max is numeric, not by id or string order', async () => {
    for (let version = 1; version <= 9; version++) fake.docs.set(`cost_sheets/v-7_v${version}`, { unitId: 'v-7', version })
    expect(await call('v-7')).toMatchObject({ id: 'v-7_v10', version: 10, path: 'cost-sheets/v-7/v10.pdf' })
    expect(await call('v-7')).toMatchObject({ version: 11 })
  })
  it('the next number is max + 1 even with gaps and unordered rows (v2, v10, v3)', async () => {
    for (const version of [2, 10, 3]) fake.docs.set(`cost_sheets/v-7_v${version}`, { unitId: 'v-7', version })
    expect(await call('v-7')).toMatchObject({ version: 11 })
  })
  it('a row with a junk version number does not break numbering', async () => {
    fake.docs.set('cost_sheets/v-7_vx', { unitId: 'v-7', version: 'x' })
    fake.docs.set('cost_sheets/v-7_v4', { unitId: 'v-7', version: '4' })
    expect(await call('v-7')).toMatchObject({ version: 5 })
  })
})

describe('issueCostSheet: unitId boundaries', () => {
  it('rejects ids with "/" anywhere', async () => {
    for (const bad of ['/', 'a/', '/a', 'a/b/c', '../v-7']) await expect(call(bad), bad).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(sheetRows()).toEqual([])
  })
  it('rejects "." and ".." as an id (not valid Firestore ids, and ".." in a storage path)', async () => {
    for (const bad of ['..', '.']) await expect(call(bad), bad).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('accepts exactly 200 characters and rejects 201 and 500', async () => {
    const id200 = 'a'.repeat(200)
    fake.docs.set(`crm_units/${id200}`, UNIT)
    expect(await call(id200)).toMatchObject({ id: `${id200}_v1`, path: `cost-sheets/${id200}/v1.pdf` })
    fake.docs.set(`crm_units/${'a'.repeat(201)}`, UNIT)
    await expect(call('a'.repeat(201))).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call('a'.repeat(500))).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('whitespace-only, null and object ids are invalid; surrounding spaces are trimmed', async () => {
    for (const bad of ['   ', null, { id: 'v-7' }, ['v-7']]) await expect(call(bad)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(await call('  v-7  ')).toMatchObject({ id: 'v-7_v1' })
  })
  it('a missing data payload is invalid, not a crash', async () => {
    await expect(fake.handler!({ auth: { token: { email: 'exec@x.com', email_verified: true } } })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('the URL encodes the storage path of an id with spaces and symbols', async () => {
    fake.docs.set('crm_units/V 7&x', UNIT)
    const result = await call('V 7&x')
    expect(String(result.url)).toContain(`/o/${encodeURIComponent('cost-sheets/V 7&x/v1.pdf')}?alt=media`)
  })
})

async function expectFriendlyUploadError(result: Promise<unknown>) {
  const error = await result.then(() => null, (caught: unknown) => caught as { code?: string; message?: string })
  expect(error).not.toBeNull()
  expect(error!.code).toBe('internal')
  expect(error!.message).not.toContain('storage down')
}

describe('issueCostSheet: failure paths', () => {
  it('an upload failure deletes the version row and surfaces the error', async () => {
    fake.state.saveError = new Error('storage down')
    await expectFriendlyUploadError(call('v-7'))
    expect(fake.state.deletes).toEqual(['cost_sheets/v-7_v1'])
    expect(sheetRows()).toEqual([])
    fake.state.saveError = null
    expect(await call('v-7')).toMatchObject({ version: 1 })
  })
  it('when the clean-up delete also fails, the upload error is still the one thrown and a dead row is left behind', async () => {
    fake.state.saveError = new Error('storage down')
    fake.state.deleteError = new Error('firestore down')
    await expectFriendlyUploadError(call('v-7'))
    // Current behaviour: the delete error is swallowed and v1 stays as a row pointing at a PDF that does not exist.
    expect(sheetRows()).toEqual(['cost_sheets/v-7_v1'])
    expect(fake.files.has('cost-sheets/v-7/v1.pdf')).toBe(false)
    fake.state.saveError = null; fake.state.deleteError = null
    expect(await call('v-7')).toMatchObject({ version: 2 })
  })
  it('an upload failure is reported as internal with the friendly message only', async () => {
    fake.state.saveError = new Error('storage down')
    await expect(call('v-7')).rejects.toMatchObject({ code: 'internal', message: 'Could not save the PDF. Try again.' })
  })
})

describe('issueCostSheet: snapshots are immutable', () => {
  it('v1 keeps its snapshot and template after rates, labels, template and premiums change and v2 is issued', async () => {
    await call('v-7')
    const first = structuredClone(fake.docs.get('cost_sheets/v-7_v1')) as { template: unknown; snapshot: { sheet: { grandTotal: number } } }
    const changed = { ...RATES, baseRate: 12000, premiums: [{ ...RATES.premiums[0], amount: 250000 }], labels: { grandTotal: 'Payable' }, costSheetTemplate: { title: 'Revised offer', validityDays: 3 } }
    fake.docs.set('shared_documents/rates', { doc: { rates: changed } })
    await call('v-7')
    expect(fake.docs.get('cost_sheets/v-7_v1')).toEqual(first)
    expect(first.template).toMatchObject({ title: 'Offer', validityDays: 10 })
    const second = fake.docs.get('cost_sheets/v-7_v2') as typeof first
    expect(second.template).toMatchObject({ title: 'Revised offer' })
    expect(second.snapshot.sheet.grandTotal).toBeGreaterThan(first.snapshot.sheet.grandTotal)
    expect(contentText(fileOf('cost-sheets/v-7/v2.pdf'))).toContain('Revised offer')
    expect(contentText(fileOf('cost-sheets/v-7/v1.pdf'))).not.toContain('Revised offer')
  })
  it('the stored snapshot has no undefined values and survives a NaN plot area', async () => {
    fake.docs.set('crm_units/v-7', { ...UNIT, plotArea: undefined })
    await call('v-7')
    const stored = fake.docs.get('cost_sheets/v-7_v1') as { snapshot: { input: Record<string, unknown> } }
    expect(JSON.stringify(stored)).not.toContain('NaN')
    expect(stored.snapshot.input.plotArea).toBeNull()
  })
})

describe('issueCostSheet: villa with no plot area', () => {
  it('still issues (priced from the villa type), and the PDF carries the plot-area-missing warning', async () => {
    fake.docs.set('crm_units/v-7', { ...UNIT, plotArea: '' })
    const result = await call('v-7')
    expect(result).toMatchObject({ version: 1 })
    const stored = fake.docs.get('cost_sheets/v-7_v1') as { snapshot: { sheet: { warnings?: string[] } } }
    expect(stored.snapshot.sheet.warnings).toEqual(['plot-area-missing'])
    const text = contentText(fileOf('cost-sheets/v-7/v1.pdf'))
    expect(text).toMatch(/Plot area missing/i)
  })
})

describe('issueCostSheet: who may issue follows the admin role settings (AC: admin is supreme)', () => {
  it('a custom role the admin allowed to book may issue', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { villaTypes: [TYPE], permissions: { bookingRoles: ['sales-head'], pricingRoles: [] } } })
    await expect(call('v-7', 'head@x.com')).resolves.toMatchObject({ version: 1 })
  })
  it('an executive is refused when permissions were never saved (defaults: booking manager only, pricing nobody), matching the page', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { villaTypes: [TYPE] } })
    await expect(call('v-7', 'exec@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    expect(sheetRows()).toEqual([])
  })
  it('a role the admin gave neither booking nor pricing is refused, as the page hides the button for it', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { villaTypes: [TYPE], permissions: { bookingRoles: ['manager'], pricingRoles: [] } } })
    await expect(call('v-7', 'exec@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

const LIB_RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }], sizes: [{ dimension: '30 X 50', plotArea: 1500 }], plc: [{ type: 'East', rate: 500 }],
  premiums: [{ id: 'corner', label: 'Corner premium', basis: 'fixed', amount: 100000, taxable: true }],
}
const SHEET = priceVilla({ plotArea: 1500, facing: 'East', plc: 'East', premiumIds: ['corner'] }, LIB_RATES)!
const pdfInput = (extra: Partial<CostSheetPdfInput> = {}): CostSheetPdfInput => ({ project: 'Palm Grove', unitNo: '7', version: 1, issuedOn: '2026-12-19', sheet: SHEET, plotArea: 1500, facing: 'East', rates: LIB_RATES, ...extra })

describe('renderCostSheetPdf: hostile labels', () => {
  const nasty = ['₹₹₹ amount', 'कुल राशि', 'Total 🏡🎉', 'W'.repeat(600), '', '   ', '\u0000\u0007ctl', '\ud800 lone surrogate', 'line\r\nbreak\ttab', '€ ™ ‰ ¥ ©']
  it.each(nasty)('labels and template set to %j do not throw', async label => {
    const labels = { sheetTitle: label, grandTotal: label, villaNo: label, plotArea: label, scheduleHeading: label, termsHeading: label, validityNote: `${label} {days}` }
    const rates = { ...LIB_RATES, labels, costSheetTemplate: { title: label, footer: label, validityDays: 7 } } as Rates
    const sheet = { ...SHEET, plcLabel: label, premiums: [{ id: 'p', label, amount: 1 }], schedule: [...SHEET.schedule, { particulars: label, percentage: label, timeline: label, amount: 5 }], terms: [label] } as typeof SHEET
    const pdf = await renderCostSheetPdf(pdfInput({ project: label, unitNo: label, villaType: label, facing: label, rates, sheet }))
    expect((await PDFDocument.load(pdf)).getPageCount()).toBeGreaterThanOrEqual(1)
  }, 30000)
  it('₹ becomes Rs., Hindi and emoji become ? marks, nothing is dropped silently', async () => {
    const rates = { ...LIB_RATES, labels: { grandTotal: '₹ कुल 🏡' } } as Rates
    const text = contentText(await renderCostSheetPdf(pdfInput({ rates })))
    expect(text).toContain('Rs. ??? ??')
  })
  it('a very long unbroken label is wrapped onto several lines within the page width', async () => {
    const long = 'Z'.repeat(600)
    const sheet = { ...SHEET, premiums: [{ id: 'p', label: long, amount: 1 }] } as typeof SHEET
    const text = contentText(await renderCostSheetPdf(pdfInput({ sheet })))
    expect(text).not.toContain(long)
    expect(text.match(/Z{10,}/g)!.length).toBeGreaterThan(2)
  }, 30000)
})

describe('renderCostSheetPdf: schedule over many pages', () => {
  const rowsOf = (count: number) => Array.from({ length: count }, (_, index) => ({ particulars: `Stage ${index + 1}`, percentage: `${index % 10}%`, timeline: `Month ${index + 1}`, amount: index % 7 === 0 ? null : 1000 * (index + 1), ...(index % 15 === 0 ? { header: true } : {}), ...(index % 11 === 0 ? { memo: true } : {}) }))
  it.each([61, 120, 400])('%i schedule rows run to more pages, with every row and a page footer on each', async count => {
    const pdf = await renderCostSheetPdf(pdfInput({ sheet: { ...SHEET, schedule: rowsOf(count) } }))
    const pages = (await PDFDocument.load(pdf)).getPageCount()
    expect(pages).toBeGreaterThan(2)
    const text = contentText(pdf)
    expect(text).toContain(`Stage ${count}`)
    expect(text).toContain(`Page ${pages} of ${pages}`)
  }, 30000)
  it('an empty schedule and no terms still render', async () => {
    const pdf = await renderCostSheetPdf(pdfInput({ sheet: { ...SHEET, schedule: [], terms: [] } }))
    expect(Buffer.from(pdf).subarray(0, 4).toString()).toBe('%PDF')
  })
})

describe('renderCostSheetPdf: plot area row', () => {
  it('plot area is shown as an area, not as a rupee amount', async () => {
    const text = contentText(await renderCostSheetPdf(pdfInput({ plotArea: 1500 })))
    expect(text).not.toContain(pdfRupees(1500))
  })
  it('a zero plot area is not printed as "Rs. 0"', async () => {
    const text = contentText(await renderCostSheetPdf(pdfInput({ plotArea: 0, sheet: { ...SHEET, warnings: ['plot-area-missing'] } })))
    expect(text).not.toMatch(/Plot area\s*\)?\s*Tj[\s\S]{0,80}Rs\. 0\b/)
    expect(text).toMatch(/Plot area missing/i)
  })
})
