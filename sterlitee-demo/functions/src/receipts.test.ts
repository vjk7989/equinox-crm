import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './collection.testutil'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('./collection.testutil')).storageMock)
vi.mock('./hr/pdf', () => ({ renderLetter: async () => new Uint8Array([1, 2, 3]) }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { recordReceipt, cancelReceipt, parseReceiptInput } = await import('./receipts')
const { crmApprovalDecide } = await import('./crmApprovals')
type Fn = (r: unknown) => Promise<any>
const as = (email: string, data: unknown) => ({ auth: { token: { email, email_verified: true } }, data })
const record = (email: string, data: unknown) => (recordReceipt as unknown as Fn)(as(email, data))
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const TODAY = '2026-12-20'
const ok = { bookingId: 'B1', amount: '120000', mode: 'NEFT', reference: 'UTR1', receivedOn: '2026-12-19' }

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T05:00:00Z'))
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('crm_bookings/B1', { execEmail: 'exe@x.com', number: 'B-1', customerId: 'C1', unitId: 'U1', status: 'confirmed', bookedOn: '2026-11-01', agreedValuePaise: 15000000 })
  fake.docs.set('crm_customers/C1', { applicants: [{ name: 'Ravi', email: 'r@x.com' }] })
  fake.docs.set('crm_units/U1', { project: 'Regal Park', unitNo: '12' })
  fake.docs.set('crm_payments/P1', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', milestone: 'Booking', due: '2026-12-01', amount: 100000, paid: 0, status: 'Overdue' })
  fake.docs.set('crm_payments/P2', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', milestone: 'Slab', due: '2027-01-01', amount: 50000, paid: 0, status: 'Due' })
})

describe('parseReceiptInput', () => {
  it('refuses a future date, zero, and more than 2 decimals', () => {
    expect(() => parseReceiptInput({ ...ok, receivedOn: '2026-12-21' }, TODAY)).toThrow('future')
    expect(() => parseReceiptInput({ ...ok, amount: 0 }, TODAY)).toThrow('more than 0')
    expect(() => parseReceiptInput({ ...ok, amount: '10.005' }, TODAY)).toThrow('2 decimals')
    expect(() => parseReceiptInput({ ...ok, receivedOn: '2026-02-30' }, TODAY)).toThrow('Date')
  })
  it('refuses a mode that is not on the admin list', () => {
    expect(() => parseReceiptInput({ ...ok, mode: 'Barter' }, TODAY, ['NEFT'])).toThrow('Choose a payment mode from the list')
    expect(parseReceiptInput(ok, TODAY, ['NEFT']).mode).toBe('NEFT')
  })
  it('needs a challan number for TDS (26QB)', () => {
    expect(() => parseReceiptInput({ ...ok, mode: 'TDS (26QB)', reference: '' }, TODAY)).toThrow('challan')
    expect(parseReceiptInput({ ...ok, mode: 'TDS (26QB)', reference: 'CH123' }, TODAY).amountPaise).toBe(12000000)
  })
})

describe('recordReceipt', () => {
  it('numbers gap-free, allocates oldest due first, updates rows, writes the PDF', async () => {
    const first = await record('acc@x.com', ok)
    const second = await record('acc@x.com', { ...ok, amount: '1000.50' })
    expect(first.number).toMatch(/0001$/)
    expect(second.number).toMatch(/0002$/)
    expect(first.allocations).toEqual([{ rowId: 'P1', amountPaise: 10000000 }, { rowId: 'P2', amountPaise: 2000000 }])
    expect(row('crm_payments/P1')).toMatchObject({ paidPaise: 10000000, paid: 100000, status: 'Paid' })
    expect(row('crm_payments/P2')).toMatchObject({ paidPaise: 2100050, paid: 21000.5, status: 'Partial' })
    const receipt = row(`crm_receipts/${first.id}`)
    expect(receipt).toMatchObject({ status: 'active', amountPaise: 12000000, advancePaise: 0, series: 'receipt', bookingId: 'B1' })
    expect(receipt.allocations.reduce((sum: number, item: { amountPaise: number }) => sum + item.amountPaise, 0) + receipt.advancePaise).toBe(12000000)
    expect(fake.saved).toHaveLength(2)
    expect(row(`crm_documents/${first.documentId}`)).toMatchObject({ kind: 'receipt', bookingId: 'B1', version: 1 })
  })
  it('stamps the booking executive on receipts, opening receipts and reversals', async () => {
    const normal = await record('acc@x.com', ok)
    const opening = await record('acc@x.com', { ...ok, amount: '1', opening: true })
    expect([normal.id, opening.id].map(id => row(`crm_receipts/${id}`).execEmail)).toEqual(['exe@x.com', 'exe@x.com'])
    const made = await (cancelReceipt as unknown as Fn)(as('acc@x.com', { receiptId: normal.id, reason: 'x' }))
    await (crmApprovalDecide as unknown as Fn)(as('adm@x.com', { id: made.id, decision: 'approve' }))
    expect(row(`crm_receipts/${row(`crm_receipts/${normal.id}`).reversalId}`).execEmail).toBe('exe@x.com')
  })
  it('keeps an overpayment as advance', async () => {
    const result = await record('acc@x.com', { ...ok, amount: '200000' })
    expect(result.advancePaise).toBe(5000000)
  })
  it('is role-checked, admin always allowed, lists are editable', async () => {
    await expect(record('exe@x.com', ok)).rejects.toThrow('Not permitted')
    await expect(record('adm@x.com', ok)).resolves.toBeTruthy()
    fake.docs.set('shared_documents/crm_settings', { doc: { bookings: { roles: { recordReceipt: ['executive'] } } } })
    await expect(record('exe@x.com', ok)).resolves.toBeTruthy()
  })
  it('the callable checks the mode against the admin list, active ids only', async () => {
    await expect(record('acc@x.com', { ...ok, mode: 'Barter' })).rejects.toThrow('Choose a payment mode')
    await expect(record('acc@x.com', { ...ok, mode: 'TDS (26QB)', reference: '' })).rejects.toThrow('challan')
    fake.docs.set('shared_documents/crm_settings', { doc: { lists: { paymentModes: [{ id: 'NEFT', label: 'NEFT', active: false }, { id: 'RTGS', label: 'RTGS', active: true }] } } })
    await expect(record('acc@x.com', ok)).rejects.toThrow('Choose a payment mode')
    await expect(record('acc@x.com', { ...ok, mode: 'RTGS', opening: true })).resolves.toBeTruthy()
  })
  it('opening-balance receipts use the OPEN series and get no PDF', async () => {
    const result = await record('acc@x.com', { ...ok, opening: true })
    expect(result.number).toMatch(/OPEN/)
    expect(result.documentId).toBeNull()
    expect(fake.saved).toHaveLength(0)
    expect(row(`crm_receipts/${result.id}`).opening).toBe(true)
  })
  it('numbers an ordinary receipt in the financial year of the date received', async () => {
    const old = await record('acc@x.com', { ...ok, amount: '1', receivedOn: '2026-03-30' })
    const next = await record('acc@x.com', { ...ok, amount: '1', receivedOn: '2026-04-02' })
    expect([old.number, next.number].map(value => value.endsWith('0001'))).toEqual([true, true])
    expect(old.number).not.toBe(next.number)
  })
  it('skips a row that belongs to another customer', async () => {
    fake.docs.set('crm_payments/P2', { ...row('crm_payments/P2'), customerId: 'OTHER' })
    const result = await record('acc@x.com', { ...ok, amount: '120000' })
    expect(result.allocations).toEqual([{ rowId: 'P1', amountPaise: 10000000 }])
    expect(result.advancePaise).toBe(2000000)
    expect(row('crm_payments/P2').paidPaise).toBeUndefined()
  })
  it('refuses a missing or cancelled booking', async () => {
    await expect(record('acc@x.com', { ...ok, bookingId: 'nope' })).rejects.toThrow('not found')
    fake.docs.set('crm_bookings/B1', { status: 'cancelled' })
    await expect(record('acc@x.com', ok)).rejects.toThrow('cancelled')
  })
})

describe('receipt cancellation', () => {
  const cancel = (email: string, data: unknown) => (cancelReceipt as unknown as Fn)(as(email, data))
  const decide = (email: string, data: unknown) => (crmApprovalDecide as unknown as Fn)(as(email, data))
  it('asks for approval first and changes nothing', async () => {
    const { id } = await record('acc@x.com', ok)
    await expect(cancel('acc@x.com', { receiptId: id })).rejects.toThrow('reason')
    const made = await cancel('acc@x.com', { receiptId: id, reason: 'Cheque bounced' })
    expect(made.status).toBe('pending')
    expect(row(`approvals/${made.id}`)).toMatchObject({ type: 'receipt-cancel', subjectId: id, amount: 12000000 })
    expect(row(`crm_receipts/${id}`).status).toBe('active')
    expect(row('crm_payments/P1').status).toBe('Paid')
  })
  it('on approval writes a reversal, marks the receipt cancelled, recomputes rows, deletes nothing', async () => {
    const { id } = await record('acc@x.com', ok)
    const made = await cancel('acc@x.com', { receiptId: id, reason: 'Cheque bounced' })
    expect((await decide('adm@x.com', { id: made.id, decision: 'approve' })).status).toBe('approved')
    const receipt = row(`crm_receipts/${id}`)
    expect(receipt).toMatchObject({ status: 'cancelled', cancelledBy: 'adm@x.com' })
    const reversal = row(`crm_receipts/${receipt.reversalId}`)
    expect(reversal).toMatchObject({ reversalOf: id, amountPaise: -12000000, status: 'cancelled' })
    expect(reversal.allocations).toEqual([{ rowId: 'P1', amountPaise: -10000000 }, { rowId: 'P2', amountPaise: -2000000 }])
    expect(row('crm_payments/P1')).toMatchObject({ paidPaise: 0, paid: 0, status: 'Overdue' })
    expect(row('crm_payments/P2')).toMatchObject({ paidPaise: 0, status: 'Due' })
    await expect(cancel('acc@x.com', { receiptId: id, reason: 'again' })).rejects.toThrow('already cancelled')
  })
  it('reopens the same demand when the receipt that closed it is cancelled', async () => {
    fake.docs.set('crm_demands/D1', { number: 'D-1', bookingId: 'B1', paymentIds: ['P1'], status: 'paid', paidAt: 1, reminders: [] })
    const { id } = await record('acc@x.com', ok)
    const made = await cancel('acc@x.com', { receiptId: id, reason: 'Bounced' })
    await decide('adm@x.com', { id: made.id, decision: 'approve' })
    expect(row('crm_demands/D1')).toMatchObject({ status: 'open', number: 'D-1' })
    expect(row('crm_demands/D1').paidAt).toBeUndefined()
    expect([...fake.docs.keys()].filter(path => path.startsWith('crm_demands/'))).toHaveLength(1)
  })
  it('a rejection changes nothing', async () => {
    const { id } = await record('acc@x.com', ok)
    const made = await cancel('acc@x.com', { receiptId: id, reason: 'Oops' })
    expect((await decide('adm@x.com', { id: made.id, decision: 'reject' })).status).toBe('rejected')
    expect(row(`crm_receipts/${id}`).status).toBe('active')
    expect(row('crm_payments/P1').status).toBe('Paid')
    expect([...fake.docs.keys()].filter(path => path.startsWith('crm_receipts/'))).toHaveLength(1)
  })
  it('cannot be reduced', async () => {
    const { id } = await record('acc@x.com', ok)
    const made = await cancel('acc@x.com', { receiptId: id, reason: 'x' })
    await expect(decide('adm@x.com', { id: made.id, decision: 'reduce', amount: 5 })).rejects.toThrow('approved or rejected')
  })
})
