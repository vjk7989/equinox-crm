import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const loans = await import('./loans')
const { loanSave, loanEntryAdd, loanArchive, cashItemSave } = loans
type Fn = (r: unknown) => Promise<any>
const call = (fn: unknown, email: string, data: unknown) => (fn as Fn)({ auth: { token: { email, email_verified: true } }, data })
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const base = { entityId: 'E1', lender: 'HDFC', principalPaise: 1200000, annualRateBp: 1200, months: 12, firstDueOn: '2027-01-05' }
const manual = (principalPaise: number, rows: { dueOn: string; principalPaise: number; interestPaise: number }[]) => ({ entityId: 'E1', lender: 'X', principalPaise, schedule: rows })
const two = (a: number, b: number) => [{ dueOn: '2027-01-05', principalPaise: a, interestPaise: 0 }, { dueOn: '2027-02-05', principalPaise: b, interestPaise: 0 }]
const newLoan = async (disbursed = 0) => {
  const { id } = await call(loanSave, 'acc@x.com', base)
  if (disbursed) await call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'disbursement', amountPaise: disbursed, on: '2026-12-01' })
  return id as string
}
let deleteSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T05:00:00Z'))
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('allowlist/odd@x.com', { role: 'astronaut' })
  fake.docs.set('allowlist/none@x.com', {})
  deleteSpy = vi.spyOn(fake.docs, 'delete')
})

describe('loans: roles', () => {
  it('refuses a call with no auth, an unverified email, or an email not on the allowlist', async () => {
    await expect((loanSave as Fn)({ data: base })).rejects.toThrow('Sign in')
    await expect((loanSave as Fn)({ auth: { token: { email: 'acc@x.com', email_verified: false } }, data: base })).rejects.toThrow('Sign in')
    await expect(call(loanSave, 'stranger@x.com', base)).rejects.toThrow('invite list')
  })
  it('refuses a portal buyer token even when the email is on the allowlist', async () => {
    await expect((loanSave as Fn)({ auth: { token: { email: 'acc@x.com', email_verified: true, portalCustomerId: 'C1' } }, data: base })).rejects.toThrow('Staff only')
  })
  it('refuses an unknown role and a row with no role on every loans callable', async () => {
    for (const email of ['odd@x.com', 'none@x.com', 'exe@x.com']) {
      await expect(call(loanSave, email, base)).rejects.toThrow('Not permitted')
      await expect(call(loanEntryAdd, email, { loanId: 'L1', kind: 'disbursement', amountPaise: 1, on: '2026-12-01' })).rejects.toThrow('Not permitted')
      await expect(call(loanArchive, email, { id: 'L1' })).rejects.toThrow('Not permitted')
      await expect(call(cashItemSave, email, { entityId: 'E1', label: 'a', dueOn: '2027-01-01', amountPaise: 1 })).rejects.toThrow('Not permitted')
    }
  })
  it('admin is always allowed, even when the admin removes every role from loans', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: { roles: { loans: [] } } } })
    await expect(call(loanSave, 'adm@x.com', base)).resolves.toHaveProperty('id')
    await expect(call(loanSave, 'acc@x.com', base)).rejects.toThrow('Not permitted')
  })
  it('follows an admin-configured role list for loans', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: { roles: { loans: ['executive'] } } } })
    await expect(call(loanSave, 'exe@x.com', base)).resolves.toHaveProperty('id')
    await expect(call(loanSave, 'acc@x.com', base)).rejects.toThrow('Not permitted')
  })
})

