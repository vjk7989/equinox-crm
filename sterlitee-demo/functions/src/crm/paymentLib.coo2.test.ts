import { beforeEach, describe, expect, it, vi } from 'vitest'

// Payments with a cost sheet: rows match the sheet, sum to the grand total, scale exactly, never negative, fall back to % split.
const fake = vi.hoisted(() => ({
  docs: new Map<string, Record<string, unknown>>(),
  handler: null as null | ((event: unknown) => Promise<void>),
}))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({
    collection: (name: string) => ({ doc: (id: string) => ({ path: `${name}/${id}` }) }),
    runTransaction: async (run: (tx: unknown) => Promise<void>) => run({
      get: async (ref: { path: string }) => ({ exists: fake.docs.has(ref.path), data: () => fake.docs.get(ref.path) }),
      set: (ref: { path: string }, data: Record<string, unknown>) => fake.docs.set(ref.path, structuredClone(data)),
      create: (ref: { path: string }, data: Record<string, unknown>) => fake.docs.set(ref.path, structuredClone(data)),
    }),
    doc: (path: string) => ({
      path,
      get: async () => ({ exists: fake.docs.has(path), data: () => (fake.docs.has(path) ? structuredClone(fake.docs.get(path)) : undefined) }),
      create: async (data: Record<string, unknown>) => {
        if (fake.docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
        fake.docs.set(path, structuredClone(data))
      },
    }),
  }),
  FieldValue: { serverTimestamp: () => '__ts' },
}))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_path: string, handler: (event: unknown) => Promise<void>) => { fake.handler = handler; return handler } }))

await import('../dealTriggers')
const { DEFAULT_SCHEDULE, planPayments } = await import('./paymentLib')
const { priceVilla } = await import('./pricingLib')
const { sanitizeRates } = await import('./ratesLib')

const RAW_RATES = {
  baseRate: 5000, constructionRate: 2500, clubhouse: 300000, infraRate: 200, bescomRate: 150,
  gstConstruction: 0.18, gstAdditional: 0.18, legal: 25000, maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 50, gstMaintenance: 0.18, fallbackFactor: 1.6,
  far: [{ dimension: '30x40', facing: 'East', bua: 2400.555 }],
  sizes: [{ dimension: '30x40', plotArea: 1200 }],
  plc: [{ type: 'Corner', rate: 300 }],
}
const rates = sanitizeRates(RAW_RATES)!
const sheet = priceVilla({ plotArea: 1200, facing: 'East', plc: 'Corner' }, rates)!
const priced = sheet.schedule.filter(row => !row.header && typeof row.amount === 'number' && row.amount > 0)
const deal = (value: unknown) => ({ id: 'D1', unit: 'Villa 51', customer: 'Asha', execEmail: 'Ravi@X.com ', value })
const amounts = (value: unknown, rows = sheet.schedule) => planPayments(deal(value), null, '2026-12-18', rows).map(payment => payment.data.amount as number)
const sum = (list: number[]) => list.reduce((total, amount) => total + amount, 0)

describe('cost sheet fixture sanity', () => {
  it('rates are valid and the sheet schedule sums to the grand total', () => {
    expect(rates).not.toBeNull()
    expect(sum(priced.map(row => row.amount as number))).toBe(sheet.grandTotal)
  })
})

describe('planPayments with a cost sheet', () => {
  it('deal value == grand total: one payment per priced row, same amounts, same order, sum == grand total', () => {
    const payments = planPayments(deal(sheet.grandTotal), null, '2026-12-18', sheet.schedule)
    expect(payments.map(payment => payment.data.milestone)).toEqual(priced.map(row => row.particulars))
    expect(payments.map(payment => payment.data.amount)).toEqual(priced.map(row => row.amount))
    expect(sum(payments.map(payment => payment.data.amount as number))).toBe(sheet.grandTotal)
    expect(payments.map(payment => payment.id)).toEqual(priced.map((_, index) => `D1-m${index + 1}`))
  })
  it('booking advance and header rows never become payments', () => {
    const milestones = planPayments(deal(sheet.grandTotal), null, '2026-12-18', sheet.schedule).map(payment => payment.data.milestone)
    expect(milestones).not.toContain('Booking Advance (will be shifted into ATB account)')
    expect(milestones).not.toContain('ATB - AGREEMENT TO BUILD COMMENCES')
  })
  it('deal value one rupee above and below the grand total: sums are exact', () => {
    for (const value of [sheet.grandTotal - 1, sheet.grandTotal + 1]) expect(sum(amounts(value))).toBe(value)
  })
  it('a discounted deal value scales every row and sums to round(value)', () => {
    const value = Math.round(sheet.grandTotal * 0.9) + 0.4
    const scaled = amounts(value)
    expect(sum(scaled)).toBe(Math.round(value))
    scaled.forEach((amount, index) => expect(Math.abs(amount - (priced[index].amount as number) * 0.9)).toBeLessThan(2 + (priced[index].amount as number) * 0.001))
  })
  it('a fractional value that rounds to the grand total keeps the exact sheet figures', () => {
    expect(amounts(sheet.grandTotal + 0.4)).toEqual(priced.map(row => row.amount))
  })
  it('a tiny value (1 rupee) still sums exactly and no row is negative', () => {
    const tiny = amounts(1)
    expect(sum(tiny)).toBe(1)
    expect(tiny.every(amount => amount >= 0)).toBe(true)
  })
  it('every amount is a whole, non-negative rupee across many values', () => {
    for (const value of [1, 7, 999_999, 12_345_678.9, sheet.grandTotal * 2]) {
      const list = amounts(value)
      expect(list.every(amount => Number.isInteger(amount) && amount >= 0), String(value)).toBe(true)
      expect(sum(list)).toBe(Math.round(value))
    }
  })
  it('a zero, negative, NaN or string value keeps the sheet figures', () => {
    for (const value of [0, -5, Number.NaN, '12000000', null]) expect(amounts(value)).toEqual(priced.map(row => row.amount))
  })
  it('payments carry the deal owner lower-cased and trimmed, booking = unit', () => {
    const [first] = planPayments(deal(sheet.grandTotal), null, '2026-12-18', sheet.schedule)
    expect(first.data).toMatchObject({ execEmail: 'ravi@x.com', booking: 'Villa 51', customer: 'Asha', paid: 0, status: 'Due' })
  })
})

