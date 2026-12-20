import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SCHEDULE, planPayments, type PaymentLink } from './crm/paymentLib'
import { priceVilla, type Rates } from './crm/pricingLib'

// P4-16 edge cases: customer matching, idempotency, numbering and the payment link fields.
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const merge = (cur: Data, patch: Data) => {
    for (const [k, v] of Object.entries(patch)) cur[k] = (v as { union?: unknown[] })?.union ? [...new Set([...((cur[k] as unknown[]) ?? []), ...(v as { union: unknown[] }).union])] : v
  }
  const ref = (path: string) => ({
    path, id: path.split('/')[1],
    get: async () => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }),
    create: async (data: Data) => {
      if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
      docs.set(path, structuredClone(data))
    },
    update: async (patch: Data) => {
      if (!docs.has(path)) throw new Error(`NOT_FOUND ${path}`)
      merge(docs.get(path) as Data, patch)
    },
  })
  const collection = (name: string) => ({
    doc: (id: string) => ref(`${name}/${id}`),
    where: (field: string, op: string, value: string) => {
      if (op !== 'array-contains') throw new Error(`fake: unsupported ${op}`)
      return {
        limit: () => ({
          get: async () => ({ docs: [...docs.entries()].filter(([p, d]) => p.startsWith(`${name}/`) && (d[field] as string[] | undefined)?.includes(value)).map(([p]) => { const r = ref(p); return { id: r.id, ref: r } }).slice(0, 1) }),
        }),
      }
    },
  })
  const tx = {
    get: (r: { get: () => unknown }) => r.get(),
    set: (r: { path: string }, data: Data) => docs.set(r.path, structuredClone(data)),
    create: (r: { path: string }, data: Data) => {
      if (docs.has(r.path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
      docs.set(r.path, structuredClone(data))
    },
  }
  return { docs, db: { doc: ref, collection, runTransaction: async (run: (t: unknown) => Promise<void>) => run(tx) }, handler: null as null | ((event: unknown) => Promise<void>) }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts', arrayUnion: (...union: unknown[]) => ({ union }) } }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_path: string, handler: (event: unknown) => Promise<void>) => { fake.handler = handler; return handler } }))

await import('./dealTriggers')

type Row = Record<string, any>
const fire = (dealId: string, before: unknown, after: unknown, time = '2026-12-18T10:00:00.000Z') =>
  fake.handler!({ time, params: { dealId }, data: { before: { data: () => before ?? undefined }, after: { data: () => after ?? undefined } } })
const deal = (extra: Row = {}) => ({ stage: 'Token Paid', unit: 'V-1', customer: 'Asha', phone: '+91 98765 43210', value: 5000000, project: 'Regal Park', execEmail: 'E@x.com', ...extra })
const at = (path: string) => fake.docs.get(path) as Row | undefined
const keys = (prefix: string) => [...fake.docs.keys()].filter(k => k.startsWith(prefix))
const settings = (doc: Row) => fake.docs.set('shared_documents/crm_settings', { doc })
const NEG = { stage: 'Negotiation' }

beforeEach(() => {
  fake.docs.clear()
  settings({})
})

describe('customer matching', () => {
  it.each([['+91 98765 43210'], ['98765 43210'], ['098765 43210'], ['+91-98765-43210'], ['919876543210']])('matches phone %s to the stored 10 digits', async phone => {
    await fire('D1', NEG, deal())
    await fire('D2', NEG, deal({ phone }))
    expect(at('crm_bookings/B-D2')?.customerId).toBe('C-D1')
    expect(at('crm_customers/C-D2')).toBeUndefined()
  })
  it('stores the normalised phone and PAN on a new customer', async () => {
    await fire('D1', NEG, deal({ phone: '0 98765 43210', pan: ' abcde 1234f ' }))
    expect(at('crm_customers/C-D1')).toMatchObject({ phones: ['9876543210'], pans: ['ABCDE1234F'] })
    expect(at('crm_customers/C-D1')?.applicants[0]).toMatchObject({ role: 'primary', name: 'Asha', phone: '9876543210', pan: 'ABCDE1234F' })
  })
  it('matches PAN regardless of case and whitespace', async () => {
    await fire('D1', NEG, deal({ phone: '', pan: 'ABCDE1234F' }))
    await fire('D2', NEG, deal({ phone: '', pan: '  abcde 1234 f\t' }))
    expect(at('crm_bookings/B-D2')?.customerId).toBe('C-D1')
  })
  it('a phone shorter than 10 digits is never used to match', async () => {
    await fire('D1', NEG, deal({ phone: '12345' }))
    await fire('D2', NEG, deal({ phone: '12345' }))
    expect(at('crm_bookings/B-D2')?.customerId).toBe('C-D2')
  })
  it('no phone and no PAN makes a customer keyed by the deal', async () => {
    await fire('D1', NEG, deal({ phone: undefined, pan: undefined }))
    await fire('D2', NEG, deal({ phone: undefined, pan: undefined }))
    expect(at('crm_customers/C-D1')).toMatchObject({ phones: [], pans: [] })
    expect(at('crm_bookings/B-D2')?.customerId).toBe('C-D2')
  })
  it('phone matching one customer and PAN another: the valid-PAN match wins, a warning is logged without personal data', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fake.docs.set('crm_customers/C-X', { phones: ['9876543210'], pans: [], dealIds: ['DX'] })
    fake.docs.set('crm_customers/C-Y', { phones: [], pans: ['ABCDE1234F'], dealIds: ['DY'] })
    await fire('D1', NEG, deal({ pan: 'ABCDE1234F' }))
    expect(at('crm_bookings/B-D1')?.customerId).toBe('C-Y')
    expect(at('crm_customers/C-Y')?.dealIds).toEqual(['DY', 'D1'])
    expect(at('crm_customers/C-X')?.dealIds).toEqual(['DX'])
    expect(at('crm_customers/C-D1')).toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/9876543210|ABCDE1234F/)
    warn.mockRestore()
  })
  // BUG dealTriggers.ts:218: a matched customer only gets the deal id; the deal's phone/PAN are not added to phones/pans, so the same buyer
  // coming back with that PAN and a new phone becomes a second customer (Q4 says one per buyer). Fix: also arrayUnion the 10-digit phone
  // and the PAN into phones/pans on the hit.
  it('a reused customer learns the new PAN, so a later deal with only that PAN still matches', async () => {
    await fire('D1', NEG, deal({ pan: '' }))
    await fire('D2', NEG, deal({ pan: 'ABCDE1234F' }))
    await fire('D3', NEG, deal({ phone: '9000000000', pan: 'ABCDE1234F' }))
    expect(at('crm_bookings/B-D3')?.customerId).toBe('C-D1')
  })
  // BUG dealTriggers.ts:208,213: panOf keeps any letters/digits, so placeholders such as 'NA', 'n/a' or 'NIL' become match keys and merge
  // unrelated buyers into one customer. Fix: use the PAN only when it matches /^[A-Z]{5}[0-9]{4}[A-Z]$/ (else '').
  it('a placeholder PAN never merges two different buyers', async () => {
    await fire('D1', NEG, deal({ phone: '9000000001', pan: 'NA' }))
    await fire('D2', NEG, deal({ phone: '9000000002', pan: 'n/a' }))
    expect(at('crm_bookings/B-D2')?.customerId).toBe('C-D2')
  })
})

