// Edge cases for P4-20a (recordReceipt) and P4-20b (receipt cancellation through approval).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './collection.testutil'

const { renderLetter } = vi.hoisted(() => ({ renderLetter: vi.fn(async (..._args: unknown[]) => new Uint8Array([1, 2, 3])) }))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('./collection.testutil')).storageMock)
vi.mock('./hr/pdf', () => ({ renderLetter }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { recordReceipt, cancelReceipt, parseReceiptInput } = await import('./receipts')
const { crmApprovalDecide, crmApprovalSubmit } = await import('./crmApprovals')
type Fn = (r: unknown) => Promise<any>
type Data = Record<string, any>
const as = (email: string, data: unknown) => ({ auth: { token: { email, email_verified: true } }, data })
const record = (email: string, data: unknown) => (recordReceipt as unknown as Fn)(as(email, data))
const cancel = (email: string, data: unknown) => (cancelReceipt as unknown as Fn)(as(email, data))
const decide = (email: string, data: unknown) => (crmApprovalDecide as unknown as Fn)(as(email, data))
const submit = (email: string, data: unknown) => (crmApprovalSubmit as unknown as Fn)(as(email, data))
const row = (path: string) => fake.docs.get(path) as Data
const under = (prefix: string) => [...fake.docs.entries()].filter(([path]) => path.startsWith(prefix))
const receipts = () => under('crm_receipts/').map(([, data]) => data)
const TODAY = '2026-12-20'
const ok = { bookingId: 'B1', amount: '120000', mode: 'NEFT', reference: 'UTR1', receivedOn: '2026-12-19' }

beforeEach(() => {
  fake.reset()
  renderLetter.mockReset()
  renderLetter.mockImplementation(async () => new Uint8Array([1, 2, 3]))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T05:00:00Z'))
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/acc2@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('allowlist/hr@x.com', { role: 'hr' })
  fake.docs.set('allowlist/mgr@x.com', { role: 'manager' })
  fake.docs.set('crm_bookings/B1', { number: 'B-1', customerId: 'C1', unitId: 'U1', status: 'confirmed', bookedOn: '2026-11-01', agreedValuePaise: 15000000 })
  fake.docs.set('crm_bookings/B2', { number: 'B-2', customerId: 'C2', unitId: 'U2', status: 'confirmed' })
  fake.docs.set('crm_customers/C1', { applicants: [{ name: 'Ravi', email: 'r@x.com' }] })
  fake.docs.set('crm_units/U1', { project: 'Regal Park', unitNo: '12' })
  fake.docs.set('crm_payments/P1', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', milestone: 'Booking', due: '2026-12-01', amount: 100000, paid: 0, status: 'Overdue' })
  fake.docs.set('crm_payments/P2', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', milestone: 'Slab', due: '2027-01-01', amount: 50000, paid: 0, status: 'Due' })
})

describe('roles: recordReceipt and cancelReceipt refuse everyone outside the list', () => {
  const refused: [string, unknown][] = [
    ['executive', as('exe@x.com', ok)],
    ['hr', as('hr@x.com', ok)],
    ['manager', as('mgr@x.com', ok)],
    ['unauthenticated', { data: ok }],
    ['unverified email', { auth: { token: { email: 'acc@x.com', email_verified: false } }, data: ok }],
    // Portal customers get a custom claim and are never on the allowlist (ADR 4).
    ['portal customer', { auth: { token: { email: 'r@x.com', email_verified: true, customer: true, customerId: 'C1' } }, data: ok }],
  ]
  it.each(refused)('recordReceipt refuses %s and writes nothing', async (_label, request) => {
    await expect((recordReceipt as unknown as Fn)(request)).rejects.toThrow()
    expect(receipts()).toHaveLength(0)
    expect(under('number_counters/')).toHaveLength(0)
    expect(row('crm_payments/P1').paidPaise).toBeUndefined()
  })
  it.each(refused)('cancelReceipt refuses %s and opens no approval', async (_label, request) => {
    const { id } = await record('acc@x.com', ok)
    const cancelRequest = { ...(request as Data), data: { receiptId: id, reason: 'x' } }
    await expect((cancelReceipt as unknown as Fn)(cancelRequest)).rejects.toThrow()
    expect(under('approvals/')).toHaveLength(0)
  })
  it('unauthenticated is reported as unauthenticated, not as a missing permission', async () => {
    await expect((recordReceipt as unknown as Fn)({ data: ok })).rejects.toMatchObject({ code: 'unauthenticated' })
  })
})

describe('financial-year numbering (IST, resets 1 April)', () => {
  it('31 March 23:59:59 IST is the old FY; 1 April 00:00 IST starts the new FY at 0001', async () => {
    vi.setSystemTime(new Date('2027-03-31T18:29:59Z'))
    const before = await record('acc@x.com', { ...ok, amount: '10', receivedOn: '2027-03-31' })
    expect(before.number).toMatch(/\/RECEIPT\/2026-27\/0001$/)
    vi.setSystemTime(new Date('2027-03-31T18:30:00Z'))
    const after = await record('acc@x.com', { ...ok, amount: '10', receivedOn: '2027-04-01' })
    expect(after.number).toMatch(/\/RECEIPT\/2027-28\/0001$/)
    const next = await record('acc@x.com', { ...ok, amount: '10', receivedOn: '2027-04-01' })
    expect(next.number).toMatch(/\/RECEIPT\/2027-28\/0002$/)
    expect(under('number_counters/').map(([path]) => path).sort()).toEqual([expect.stringMatching(/_receipt_2026-27$/), expect.stringMatching(/_receipt_2027-28$/)])
  })
  it('uses the IST date, not UTC: 20:00 UTC on 31 March is already the new FY', async () => {
    vi.setSystemTime(new Date('2027-03-31T20:00:00Z'))
    expect((await record('acc@x.com', { ...ok, amount: '10', receivedOn: '2027-04-01' })).number).toMatch(/2027-28\/0001$/)
  })
  it('1 April is a future date one second before IST midnight, and today one second after', async () => {
    vi.setSystemTime(new Date('2027-03-31T18:29:59Z'))
    await expect(record('acc@x.com', { ...ok, receivedOn: '2027-04-01' })).rejects.toThrow('future')
    vi.setSystemTime(new Date('2027-03-31T18:30:01Z'))
    await expect(record('acc@x.com', { ...ok, receivedOn: '2027-04-01' })).resolves.toBeTruthy()
  })
})

describe('concurrent recordReceipt', () => {
  it('parallel calls never reuse a number and never over-allocate a row', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => record('acc@x.com', { ...ok, amount: '40000' })))
    const numbers = results.map(result => result.number)
    expect(new Set(numbers).size).toBe(5)
    expect(numbers.map(number => number.slice(-4)).sort()).toEqual(['0001', '0002', '0003', '0004', '0005'])
    expect(row('crm_payments/P1').paidPaise).toBe(10000000)
    expect(row('crm_payments/P2').paidPaise).toBe(5000000)
    const advance = results.reduce((sum, result) => sum + result.advancePaise, 0)
    expect(advance).toBe(5 * 4000000 - 15000000)
  })
  it('a transaction retried after another receipt committed takes the next number, not the stale one', async () => {
    // The fake serialises transactions; this wrapper plays Firestore's optimistic retry: a first attempt whose writes are
    // dropped, a competing receipt committing in between, then the real attempt.
    const real = fake.db.runTransaction
    let raced = false
    fake.db.runTransaction = async (work: (tx: unknown) => Promise<unknown>) => {
      if (!raced) {
        raced = true
        await work({ get: (target: { get: () => Promise<unknown> }) => target.get(), set: () => undefined, update: () => undefined })
        fake.db.runTransaction = real
        await record('acc2@x.com', { ...ok, amount: '10' })
        return real(work)
      }
      return real(work)
    }
    try {
      const slow = await record('acc@x.com', { ...ok, amount: '20' })
      expect(slow.number).toMatch(/0002$/)
      expect(receipts().map(item => item.number).sort()).toEqual([expect.stringMatching(/0001$/), expect.stringMatching(/0002$/)])
      expect(row('crm_payments/P1').paidPaise).toBe(3000)
    } finally {
      fake.db.runTransaction = real
    }
  })
})

describe('money', () => {
  it.each([
    ['0.005', '2 decimals'],
    [0.005, '2 decimals'],
    ['10.123', '2 decimals'],
    [0.1 + 0.2, '2 decimals'],
    [-5, 'Negative'],
    ['-0.01', 'Negative'],
    [Number.NaN, 'valid amount'],
    [Number.POSITIVE_INFINITY, 'valid amount'],
    ['1e9', 'valid amount'],
    ['abc', 'valid amount'],
    ['', 'valid amount'],
    [null, 'valid amount'],
    [undefined, 'valid amount'],
    [0, 'more than 0'],
    ['0.00', 'more than 0'],
  ])('refuses amount %s', (amount, message) => {
    expect(() => parseReceiptInput({ ...ok, amount }, TODAY)).toThrow(message)
  })
  it('accepts 0.01 as exactly 1 paisa and Indian digit grouping', () => {
    expect(parseReceiptInput({ ...ok, amount: '0.01' }, TODAY).amountPaise).toBe(1)
    expect(parseReceiptInput({ ...ok, amount: '1,00,000.5' }, TODAY).amountPaise).toBe(10000050)
    expect(parseReceiptInput({ ...ok, amount: 1234.56 }, TODAY).amountPaise).toBe(123456)
  })
  it('1e9 rupees is exact in paise: rows filled, the rest is advance, allocations + advance equal the amount', async () => {
    const result = await record('acc@x.com', { ...ok, amount: 1e9 })
    expect(result.allocations).toEqual([{ rowId: 'P1', amountPaise: 10000000 }, { rowId: 'P2', amountPaise: 5000000 }])
    expect(result.advancePaise).toBe(1e11 - 15000000)
    const saved = receipts()[0]
    expect(saved.amountPaise).toBe(1e11)
    expect(saved.allocations.reduce((sum: number, item: Data) => sum + item.amountPaise, 0) + saved.advancePaise).toBe(1e11)
  })
  it('a single paisa goes to the oldest open row and the row stays Overdue', async () => {
    const result = await record('acc@x.com', { ...ok, amount: '0.01' })
    expect(result.allocations).toEqual([{ rowId: 'P1', amountPaise: 1 }])
    expect(row('crm_payments/P1')).toMatchObject({ paidPaise: 1, paid: 0.01, status: 'Overdue' })
  })
  it('skips a row that is already paid', async () => {
    fake.docs.set('crm_payments/P1', { ...row('crm_payments/P1'), paidPaise: 10000000, paid: 100000, status: 'Paid' })
    const result = await record('acc@x.com', { ...ok, amount: '1000' })
    expect(result.allocations).toEqual([{ rowId: 'P2', amountPaise: 100000 }])
    expect(row('crm_payments/P1').paidPaise).toBe(10000000)
  })
  it('never touches a row of another booking, even an older one, nor an archived row', async () => {
    fake.docs.set('crm_payments/P0', { bookingId: 'B2', customerId: 'C2', projectId: 'regal', due: '2026-01-01', amount: 1000, paid: 0, status: 'Overdue' })
    fake.docs.set('crm_payments/PA', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', due: '2026-02-01', amount: 1000, paid: 0, status: 'Overdue', archived: true })
    const result = await record('acc@x.com', ok)
    expect(result.allocations.map((item: Data) => item.rowId)).toEqual(['P1', 'P2'])
    expect(row('crm_payments/P0').paidPaise).toBeUndefined()
    expect(row('crm_payments/PA').paidPaise).toBeUndefined()
  })
  it('an overpayment on a fully paid booking is all advance with no row writes', async () => {
    fake.docs.set('crm_payments/P1', { ...row('crm_payments/P1'), paidPaise: 10000000, status: 'Paid' })
    fake.docs.set('crm_payments/P2', { ...row('crm_payments/P2'), paidPaise: 5000000, status: 'Paid' })
    const result = await record('acc@x.com', { ...ok, amount: '500.25' })
    expect(result).toMatchObject({ allocations: [], advancePaise: 50025 })
    expect(row('crm_payments/P2').lastReceiptNumber).toBeUndefined()
  })
  it('a legacy row with whole-rupee paid and no paidPaise is topped up exactly', async () => {
    fake.docs.set('crm_payments/P1', { ...row('crm_payments/P1'), paid: 99999.99, status: 'Partial' })
    const result = await record('acc@x.com', { ...ok, amount: '0.02' })
    expect(result.allocations).toEqual([{ rowId: 'P1', amountPaise: 1 }, { rowId: 'P2', amountPaise: 1 }])
    expect(row('crm_payments/P1')).toMatchObject({ paidPaise: 10000000, status: 'Paid' })
  })
})

describe('receipt dates', () => {
  it.each([
    ['epoch number', Date.parse('2026-12-19T00:00:00Z')],
    ['Date object', new Date('2026-12-19T00:00:00Z')],
    ['dd/mm/yyyy', '19/12/2026'],
    ['30 February', '2026-02-30'],
    ['29 Feb in a non-leap year', '2025-02-29'],
    ['empty', ''],
    ['missing', undefined],
  ])('refuses %s', (_label, receivedOn) => {
    expect(() => parseReceiptInput({ ...ok, receivedOn }, TODAY)).toThrow('Date')
  })
  // BUG receipts.ts:38 — `validDate` calls `new Date(...).toISOString()` on an impossible date such as month 13 or day 32,
  // which throws a RangeError ('Invalid time value'); the client gets 'internal' instead of 'Date is required'.
  // Fix: `const ms = Date.parse(`${value}T00:00:00Z`); return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value`.
  it.each([['month 13', '2026-13-01'], ['day 32', '2026-12-32'], ['month 00', '2026-00-10']])('refuses %s as an invalid-argument date error', (_label, receivedOn) => {
    expect(() => parseReceiptInput({ ...ok, receivedOn }, TODAY)).toThrow('Date')
  })
  it('accepts 29 Feb in a leap year and today itself', () => {
    expect(parseReceiptInput({ ...ok, receivedOn: '2024-02-29' }, TODAY).receivedOn).toBe('2024-02-29')
    expect(parseReceiptInput({ ...ok, receivedOn: TODAY }, TODAY).receivedOn).toBe(TODAY)
  })
  it('00:30 IST on 21 Dec (still 20 Dec in UTC) accepts 21 Dec; 23:59 IST on 20 Dec refuses it', async () => {
    vi.setSystemTime(new Date('2026-12-20T19:00:00Z'))
    await expect(record('acc@x.com', { ...ok, receivedOn: '2026-12-21' })).resolves.toBeTruthy()
    vi.setSystemTime(new Date('2026-12-20T18:29:00Z'))
    await expect(record('acc@x.com', { ...ok, receivedOn: '2026-12-21' })).rejects.toThrow('future')
  })
  // BUG receipts.ts:50 — `text(data.receivedOn, 10)` truncates before validating, so a date-time (here 14 hours in the future)
  // or a string with trailing junk passes as its first 10 characters. Fix: validate the whole trimmed string,
  // e.g. `const receivedOn = typeof data.receivedOn === 'string' ? data.receivedOn.trim() : ''` and keep `validDate`.
  it('refuses a date-time string or trailing junk instead of truncating it', () => {
    expect(() => parseReceiptInput({ ...ok, receivedOn: '2026-12-20T19:00:00Z' }, TODAY)).toThrow('Date')
    expect(() => parseReceiptInput({ ...ok, receivedOn: '2026-12-19junk' }, TODAY)).toThrow('Date')
  })
})

describe('TDS (26QB) and opening balances', () => {
  it('TDS needs a challan number: blank or spaces are refused, a padded mode still counts as TDS', () => {
    expect(() => parseReceiptInput({ ...ok, mode: 'TDS (26QB)', reference: '   ' }, TODAY)).toThrow('challan')
    expect(() => parseReceiptInput({ ...ok, mode: ' TDS (26QB) ', reference: undefined }, TODAY)).toThrow('challan')
    expect(parseReceiptInput({ ...ok, mode: 'TDS (26QB)', reference: ' CH-9 ' }, TODAY).reference).toBe('CH-9')
  })
  it('other modes may leave the reference blank; a blank mode is refused', () => {
    expect(parseReceiptInput({ ...ok, mode: 'Cash', reference: '' }, TODAY).reference).toBe('')
    expect(() => parseReceiptInput({ ...ok, mode: '  ' }, TODAY)).toThrow('Mode')
  })
  it('opening receipts number in the OPEN series by their own date FY, do not use the receipt counter, and make no PDF', async () => {
    const opening = await record('acc@x.com', { ...ok, opening: true, receivedOn: '2025-06-01', amount: '1000' })
    expect(opening.number).toMatch(/\/OPEN\/2025-26\/0001$/)
    expect(opening.documentId).toBeNull()
    expect(renderLetter).not.toHaveBeenCalled()
    expect(fake.saved).toHaveLength(0)
    expect(under('crm_documents/')).toHaveLength(0)
    const normal = await record('acc@x.com', { ...ok, amount: '1000' })
    expect(normal.number).toMatch(/\/RECEIPT\/2026-27\/0001$/)
  })
  it('only opening === true counts: a truthy string is an ordinary receipt', async () => {
    const result = await record('acc@x.com', { ...ok, opening: 'true' })
    expect(result.number).toMatch(/RECEIPT/)
    expect(receipts()[0].opening).toBeUndefined()
  })
  it('an opening receipt with a future date is still refused', async () => {
    await expect(record('acc@x.com', { ...ok, opening: true, receivedOn: '2026-12-21' })).rejects.toThrow('future')
  })
  it('a failed PDF leaves the committed receipt and rows in place (PDF is after the transaction)', async () => {
    renderLetter.mockRejectedValueOnce(new Error('render down'))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const result = await record('acc@x.com', ok)
    errors.mockRestore()
    expect(result.documentId).toBeNull()
    expect(row(`crm_receipts/${result.id}`)).toMatchObject({ status: 'active', amountPaise: 12000000 })
    expect(row('crm_payments/P1').status).toBe('Paid')
  })
})

describe('cancellation through approval', () => {
  const recordAndAsk = async (data: Data = ok) => {
    const { id } = await record('acc@x.com', data)
    const made = await cancel('acc@x.com', { receiptId: id, reason: 'Cheque bounced' })
    return { id, approvalId: made.id as string }
  }

  it('asking twice while one is pending returns the same request', async () => {
    const { id, approvalId } = await recordAndAsk()
    const again = await cancel('acc2@x.com', { receiptId: id, reason: 'again' })
    expect(again).toEqual({ id: approvalId, status: 'pending' })
    expect(under('approvals/')).toHaveLength(1)
  })
  it('refuses an unknown receipt, a bad id and the reversal itself', async () => {
    await expect(cancel('acc@x.com', { receiptId: 'nope', reason: 'x' })).rejects.toThrow('not found')
    await expect(cancel('acc@x.com', { receiptId: 'a/b', reason: 'x' })).rejects.toThrow('Receipt is required')
    const { id, approvalId } = await recordAndAsk()
    await decide('adm@x.com', { id: approvalId, decision: 'approve' })
    const reversalId = row(`crm_receipts/${id}`).reversalId
    await expect(cancel('acc@x.com', { receiptId: reversalId, reason: 'x' })).rejects.toThrow('already cancelled')
  })
  it('approving a second request for an already cancelled receipt fails and writes no second reversal', async () => {
    const { id, approvalId } = await recordAndAsk()
    const stale = structuredClone(row(`approvals/${approvalId}`))
    await decide('adm@x.com', { id: approvalId, decision: 'approve' })
    const after = new Map([...fake.docs.entries()].map(([path, data]) => [path, structuredClone(data)]))
    fake.docs.set('approvals/stale', stale)
    await expect(decide('adm@x.com', { id: 'stale', decision: 'approve' })).rejects.toThrow('already cancelled')
    expect(receipts()).toHaveLength(2)
    expect(row('approvals/stale').status).toBe('pending')
    for (const [path, data] of after) expect(fake.docs.get(path)).toEqual(data)
    expect(row(`crm_receipts/${id}`).approvalId).toBe(approvalId)
  })
  it('the reversal is numbered <number>-R, unique, and takes no counter number', async () => {
    const first = await record('acc@x.com', { ...ok, amount: '1000' })
    await record('acc@x.com', { ...ok, amount: '1000' })
    const counterBefore = structuredClone(under('number_counters/'))
    const made = await cancel('acc@x.com', { receiptId: first.id, reason: 'x' })
    await decide('adm@x.com', { id: made.id, decision: 'approve' })
    const numbers = receipts().map(item => item.number)
    expect(numbers).toContain(`${first.number}-R`)
    expect(new Set(numbers).size).toBe(numbers.length)
    expect(under('number_counters/')).toEqual(counterBefore)
    const third = await record('acc@x.com', { ...ok, amount: '1000' })
    expect(third.number).toMatch(/0003$/)
  })
  it('cancelling one of two receipts that both paid the same row leaves the other part paid', async () => {
    const a = await record('acc@x.com', { ...ok, amount: '60000' })
    const b = await record('acc@x.com', { ...ok, amount: '60000' })
    expect(b.allocations).toEqual([{ rowId: 'P1', amountPaise: 4000000 }, { rowId: 'P2', amountPaise: 2000000 }])
    const made = await cancel('acc@x.com', { receiptId: a.id, reason: 'bounced' })
    await decide('adm@x.com', { id: made.id, decision: 'approve' })
    expect(row('crm_payments/P1')).toMatchObject({ paidPaise: 4000000, paid: 40000, status: 'Overdue' })
    expect(row('crm_payments/P2')).toMatchObject({ paidPaise: 2000000, status: 'Partial' })
    expect(row(`crm_receipts/${b.id}`).status).toBe('active')
  })
  it('cancelling a receipt with advance reverses the advance too', async () => {
    const { id, approvalId } = await recordAndAsk({ ...ok, amount: '200000' })
    await decide('adm@x.com', { id: approvalId, decision: 'approve' })
    const reversal = row(`crm_receipts/${row(`crm_receipts/${id}`).reversalId}`)
    expect(reversal).toMatchObject({ amountPaise: -20000000, advancePaise: -5000000 })
    expect(reversal.allocations.reduce((sum: number, item: Data) => sum + item.amountPaise, 0) + reversal.advancePaise).toBe(-20000000)
  })
  it('nothing is ever deleted: every document before the approval is still there', async () => {
    const { approvalId } = await recordAndAsk()
    const before = [...fake.docs.keys()]
    await decide('adm@x.com', { id: approvalId, decision: 'approve' })
    for (const path of before) expect(fake.docs.has(path)).toBe(true)
  })
  it('a rejected request changes nothing and a new request can be raised afterwards', async () => {
    const { id, approvalId } = await recordAndAsk()
    const snapshot = structuredClone({ receipt: row(`crm_receipts/${id}`), p1: row('crm_payments/P1'), p2: row('crm_payments/P2') })
    await decide('adm@x.com', { id: approvalId, decision: 'reject' })
    expect({ receipt: row(`crm_receipts/${id}`), p1: row('crm_payments/P1'), p2: row('crm_payments/P2') }).toEqual(snapshot)
    const again = await cancel('acc@x.com', { receiptId: id, reason: 'second try' })
    expect(again.id).not.toBe(approvalId)
    expect(again.status).toBe('pending')
  })
  it('reduce is refused and leaves the request pending', async () => {
    const { id, approvalId } = await recordAndAsk()
    await expect(decide('adm@x.com', { id: approvalId, decision: 'reduce', amount: 1 })).rejects.toThrow('approved or rejected')
    expect(row(`approvals/${approvalId}`).status).toBe('pending')
    expect(row(`crm_receipts/${id}`).status).toBe('active')
  })
  it.each(['acc2@x.com', 'mgr@x.com', 'exe@x.com', 'hr@x.com'])('a non-admin approver (%s) cannot approve', async email => {
    const { id, approvalId } = await recordAndAsk()
    await expect(decide(email, { id: approvalId, decision: 'approve' })).rejects.toThrow()
    expect(row(`crm_receipts/${id}`).status).toBe('active')
    expect(receipts()).toHaveLength(1)
  })
  it('the requester cannot approve their own request', async () => {
    const { approvalId } = await recordAndAsk()
    await expect(decide('acc@x.com', { id: approvalId, decision: 'approve' })).rejects.toThrow()
  })
  it.each(['adm@x.com', 'acc@x.com'])('a client cannot submit a receipt-cancel approval directly (%s)', async email => {
    const { id } = await record('acc@x.com', ok)
    await expect(submit(email, { type: 'receipt-cancel', subjectId: id, amount: 0, note: 'x' })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(under('approvals/')).toHaveLength(0)
  })
})