describe('fallback to the % split', () => {
  it('no sheet (null/undefined) -> one row per construction milestone summing to the deal value', () => {
    for (const rows of [null, undefined]) {
      const payments = planPayments(deal(10_000_001), null, '2026-12-18', rows)
      expect(payments).toHaveLength(DEFAULT_SCHEDULE.construction.length)
      expect(sum(payments.map(payment => payment.data.amount as number))).toBe(10_000_001)
    }
  })
  it('a sheet with only null/zero/header rows falls back too', () => {
    const rows = [{ particulars: 'x', timeline: '', amount: null }, { particulars: 'y', timeline: '', amount: 0 }, { particulars: 'h', timeline: '', amount: 5, header: true }]
    expect(planPayments(deal(1000), null, '2026-12-18', rows)).toHaveLength(DEFAULT_SCHEDULE.construction.length)
  })
  it('no sheet and no deal value -> no payments', () => {
    expect(planPayments(deal(undefined), null, '2026-12-18', null)).toEqual([])
  })
  it('a unit with no salable area gives no sheet (null), so the split is used', () => {
    expect(priceVilla({ plotArea: 0, facing: 'North' }, rates)).toBeNull()
    expect(priceVilla({ plotArea: Number.NaN, facing: '' }, rates)).toBeNull()
  })
})

describe('dealBookingPayments trigger: cost sheet vs fallback', () => {
  const fire = (after: Record<string, unknown>, before: Record<string, unknown> | null = { stage: 'Negotiation' }) =>
    fake.handler!({ time: '2026-12-18T10:00:00.000Z', params: { dealId: 'D1' }, data: { before: { data: () => before ?? undefined }, after: { data: () => after } } })
  const created = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_payments/')).map(([, data]) => data.amount as number)
  beforeEach(() => fake.docs.clear())

  it('unit + valid rates: payments follow the cost sheet and sum to the deal value', async () => {
    fake.docs.set('shared_documents/rates', { doc: { rates: RAW_RATES } })
    fake.docs.set('crm_units/villa51', { unitNo: 'Villa 51', plotArea: 1200, facing: 'East', plc: 'Corner' })
    await fire({ stage: 'Token Paid', value: sheet.grandTotal, unitId: 'villa51', execEmail: 'r@x.com' })
    expect(created()).toEqual(priced.map(row => row.amount))
  })
  it('unit missing -> % split of the deal value', async () => {
    fake.docs.set('shared_documents/rates', { doc: { rates: RAW_RATES } })
    await fire({ stage: 'Token Paid', value: 1_000_000, unitId: 'nope' })
    expect(created()).toHaveLength(DEFAULT_SCHEDULE.construction.length)
    expect(sum(created())).toBe(1_000_000)
  })
  it('no unitId -> % split', async () => {
    fake.docs.set('shared_documents/rates', { doc: { rates: RAW_RATES } })
    await fire({ stage: 'Token Paid', value: 1_000_000 })
    expect(created()).toHaveLength(DEFAULT_SCHEDULE.construction.length)
  })
  it('rates missing or invalid -> % split even with a unit', async () => {
    fake.docs.set('crm_units/villa51', { unitNo: 'Villa 51', plotArea: 1200, facing: 'East' })
    await fire({ stage: 'Token Paid', value: 1_000_000, unitId: 'villa51' })
    expect(created()).toHaveLength(DEFAULT_SCHEDULE.construction.length)
    fake.docs.clear()
    fake.docs.set('shared_documents/rates', { doc: { rates: { ...RAW_RATES, baseRate: -1 } } })
    fake.docs.set('crm_units/villa51', { unitNo: 'Villa 51', plotArea: 1200, facing: 'East' })
    await fire({ stage: 'Token Paid', value: 1_000_000, unitId: 'villa51' })
    expect(created()).toHaveLength(DEFAULT_SCHEDULE.construction.length)
  })
  it('unit without plotArea -> % split', async () => {
    fake.docs.set('shared_documents/rates', { doc: { rates: RAW_RATES } })
    fake.docs.set('crm_units/villa51', { unitNo: 'Villa 51', facing: 'East' })
    await fire({ stage: 'Token Paid', value: 1_000_000, unitId: 'villa51' })
    expect(created()).toHaveLength(DEFAULT_SCHEDULE.construction.length)
  })
})