describe('loans: manual schedule boundaries', () => {
  it('refuses a schedule 1 paisa short of the loan amount', async () => {
    await expect(call(loanSave, 'acc@x.com', manual(1200000, two(600000, 599999)))).rejects.toThrow('add up')
  })
  it('refuses a schedule 1 paisa over the loan amount', async () => {
    await expect(call(loanSave, 'acc@x.com', manual(1200000, two(600000, 600001)))).rejects.toThrow('more than the loan')
  })
  it('accepts an exact schedule and zero-principal (interest only) rows', async () => {
    const rows = [{ dueOn: '2027-01-05', principalPaise: 0, interestPaise: 12000 }, ...two(600000, 600000)]
    rows[1].dueOn = '2027-01-05'
    const { id } = await call(loanSave, 'acc@x.com', manual(1200000, rows))
    expect(row(`crm_loans/${id}`).schedule.map((r: any) => r.balancePaise)).toEqual([1200000, 600000, 0])
    expect(row(`crm_loans/${id}`).schedule[0].emiPaise).toBe(12000)
  })
  it('refuses an empty schedule, more than 600 rows, dates out of order, negative or fractional paise', async () => {
    await expect(call(loanSave, 'acc@x.com', manual(100, []))).rejects.toThrow('1 to 600')
    const many = Array.from({ length: 601 }, () => ({ dueOn: '2027-01-05', principalPaise: 0, interestPaise: 0 }))
    await expect(call(loanSave, 'acc@x.com', manual(100, many))).rejects.toThrow('1 to 600')
    await expect(call(loanSave, 'acc@x.com', manual(100, [{ dueOn: '2027-02-05', principalPaise: 50, interestPaise: 0 }, { dueOn: '2027-01-05', principalPaise: 50, interestPaise: 0 }]))).rejects.toThrow('in order')
    await expect(call(loanSave, 'acc@x.com', manual(100, [{ dueOn: '2027-01-05', principalPaise: 100, interestPaise: -1 }]))).rejects.toThrow('whole paise')
    await expect(call(loanSave, 'acc@x.com', manual(100, [{ dueOn: '2027-01-05', principalPaise: 99.5, interestPaise: 0.5 }]))).rejects.toThrow('whole paise')
    await expect(call(loanSave, 'acc@x.com', manual(100, [{ dueOn: '2027-02-30', principalPaise: 100, interestPaise: 0 }]))).rejects.toThrow('valid date')
    await expect(call(loanSave, 'acc@x.com', manual(100, [null as any]))).rejects.toThrow('valid date')
  })
  it('accepts exactly 600 rows', async () => {
    const rows = Array.from({ length: 600 }, (_, i) => ({ dueOn: '2027-01-05', principalPaise: i === 599 ? 100 : 0, interestPaise: 0 }))
    await expect(call(loanSave, 'acc@x.com', manual(100, rows))).resolves.toHaveProperty('id')
  })
  it('EMI path: months 0 and 601 refused, 1 and 600 accepted', async () => {
    await expect(call(loanSave, 'acc@x.com', { ...base, months: 0 })).rejects.toThrow('1 to 600')
    await expect(call(loanSave, 'acc@x.com', { ...base, months: 601 })).rejects.toThrow('1 to 600')
    await expect(call(loanSave, 'acc@x.com', { ...base, months: 1.5 })).rejects.toThrow('1 to 600')
    const one = await call(loanSave, 'acc@x.com', { ...base, months: 1 })
    expect(row(`crm_loans/${one.id}`).schedule).toHaveLength(1)
    const long = await call(loanSave, 'acc@x.com', { ...base, months: 600 })
    expect(row(`crm_loans/${long.id}`).schedule.at(-1).balancePaise).toBe(0)
  })
  it('refuses empty input, missing lender, zero principal and a bad entity id', async () => {
    await expect(call(loanSave, 'acc@x.com', null)).rejects.toThrow('Lender')
    await expect(call(loanSave, 'acc@x.com', { ...base, lender: '   ' })).rejects.toThrow('Lender')
    await expect(call(loanSave, 'acc@x.com', { ...base, principalPaise: 0 })).rejects.toThrow('whole paise')
    await expect(call(loanSave, 'acc@x.com', { ...base, entityId: 'a/b' })).rejects.toThrow('Entity')
    await expect(call(loanSave, 'acc@x.com', { ...base, entityId: '__x__' })).rejects.toThrow('Entity')
  })
  it('editing a loan that does not exist is refused, never created', async () => {
    await expect(call(loanSave, 'acc@x.com', { ...base, id: 'nope' })).rejects.toThrow('not found')
    expect(fake.docs.has('crm_loans/nope')).toBe(false)
  })
  it('editing keeps disbursed, repaid and outstanding', async () => {
    const id = await newLoan(500000)
    await call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'repayment', amountPaise: 100000, on: '2026-12-02' })
    await call(loanSave, 'acc@x.com', { ...base, id, months: 24 })
    expect(row(`crm_loans/${id}`)).toMatchObject({ disbursedPaise: 500000, repaidPaise: 100000, outstandingPaise: 400000 })
    expect(row(`crm_loans/${id}`).entries).toHaveLength(2)
  })
})

