import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './collection.testutil'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('./collection.testutil')).storageMock)
vi.mock('./hr/pdf', () => ({ renderLetter: async () => new Uint8Array([1]) }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { recordReceipt, cancelReceipt } = await import('./receipts')
const { applyAdvance } = await import('./charges')
const { crmApprovalDecide } = await import('./crmApprovals')
type Fn = (r: unknown) => Promise<any>
const call = (fn: unknown, data: object, email = 'adm@x.com') => (fn as Fn)({ auth: { token: { email, email_verified: true } }, data })
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const ok = { bookingId: 'B1', amount: '10', mode: 'Cash', receivedOn: '2026-12-19' }
const REFUSAL = 'This booking is cancelled, so no payment can be recorded. Use the refund on the booking file if money is due back.'

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T05:00:00Z'))
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('crm_bookings/B1', { number: 'B-1', customerId: 'C1', status: 'confirmed' })
  fake.docs.set('crm_payments/P1', { bookingId: 'B1', customerId: 'C1', milestone: 'Slab', due: '2026-12-01', amount: 100, paid: 0, status: 'Due' })
})

describe.each([{ status: 'cancelled' }, { archived: true }])('a booking that is %o', state => {
  const lapse = () => fake.docs.set('crm_bookings/B1', { ...row('crm_bookings/B1'), ...state })
  it.each([{}, { opening: true }, { allocations: [{ rowId: 'P1', amount: '10' }] }])('takes no new receipt %o', async extra => {
    lapse()
    await expect(call(recordReceipt, { ...ok, ...extra })).rejects.toThrow(REFUSAL)
    expect(row('crm_payments/P1')).toMatchObject({ paid: 0, status: 'Due' })
  })
  it('takes no held advance, and an earlier receipt can still be cancelled', async () => {
    const { id } = await call(recordReceipt, { ...ok, amount: '500' })
    fake.docs.set('crm_payments/P2', { bookingId: 'B1', customerId: 'C1', milestone: 'Roof', due: '2027-01-01', amount: 100, paid: 0, status: 'Due' })
    lapse()
    await expect(call(applyAdvance, { receiptId: id })).rejects.toThrow(REFUSAL)
    const made = await call(cancelReceipt, { receiptId: id, reason: 'Bounced' }, 'acc@x.com')
    await call(crmApprovalDecide, { id: made.id, decision: 'approve' })
    expect(row(`crm_receipts/${id}`).status).toBe('cancelled')
  })
})
