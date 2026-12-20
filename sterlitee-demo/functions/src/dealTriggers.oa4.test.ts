import { beforeEach, describe, expect, it, vi } from 'vitest'

// P4-16: a booking-stage move also creates the customer (one per buyer), the provisional booking and linked payment rows.
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const ref = (path: string) => ({
    path, id: path.split('/')[1],
    get: async () => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }),
    create: async (data: Data) => {
      if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
      docs.set(path, structuredClone(data))
    },
    update: async (patch: Data) => {
      const cur = docs.get(path) as Data
      for (const [k, v] of Object.entries(patch)) cur[k] = (v as { union?: unknown[] })?.union ? [...new Set([...(cur[k] as unknown[]), ...(v as { union: unknown[] }).union])] : v
    },
  })
  const collection = (name: string) => ({
    doc: (id: string) => ref(`${name}/${id}`),
    where: (field: string, _op: string, value: string) => ({
      limit: () => ({
        get: async () => ({ docs: [...docs.entries()].filter(([p, d]) => p.startsWith(`${name}/`) && (d[field] as string[] | undefined)?.includes(value)).map(([p]) => { const r = ref(p); return { id: r.id, ref: r } }).slice(0, 1) }),
      }),
    }),
  })
  const tx = {
    get: (r: { get: () => unknown }) => r.get(),
    set: (r: { path: string }, data: Data) => docs.set(r.path, structuredClone(data)),
    create: (r: { path: string }, data: Data) => docs.set(r.path, structuredClone(data)),
  }
  return { docs, db: { doc: ref, collection, runTransaction: async (run: (t: unknown) => Promise<void>) => run(tx) }, handler: null as null | ((event: unknown) => Promise<void>) }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts', arrayUnion: (...union: unknown[]) => ({ union }) } }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_path: string, handler: (event: unknown) => Promise<void>) => { fake.handler = handler; return handler } }))

await import('./dealTriggers')

const fire = (dealId: string, before: unknown, after: unknown) =>
  fake.handler!({ time: '2026-12-18T10:00:00.000Z', params: { dealId }, data: { before: { data: () => before ?? undefined }, after: { data: () => after ?? undefined } } })
const deal = (extra: Record<string, unknown> = {}) => ({ stage: 'Token Paid', unit: 'V-1', customer: 'Asha', phone: '+91 98765 43210', value: 5000000, project: 'Regal Park', execEmail: 'E@x.com', ...extra })
const at = (path: string) => fake.docs.get(path) as Record<string, unknown> | undefined

beforeEach(() => {
  fake.docs.clear()
  fake.docs.set('shared_documents/crm_settings', { doc: {} })
})

describe('P4-16 booking and customer at a booking stage', () => {
  it('creates customer, numbered provisional booking and payments carrying the new fields', async () => {
    await fire('D1', { stage: 'Negotiation' }, deal())
    expect(at('crm_customers/C-D1')).toMatchObject({ phones: ['9876543210'], dealIds: ['D1'], execEmail: 'e@x.com', entityId: 'sterlitee-developers-llp', archived: false })
    expect(at('crm_bookings/B-D1')).toMatchObject({ dealId: 'D1', customerId: 'C-D1', status: 'provisional', agreedValuePaise: 500000000, kycComplete: false, esign: { status: 'not-configured' } })
    expect(typeof at('crm_bookings/B-D1')?.number).toBe('string')
    expect(at('crm_payments/D1-m1')).toMatchObject({ bookingId: 'B-D1', customerId: 'C-D1', entityId: 'sterlitee-developers-llp', projectId: 'Regal Park', rowKey: 'c1', track: '', needsCertification: false })
  })
  it('is idempotent: a second run changes nothing and keeps the number', async () => {
    await fire('D1', { stage: 'Negotiation' }, deal())
    const number = at('crm_bookings/B-D1')?.number
    await fire('D1', { stage: 'Negotiation' }, deal())
    expect(at('crm_bookings/B-D1')?.number).toBe(number)
    expect(at('number_counters/sterlitee-developers-llp_booking_2026-27') ?? [...fake.docs.keys()].some(k => k.startsWith('number_counters/'))).toBeTruthy()
  })
  it('reuses one customer for the same buyer by phone', async () => {
    await fire('D1', { stage: 'Negotiation' }, deal())
    await fire('D2', { stage: 'Negotiation' }, deal({ unit: 'V-2', customer: 'Asha K', phone: '9876543210' }))
    expect(at('crm_customers/C-D2')).toBeUndefined()
    expect(at('crm_bookings/B-D2')?.customerId).toBe('C-D1')
    expect(at('crm_customers/C-D1')?.dealIds).toEqual(['D1', 'D2'])
  })
  it('reuses by PAN when the phone differs', async () => {
    await fire('D1', { stage: 'Negotiation' }, deal({ pan: 'abcde1234f' }))
    await fire('D2', { stage: 'Negotiation' }, deal({ phone: '9000000000', pan: 'ABCDE1234F' }))
    expect(at('crm_bookings/B-D2')?.customerId).toBe('C-D1')
  })
  it('legacy deals and non-booking stages create nothing', async () => {
    await fire('D1', undefined, deal({ legacy: true }))
    await fire('D3', undefined, deal({ stage: 'Enquiry' }))
    expect([...fake.docs.keys()].filter(k => k.startsWith('crm_'))).toEqual([])
  })
  it('maps row keys to track and certification from settings', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { bookings: { rowTrack: { c1: 'construction' }, rowNeedsCertification: { c1: true } } } })
    await fire('D1', { stage: 'Negotiation' }, deal())
    expect(at('crm_payments/D1-m1')).toMatchObject({ track: 'construction', needsCertification: true })
  })
})
