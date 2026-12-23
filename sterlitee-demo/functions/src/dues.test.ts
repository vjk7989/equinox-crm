import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './collection.testutil'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('./collection.testutil')).storageMock)
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({}) }))
vi.mock('./hr/pdf', () => ({ renderLetter: async () => new Uint8Array([1, 2, 3]) }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { runDemandDaily } = await import('./demands')
const { recordReceipt } = await import('./receipts')
const { portalBalances } = await import('./portal')
const { owedPaise } = await import('./crm/taxSnapshot')
const { sanitizeFinance } = await import('./crm/financeSettingsLib')
type Fn = (r: unknown) => Promise<any>
const at = (day: string) => Date.parse(`${day}T05:00:00Z`)
const under = (name: string) => [...fake.docs.entries()].filter(([path]) => path.startsWith(`${name}/`)).map(([, data]) => data as Record<string, any>)
const doc = (path: string) => fake.docs.get(path) as Record<string, any>
const row = { bookingId: 'B1', customerId: 'C1', projectId: 'regal', milestone: 'Slab', amount: 100000.07, paid: 0, status: 'Due', due: '2026-12-25', track: 'atb' }
const owed = (id: string) => owedPaise({ ...doc(`crm_payments/${id}`), id }, sanitizeFinance(undefined), [])
const pay = (paise: number) => (recordReceipt as unknown as Fn)({ auth: { token: { email: 'adm@x.com', email_verified: true } }, data: { bookingId: 'B1', amount: paise / 100, mode: 'Cash', receivedOn: '2026-12-22' } })

beforeEach(() => {
  fake.reset()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('crm_bookings/B1', { execEmail: 'exe@x.com', number: 'B-1', customerId: 'C1', projectId: 'regal', dealId: 'D1', status: 'confirmed' })
  fake.docs.set('crm_customers/C1', { applicants: [{ name: 'Ravi', email: 'r@example.com' }] })
  fake.docs.set('crm_payments/P1', row)
})

describe('paying a whole demand that carries GST', () => {
  it('agrees to the paisa across demand, receipt, GST split, instalment and demand status', async () => {
    await runDemandDaily(fake.db, at('2026-12-20'))
    const [demand] = under('crm_demands')
    expect(demand.amountPaise).toBe(owed('P1'))
    const done = await pay(demand.amountPaise)
    expect(done.advancePaise).toBe(0)
    const [receipt] = under('crm_receipts')
    expect(receipt.amountPaise).toBe(demand.amountPaise)
    expect(receipt.tax.taxable + receipt.tax.cgst + receipt.tax.sgst + receipt.tax.igst).toBe(demand.amountPaise)
    expect([receipt.tax.taxable, receipt.tax.cgst, receipt.tax.sgst]).toEqual([demand.tax.taxable, demand.tax.cgst, demand.tax.sgst])
    expect(doc('crm_payments/P1')).toMatchObject({ status: 'Paid', paidPaise: 10000007 })
    expect(owed('P1')).toBe(0)
    await runDemandDaily(fake.db, at('2026-12-23'))
    expect(under('crm_demands')[0].status).toBe('paid')
  })
  it('after a part payment, the owed figure is accepted as full payment', async () => {
    await runDemandDaily(fake.db, at('2026-12-20'))
    await pay(10007)
    const rest = owed('P1')
    expect((await pay(rest)).advancePaise).toBe(0)
    expect(doc('crm_payments/P1')).toMatchObject({ status: 'Paid', paidPaise: 10000007 })
  })
  it('a closed row takes no money, whatever it says was paid', async () => {
    fake.docs.set('crm_payments/P1', { ...row, status: 'Cancelled' })
    expect((await pay(500)).advancePaise).toBe(500)
  })
})

describe('the buyer portal balance', () => {
  const balances = (claim?: string) => (portalBalances as unknown as Fn)({ auth: { token: claim ? { portalCustomerId: claim } : {} } })
  it('adds every open instalment with GST, future ones included, for the buyer’s own live bookings only', async () => {
    fake.docs.set('crm_payments/P2', { ...row, amount: 1000, track: 'ats', due: '2028-01-01' })
    fake.docs.set('crm_payments/P3', { ...row, amount: 500, track: 'ats', status: 'Paid' })
    const { bookingId: _, ...old } = row
    fake.docs.set('crm_payments/P4', { ...old, dealId: 'D1', amount: 200, track: 'ats' })
    fake.docs.set('crm_bookings/B2', { customerId: 'C1', status: 'cancelled', archived: true })
    fake.docs.set('crm_bookings/B3', { customerId: 'C2', status: 'confirmed' })
    expect(await balances('C1')).toEqual({ balances: { B1: owed('P1') + 100000 + 20000 } })
  })
  it('gives no figure, not nil, for a booking with no instalments', async () => {
    fake.docs.set('crm_bookings/B4', { customerId: 'C1', status: 'confirmed' })
    expect((await balances('C1')).balances).not.toHaveProperty('B4')
  })
  it('refuses anyone who is not a portal buyer', async () => {
    await expect(balances()).rejects.toThrow('Not permitted')
  })
})