describe('loans: entries', () => {
  it('repayment exactly equal to outstanding brings it to 0; 1 paisa over is refused', async () => {
    const id = await newLoan(100000)
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'repayment', amountPaise: 100001, on: '2026-12-02' })).rejects.toThrow('more than')
    const out = await call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'repayment', amountPaise: 100000, on: '2026-12-02' })
    expect(out.outstandingPaise).toBe(0)
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'repayment', amountPaise: 1, on: '2026-12-02' })).rejects.toThrow('more than')
  })
  it('a repayment before any disbursement is refused', async () => {
    const id = await newLoan()
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'repayment', amountPaise: 1, on: '2026-12-02' })).rejects.toThrow('more than')
  })
  it('interest on a repayment does not reduce the outstanding; interest on a disbursement is dropped', async () => {
    const id = await newLoan()
    await call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'disbursement', amountPaise: 1000, interestPaise: 77, on: '2026-12-01' })
    const out = await call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'repayment', amountPaise: 1000, interestPaise: 500, on: '2026-12-02' })
    expect(out.outstandingPaise).toBe(0)
    expect(row(`crm_loans/${id}`).entries.map((e: any) => e.interestPaise)).toEqual([0, 500])
  })
  it('refuses an unknown kind, zero amount, negative interest and a missing loan', async () => {
    const id = await newLoan(1000)
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'writeoff', amountPaise: 1, on: '2026-12-01' })).rejects.toThrow('Kind')
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'repayment', amountPaise: 0, on: '2026-12-01' })).rejects.toThrow('whole paise')
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'repayment', amountPaise: 1, interestPaise: -1, on: '2026-12-01' })).rejects.toThrow('whole paise')
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: 'missing', kind: 'disbursement', amountPaise: 1, on: '2026-12-01' })).rejects.toThrow('not found')
    await expect(call(loanEntryAdd, 'acc@x.com', {})).rejects.toThrow('Kind')
  })
  it('a disbursement dated today (IST) is accepted and tomorrow (IST) refused', async () => {
    const id = await newLoan()
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'disbursement', amountPaise: 1, on: '2026-12-20' })).resolves.toHaveProperty('entryId')
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'disbursement', amountPaise: 1, on: '2026-12-21' })).rejects.toThrow('future')
  })
  it('just after midnight IST (still the previous day in UTC) the IST date counts as today', async () => {
    const id = await newLoan()
    vi.setSystemTime(new Date('2026-12-20T19:00:00Z')) // 21 Dec 00:30 IST
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'disbursement', amountPaise: 1, on: '2026-12-21' })).resolves.toHaveProperty('entryId')
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'disbursement', amountPaise: 1, on: '2026-12-22' })).rejects.toThrow('future')
  })
  it('an archived loan takes no entries of either kind; un-archiving allows them again', async () => {
    const id = await newLoan(1000)
    await call(loanArchive, 'acc@x.com', { id })
    expect(row(`crm_loans/${id}`)).toMatchObject({ archived: true, archivedBy: 'acc@x.com' })
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'disbursement', amountPaise: 1, on: '2026-12-02' })).rejects.toThrow('archived')
    await call(loanArchive, 'acc@x.com', { id, archived: false })
    expect(row(`crm_loans/${id}`)).toMatchObject({ archived: false, archivedBy: null })
    await expect(call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'repayment', amountPaise: 1000, on: '2026-12-02' })).resolves.toMatchObject({ outstandingPaise: 0 })
  })
  it('archiving a loan that does not exist is refused', async () => {
    await expect(call(loanArchive, 'acc@x.com', { id: 'ghost' })).rejects.toThrow('not found')
    await expect(call(loanArchive, 'acc@x.com', {})).rejects.toThrow('Loan')
  })
  it('two concurrent repayments of the full outstanding: only one lands', async () => {
    const id = await newLoan(1000)
    const pay = () => call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'repayment', amountPaise: 1000, on: '2026-12-02' })
    const results = await Promise.allSettled([pay(), pay()])
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(row(`crm_loans/${id}`)).toMatchObject({ repaidPaise: 1000, outstandingPaise: 0 })
    expect(row(`crm_loans/${id}`).entries).toHaveLength(2)
  })
  it('entries are only appended: earlier entries stay byte-identical', async () => {
    const id = await newLoan(1000)
    const first = structuredClone(row(`crm_loans/${id}`).entries)
    await call(loanEntryAdd, 'acc@x.com', { loanId: id, kind: 'repayment', amountPaise: 10, on: '2026-12-02' })
    expect(row(`crm_loans/${id}`).entries.slice(0, 1)).toEqual(first)
    expect(row(`crm_loans/${id}`).entries[1].id).toBe('E2')
  })
})

describe('loans: no delete paths', () => {
  it('exports no delete callable', () => {
    expect(Object.keys(loans).filter(k => /delete|remove|destroy/i.test(k))).toEqual([])
  })
  it('archiving a loan or cash item never deletes a document', async () => {
    const id = await newLoan(1000)
    await call(loanArchive, 'acc@x.com', { id })
    const item = await call(cashItemSave, 'acc@x.com', { entityId: 'E1', label: 'Land', dueOn: '2027-03-01', amountPaise: 1 })
    await call(cashItemSave, 'acc@x.com', { id: item.id, archived: true })
    await call(cashItemSave, 'acc@x.com', { id: item.id, archived: false })
    expect(row(`crm_cash_items/${item.id}`).archived).toBe(false)
    expect(deleteSpy).not.toHaveBeenCalled()
  })
  it('archiving a missing cash item is refused, not created', async () => {
    await expect(call(cashItemSave, 'acc@x.com', { id: 'ghost', archived: true })).rejects.toThrow('not found')
    expect(fake.docs.has('crm_cash_items/ghost')).toBe(false)
  })
})
