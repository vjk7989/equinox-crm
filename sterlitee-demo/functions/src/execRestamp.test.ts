import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './collection.testutil'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./collection.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentUpdated: (_path: string, handler: unknown) => handler, onDocumentWritten: (_path: string, handler: unknown) => handler }))

const { dealExecRestamp, bookingExecRestamp } = await import('./execRestamp')
type Fn = (event: unknown) => Promise<void>
const event = (params: Record<string, string>, before: Record<string, unknown>, after: Record<string, unknown>) => ({ params, data: { before: { data: () => before }, after: { data: () => after } } })
const exec = (path: string) => fake.docs.get(path)?.execEmail
const logs = () => [...fake.docs.keys()].filter(path => path.startsWith('crm_bookings/B-D1/log/'))
const COLLECTIONS = ['crm_receipts', 'crm_demands', 'crm_documents', 'crm_design_changes']

beforeEach(() => {
  fake.reset()
  fake.docs.set('crm_bookings/B-D1', { dealId: 'D1', execEmail: 'old@x.com' })
  fake.docs.set('crm_payments/P1', { dealId: 'D1', bookingId: 'B-D1', execEmail: 'old@x.com' })
  for (const name of COLLECTIONS) fake.docs.set(`${name}/X1`, { bookingId: 'B-D1', execEmail: 'old@x.com' })
  fake.docs.set('crm_payments/OTHER', { dealId: 'D2', bookingId: 'B-D2', execEmail: 'old@x.com' })
})

describe('exec re-stamp', () => {
  it('a deal reassignment re-stamps the booking, payments, receipts, demands, documents and design changes, and logs once', async () => {
    await (dealExecRestamp as unknown as Fn)(event({ dealId: 'D1' }, { execEmail: 'old@x.com' }, { execEmail: ' New@X.com ' }))
    for (const path of ['crm_bookings/B-D1', 'crm_payments/P1', ...COLLECTIONS.map(name => `${name}/X1`)]) expect(exec(path)).toBe('new@x.com')
    expect(exec('crm_payments/OTHER')).toBe('old@x.com')
    expect(logs()).toHaveLength(1)
    expect(fake.docs.get(logs()[0])).toMatchObject({ kind: 'exec-change', from: 'old@x.com', to: 'new@x.com', rows: 6 })
  })
  it('no change writes nothing; a second run after the booking follow-up writes nothing either', async () => {
    await (dealExecRestamp as unknown as Fn)(event({ dealId: 'D1' }, { execEmail: 'Old@x.com' }, { execEmail: 'old@x.com ' }))
    expect(fake.batchSizes).toEqual([])
    expect(logs()).toHaveLength(0)
    await (dealExecRestamp as unknown as Fn)(event({ dealId: 'D1' }, { execEmail: 'old@x.com' }, { execEmail: 'new@x.com' }))
    const written = fake.batchSizes.length
    await (bookingExecRestamp as unknown as Fn)(event({ bookingId: 'B-D1' }, { execEmail: 'old@x.com' }, { execEmail: 'new@x.com' }))
    expect(fake.batchSizes).toHaveLength(written)
    expect(logs()).toHaveLength(1)
  })
  it('more than 400 rows are written in batches of at most 400', async () => {
    for (let index = 0; index < 450; index++) fake.docs.set(`crm_receipts/R${index}`, { bookingId: 'B-D1', execEmail: 'old@x.com' })
    await (dealExecRestamp as unknown as Fn)(event({ dealId: 'D1' }, { execEmail: 'old@x.com' }, { execEmail: 'new@x.com' }))
    expect(fake.batchSizes.every(size => size <= 400)).toBe(true)
    expect(fake.batchSizes.reduce((sum, size) => sum + size, 0)).toBe(456)
    expect(exec('crm_receipts/R449')).toBe('new@x.com')
  })
  it('a booking-only change re-stamps the child rows, not the booking itself', async () => {
    fake.docs.set('crm_bookings/B-D1', { dealId: 'D1', execEmail: 'new@x.com' })
    await (bookingExecRestamp as unknown as Fn)(event({ bookingId: 'B-D1' }, { execEmail: 'old@x.com' }, { execEmail: 'new@x.com' }))
    for (const path of ['crm_payments/P1', ...COLLECTIONS.map(name => `${name}/X1`)]) expect(exec(path)).toBe('new@x.com')
    expect(exec('crm_payments/OTHER')).toBe('old@x.com')
    expect(fake.docs.get(logs()[0])).toMatchObject({ rows: 5 })
  })
})