describe('idempotency and stage moves', () => {
  it('running twice keeps one booking, one number, one counter step and no extra payments', async () => {
    await fire('D1', NEG, deal())
    const booking = structuredClone(at('crm_bookings/B-D1'))
    const payments = keys('crm_payments/').length
    await fire('D1', NEG, deal())
    expect(at('crm_bookings/B-D1')).toEqual(booking)
    expect(keys('crm_payments/')).toHaveLength(payments)
    expect(at('number_counters/sterlitee-developers-llp_booking_2026-27')?.seq).toBe(1)
    expect(at('crm_customers/C-D1')?.dealIds).toEqual(['D1'])
  })
  it('a deal created straight at a booking stage is booked', async () => {
    await fire('D1', undefined, deal())
    expect(at('crm_bookings/B-D1')?.status).toBe('provisional')
  })
  it('moving back to an earlier stage and forward again reuses the booking and its number', async () => {
    await fire('D1', NEG, deal())
    const number = at('crm_bookings/B-D1')?.number
    await fire('D1', deal(), deal({ stage: 'Negotiation' }))
    expect(at('crm_bookings/B-D1')?.status).toBe('provisional')
    await fire('D1', NEG, deal({ stage: 'Agreement' }))
    expect(at('crm_bookings/B-D1')?.number).toBe(number)
    expect(at('number_counters/sterlitee-developers-llp_booking_2026-27')?.seq).toBe(1)
  })
  it('a provisional booking follows a villa change and logs it; nothing else is created', async () => {
    await fire('D1', NEG, deal({ unitId: 'U1' }))
    await fire('D1', deal({ unitId: 'U1' }), deal({ stage: 'Agreement', unitId: 'U2', unit: 'V-2' }))
    expect(at('crm_bookings/B-D1')?.unitId).toBe('U2')
    expect(keys('crm_bookings/')).toEqual(['crm_bookings/B-D1', expect.stringMatching(/^crm_bookings\/B-D1\/log\//)])
    expect(at(keys('crm_bookings/B-D1/log/')[0])).toMatchObject({ kind: 'unit-change', from: 'U1', to: 'U2' })
    expect(at('number_counters/sterlitee-developers-llp_booking_2026-27')?.seq).toBe(1)
  })
  it('a confirmed booking keeps its villa and a warning is logged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await fire('D1', NEG, deal({ unitId: 'U1' }))
    fake.docs.set('crm_bookings/B-D1', { ...at('crm_bookings/B-D1'), status: 'confirmed' })
    await fire('D1', deal({ unitId: 'U1' }), deal({ stage: 'Agreement', unitId: 'U2' }))
    expect(at('crm_bookings/B-D1')?.unitId).toBe('U1')
    expect(keys('crm_bookings/B-D1/log/')).toEqual([])
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
  it('an archived booking is not recreated when the deal re-enters a booking stage', async () => {
    await fire('D1', NEG, deal())
    fake.docs.set('crm_bookings/B-D1', { ...at('crm_bookings/B-D1'), status: 'cancelled', archived: true })
    await fire('D1', NEG, deal())
    expect(at('crm_bookings/B-D1')).toMatchObject({ status: 'cancelled', archived: true })
  })
  it('a deleted deal or a legacy deal does nothing', async () => {
    await fire('D1', deal(), undefined)
    await fire('D2', NEG, deal({ legacy: true }))
    expect(keys('crm_')).toEqual([])
  })
  it('the booking is provisional with kycComplete set and every record carries the archive fields', async () => {
    await fire('D1', NEG, deal({ value: 1234567.6 }))
    expect(at('crm_bookings/B-D1')).toMatchObject({
      status: 'provisional', kycComplete: false, agreedValuePaise: 123456800, archived: false, archivedAt: null, archivedBy: null,
      ats: { status: 'Not started', version: 0 }, atb: { status: 'Not started', version: 0 }, esign: { status: 'not-configured' }, execEmail: 'e@x.com',
    })
    expect(at('crm_customers/C-D1')).toMatchObject({ archived: false, archivedAt: null, archivedBy: null })
  })
  it('a zero, negative or missing deal value gives agreedValuePaise 0 and no failure', async () => {
    await fire('D1', NEG, deal({ value: -5 }))
    await fire('D2', NEG, deal({ value: undefined, phone: '9000000002' }))
    expect(at('crm_bookings/B-D1')?.agreedValuePaise).toBe(0)
    expect(at('crm_bookings/B-D2')?.agreedValuePaise).toBe(0)
  })
})

describe('numbering', () => {
  it('a missing series falls back to the default format of the default entity', async () => {
    await fire('D1', NEG, deal())
    expect(at('crm_bookings/B-D1')?.number).toBe('SDL/BOOKING/2026-27/0001')
  })
  it("uses the project's entity and its own series", async () => {
    settings({
      entities: [{ id: 'sterlitee-developers-llp', name: 'Sterlitee Developers LLP', code: 'SDL' }, { id: 'abc-co', name: 'ABC Co', code: 'ABC', numbering: { booking: { format: '{ENTITY}/B/{FY}/{SEQ:3}', reset: 'fy' } } }],
      projectMeta: { 'Regal Park': { entityId: 'abc-co' } },
    })
    await fire('D1', NEG, deal())
    expect(at('crm_bookings/B-D1')).toMatchObject({ number: 'ABC/B/2026-27/001', entityId: 'abc-co', projectId: 'Regal Park' })
    expect(at('crm_payments/D1-m1')).toMatchObject({ entityId: 'abc-co' })
    expect(at('number_counters/abc-co_booking_2026-27')?.seq).toBe(1)
  })
  it('a project mapped to an entity that no longer exists falls back to the default entity', async () => {
    settings({ projectMeta: { 'Regal Park': { entityId: 'gone-co' } } })
    await fire('D1', NEG, deal())
    expect(at('crm_bookings/B-D1')).toMatchObject({ entityId: 'sterlitee-developers-llp', number: 'SDL/BOOKING/2026-27/0001' })
  })
  it('an invalid admin format (no {FY} with a yearly reset) falls back to the default format', async () => {
    settings({ entities: [{ id: 'sterlitee-developers-llp', name: 'Sterlitee Developers LLP', code: 'SDL', numbering: { booking: { format: 'BK-{SEQ:2}', reset: 'fy' } } }] })
    await fire('D1', NEG, deal())
    expect(at('crm_bookings/B-D1')?.number).toBe('SDL/BOOKING/2026-27/0001')
  })
  it('a never-reset series keeps counting across years', async () => {
    settings({ entities: [{ id: 'sterlitee-developers-llp', name: 'Sterlitee Developers LLP', code: 'SDL', numbering: { booking: { format: 'BK-{SEQ:3}', reset: 'never' } } }] })
    await fire('D1', NEG, deal(), '2027-03-30T10:00:00.000Z')
    await fire('D2', NEG, deal({ phone: '9000000002' }), '2027-04-02T10:00:00.000Z')
    expect([at('crm_bookings/B-D1')?.number, at('crm_bookings/B-D2')?.number]).toEqual(['BK-001', 'BK-002'])
  })
  it('a yearly series rolls over on 1 April', async () => {
    await fire('D1', NEG, deal(), '2027-03-31T10:00:00.000Z')
    await fire('D2', NEG, deal({ phone: '9000000002' }), '2027-04-01T10:00:00.000Z')
    expect(at('crm_bookings/B-D1')?.number).toBe('SDL/BOOKING/2026-27/0001')
    expect(at('crm_bookings/B-D2')?.number).toBe('SDL/BOOKING/2027-28/0001')
  })
  it('continues after a gap in the counter and never reuses a number', async () => {
    fake.docs.set('number_counters/sterlitee-developers-llp_booking_2026-27', { seq: 41 })
    await fire('D1', NEG, deal())
    await fire('D2', NEG, deal({ phone: '9000000002' }))
    expect([at('crm_bookings/B-D1')?.number, at('crm_bookings/B-D2')?.number]).toEqual(['SDL/BOOKING/2026-27/0042', 'SDL/BOOKING/2026-27/0043'])
  })
  // BUG dealTriggers.ts:57: bookedOn is the UTC date of the event, so a booking made between 00:00 and 05:30 IST on 1 April is numbered (and
  // dated) in the previous financial year. Fix: `const bookedOn = istDate(event.time)` (moneyLib), as numberingLib already reads dates in IST.
  it('a booking at 00:30 IST on 1 April is numbered in the new financial year', async () => {
    await fire('D1', NEG, deal(), '2027-03-31T19:00:00.000Z')
    expect(at('crm_bookings/B-D1')?.number).toBe('SDL/BOOKING/2027-28/0001')
  })
})

describe('payment link fields', () => {
  it('every payment row carries the link and the admin row mapping; unmapped rows get blank track and false', async () => {
    settings({ bookings: { rowTrack: { c2: 'construction' }, rowNeedsCertification: { c2: true, c3: 'yes' } } })
    await fire('D1', NEG, deal())
    const rows = keys('crm_payments/').map(k => at(k)!)
    expect(rows.length).toBe(DEFAULT_SCHEDULE.construction.length)
    for (const row of rows) expect(row).toMatchObject({ bookingId: 'B-D1', customerId: 'C-D1', entityId: 'sterlitee-developers-llp', projectId: 'Regal Park' })
    expect(rows.map(r => r.rowKey)).toEqual(DEFAULT_SCHEDULE.construction.map((_, i) => `c${i + 1}`))
    expect(at('crm_payments/D1-m2')).toMatchObject({ track: 'construction', needsCertification: true })
    expect(at('crm_payments/D1-m3')).toMatchObject({ track: '', needsCertification: false })
  })
  it('a deal without a project gets a blank projectId and the default entity', async () => {
    await fire('D1', NEG, deal({ project: undefined }))
    expect(at('crm_payments/D1-m1')).toMatchObject({ projectId: '', entityId: 'sterlitee-developers-llp' })
  })
})

// Shape checks on the pure libraries (no Firestore involved).
const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }, { dimension: '40 X 60', facing: 'East', bua: 4000 }],
  sizes: [{ dimension: '30 X 50', plotArea: 1500 }],
  plc: [{ type: 'East Facing', rate: 500 }],
}

describe('ScheduleRow.key', () => {
  const sheet = (rates: Rates = RATES, plotArea = 1500) => priceVilla({ plotArea, facing: 'East' }, rates)!
  it('every row has a key, the keys are unique and in a fixed order', () => {
    const rows = sheet().schedule
    const rowKeys = rows.map(r => r.key)
    expect(rowKeys.every(k => typeof k === 'string' && k.length > 0)).toBe(true)
    expect(new Set(rowKeys).size).toBe(rowKeys.length)
    expect(rowKeys).toEqual(['booking', 'ats', 'saleDeed', 'atb', ...DEFAULT_SCHEDULE.construction.map((_, i) => `c${i + 1}`), 'beforePossession'])
  })
  it('keys are stable across villas, prices and renamed fixed rows; only the construction count changes them', () => {
    const renamed = { ...RATES, schedule: { ...DEFAULT_SCHEDULE, fixedRows: { ats: { particulars: 'booking' }, saleDeed: { particulars: 'c1' } } } }
    const base = sheet().schedule.map(r => r.key)
    expect(sheet(RATES, 2400).schedule.map(r => r.key)).toEqual(base)
    expect(sheet(renamed as Rates).schedule.map(r => r.key)).toEqual(base)
    const three = { ...RATES, schedule: { ...DEFAULT_SCHEDULE, construction: DEFAULT_SCHEDULE.construction.slice(0, 2).concat({ ...DEFAULT_SCHEDULE.construction[2], percent: 100 - DEFAULT_SCHEDULE.construction[0].percent - DEFAULT_SCHEDULE.construction[1].percent }) } }
    const threeKeys = sheet(three as Rates).schedule.map(r => r.key)
    expect(threeKeys).toEqual(['booking', 'ats', 'saleDeed', 'atb', 'c1', 'c2', 'c3', 'beforePossession'])
  })
  it('payment rows from a cost sheet use the sheet keys, so construction keys line up with the no-sheet plan', () => {
    const link: PaymentLink = { bookingId: 'B-D1', customerId: 'C-D1', entityId: 'e', projectId: 'p', rowTrack: { ats: 'land', c1: 'construction' }, rowNeedsCertification: { c1: true } }
    const payments = planPayments({ id: 'D1', value: 0 }, null, '2026-12-18', sheet().schedule, link)
    const rowKeys = payments.map(p => p.data.rowKey)
    expect(rowKeys).not.toContain('booking')
    expect(rowKeys).not.toContain('atb')
    expect(new Set(rowKeys).size).toBe(rowKeys.length)
    expect(payments.find(p => p.data.rowKey === 'ats')?.data).toMatchObject({ track: 'land', needsCertification: false })
    expect(payments.find(p => p.data.rowKey === 'c1')?.data).toMatchObject({ track: 'construction', needsCertification: true })
  })
})

describe('planPayments without link', () => {
  const dealIn = { id: 'D1', unit: 'V-1', customer: 'Asha', value: 1000001, execEmail: ' E@X.com ' }
  const LINK_FIELDS = ['bookingId', 'customerId', 'entityId', 'projectId', 'rowKey', 'track', 'needsCertification']
  it('is byte-identical to the 4-argument call and has exactly the old fields in the old order', () => {
    const old = planPayments(dealIn, null, '2026-12-18')
    expect(JSON.stringify(planPayments(dealIn, null, '2026-12-18', undefined, undefined))).toBe(JSON.stringify(old))
    expect(JSON.stringify(planPayments(dealIn, null, '2026-12-18', null))).toBe(JSON.stringify(old))
    for (const p of old) expect(Object.keys(p.data)).toEqual(['dealId', 'booking', 'customer', 'milestone', 'due', 'amount', 'paid', 'status', 'mode', 'execEmail'])
  })
  it('with a cost sheet too, and the link only appends fields without changing any figure', () => {
    const rows = priceVilla({ plotArea: 1500, facing: 'East' }, RATES)!.schedule
    const old = planPayments(dealIn, null, '2026-12-18', rows)
    for (const p of old) for (const field of LINK_FIELDS) expect(p.data).not.toHaveProperty(field)
    const link: PaymentLink = { bookingId: 'B', customerId: 'C', entityId: 'E', projectId: 'P', rowTrack: {}, rowNeedsCertification: {} }
    const linked = planPayments(dealIn, null, '2026-12-18', rows, link)
    expect(linked.map(p => { const data = { ...p.data }; for (const f of LINK_FIELDS) delete data[f]; return { id: p.id, data } })).toEqual(old)
    expect(JSON.stringify(linked.map(p => Object.keys(p.data).slice(0, 10)))).toBe(JSON.stringify(old.map(p => Object.keys(p.data))))
  })
})
