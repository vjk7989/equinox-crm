import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { loanSave, loanEntryAdd, loanArchive, cashItemSave } = await import('./loans')
type Fn = (r: unknown) => Promise<any>
const call = (fn: unknown, email: string, data: unknown) => (fn as Fn)({ auth: { token: { email, email_verified: true } }, data })
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const base = { entityId: 'E1', lender: 'HDFC', principalPaise: 1200000, annualRateBp: 1200, months: 12, firstDueOn: '2027-01-05' }

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T05:00:00Z'))
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
})

describe('loans', () => {
  it('saves a loan with an EMI schedule ending at zero', async () => {
    const { id } = await call(loanSave, 'acc@x.com', base)
    const loan = row(`crm_loans/${id}`)
    expect(loan.schedule).toHaveLength(12)
    expect(loan.schedule[11].balancePaise).toBe(0)
    expect(loan.outstandingPaise).toBe(0)
  })
  it('refuses a role without loans', async () => {
    await expect(call(loanSave, 'exe@x.com', base)).rejects.toThrow('Not permitted')
  })
  it('accepts a manual schedule that adds up, refuses one that does not', async () => {
    const rows = [{ dueOn: '2027-01-05', principalPaise: 600000, interestPaise: 10000 }, { dueOn: '2027-02-05', principalPaise: 600000, interestPaise: 5000 }]
    const { id } = await call(loanSave, 'acc@x.com', { entityId: 'E1', lender: 'X', principalPaise: 1200000, schedule: rows })
    expect(row(`crm_loans/${id}`).schedule[1].balancePaise).toBe(0)
    await expect(call(loanSave, 'acc@x.com', { entityId: 'E1', lender: 'X', principalPaise: 1300000, schedule: rows })).rejects.toThrow('add up')
  })
  it('edit keeps entries', async () => {
    const { id } = await call(loanSave, 'acc@x.com', base)
    await call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'disbursement', amountPaise: 500000, on: '2026-12-01' })
    await call(loanSave, 'acc@x.com', { ...base, id, lender: 'ICICI' })
    expect(row(`crm_loans/${id}`).entries).toHaveLength(1)
    expect(row(`crm_loans/${id}`).lender).toBe('ICICI')
  })
  it('appends disbursements and repayments and updates outstanding', async () => {
    const { id } = await call(loanSave, 'acc@x.com', base)
    await call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'disbursement', amountPaise: 500000, on: '2026-12-01' })
    const out = await call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'repayment', amountPaise: 100000, interestPaise: 5000, on: '2026-12-10' })
    expect(out.outstandingPaise).toBe(400000)
    expect(row(`crm_loans/${id}`).entries.map((e: any) => e.id)).toEqual(['E1', 'E2'])
  })
  it('refuses over-repayment, future dates and archived loans', async () => {
    const { id } = await call(loanSave, 'acc@x.com', base)
    await call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'disbursement', amountPaise: 100, on: '2026-12-01' })
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'repayment', amountPaise: 101, on: '2026-12-02' })).rejects.toThrow('more than')
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'repayment', amountPaise: 1, on: '2026-12-25' })).rejects.toThrow('future')
    await call(loanArchive, 'acc@x.com', { id })
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'repayment', amountPaise: 1, on: '2026-12-02' })).rejects.toThrow('archived')
    expect(fake.docs.has(`crm_loans/${id}`)).toBe(true)
  })
  it('cash items are created, edited and archived, never deleted', async () => {
    const { id } = await call(cashItemSave, 'acc@x.com', { entityId: 'E1', label: 'Land installment', dueOn: '2027-03-01', amountPaise: 5000000 })
    await call(cashItemSave, 'acc@x.com', { id, entityId: 'E1', label: 'Land', dueOn: '2027-03-02', amountPaise: 6000000 })
    expect(row(`crm_cash_items/${id}`).amountPaise).toBe(6000000)
    await call(cashItemSave, 'acc@x.com', { id, archived: true })
    expect(row(`crm_cash_items/${id}`).archived).toBe(true)
    await expect(call(cashItemSave, 'exe@x.com', { entityId: 'E1', label: 'a', dueOn: '2027-03-01', amountPaise: 1 })).rejects.toThrow('Not permitted')
    await expect(call(cashItemSave, 'acc@x.com', { entityId: 'E1', label: 'a', dueOn: '2027-03-01', amountPaise: 1.5 })).rejects.toThrow('whole paise')
  })
})
