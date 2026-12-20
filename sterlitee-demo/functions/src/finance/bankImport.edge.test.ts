import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('../collection.testutil')).storageMock)
vi.mock('../hr/pdf', () => ({ renderLetter: async () => new Uint8Array([1]) }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const bank = await import('./bankImport')
const { bankImport, bankSuggest, bankLineConfirm, bankLineUndo, bankLineIgnore } = bank
type Fn = (r: unknown) => Promise<any>
const call = (fn: unknown, email: string, data: unknown) => (fn as Fn)({ auth: { token: { email, email_verified: true } }, data })
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const db = fake.db
const FORMAT = { id: 'f1', label: 'HDFC', skipRows: 1, dateCol: 0, dateFormat: 'DD/MM/YYYY', narrationCol: 1, refCol: 2, debitCol: 3, creditCol: 4, balanceCol: null }
const csv = (...lines: string[]) => ['Date,Narration,Ref,Debit,Credit', ...lines].join('\n')
const credits = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `10/12/2026,n${from + i},,,${from + i + 1}.00`)
const getAllSizes: number[] = []
let setOps: number[] = []
let deleteSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  fake.reset()
  getAllSizes.length = 0
  setOps = []
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T05:00:00Z'))
  db.batch = () => {
    const ops: (() => Promise<void>)[] = []
    let sets = 0
    return {
      update: (r: any, p: any) => void ops.push(() => r.update(p)),
      set: (r: any, d: any) => { sets++; ops.push(() => r.set(d)) },
      commit: async () => { fake.batchSizes.push(ops.length); if (sets) setOps.push(sets); for (const op of ops) await op() },
    }
  }
  db.getAll = async (...refs: any[]) => { getAllSizes.push(refs.length); return Promise.all(refs.map(r => r.get())) }
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('allowlist/odd@x.com', { role: 'astronaut' })
  fake.docs.set('shared_documents/crm_settings', { doc: { finance: {
    bankAccounts: [
      { id: 'A1', label: 'HDFC', entityId: 'E1', last4: '1234', tracks: [] },
      { id: 'A2', label: 'ICICI', entityId: 'E1', last4: '5678', tracks: [] },
      { id: 'A3', label: 'Old', entityId: 'E1', last4: '0000', tracks: [], archived: true },
    ],
    bankFormats: [FORMAT, { ...FORMAT, id: 'f-old', archived: true }],
  } } })
  fake.docs.set('crm_receipts/R1', { entityId: 'E1', status: 'active', amountPaise: 500000, receivedOn: '2026-12-10', reference: 'UTR12345', mode: 'NEFT' })
  fake.docs.set('crm_receipts/R2', { entityId: 'E2', status: 'active', amountPaise: 500000, receivedOn: '2026-12-10', reference: 'UTR12345', mode: 'NEFT' })
  fake.docs.set('crm_receipts/RX', { entityId: 'E1', status: 'cancelled', amountPaise: 500000, receivedOn: '2026-12-10', mode: 'NEFT' })
  fake.docs.set('crm_receipts/RT', { entityId: 'E1', status: 'active', amountPaise: 500000, receivedOn: '2026-12-10', mode: 'TDS (26QB)' })
  fake.docs.set('crm_vendor_payments/V1', { entityId: 'E1', status: 'paid', amountPaise: 20000, paidOn: '2026-12-11', reference: 'CHQ9' })
  fake.docs.set('crm_commission_payouts/P1', { entityId: 'E1', status: 'paid', grossPaise: 40000, netPaise: 30000, paidOn: '2026-12-11' })
  fake.docs.set('crm_commission_payouts/P2', { entityId: 'E1', status: 'approved', netPaise: 30000, paidOn: '2026-12-11' })
  deleteSpy = vi.spyOn(fake.docs, 'delete')
})
const imp = (text: string, accountId = 'A1', email = 'acc@x.com') => call(bankImport, email, { accountId, formatId: 'f1', csv: text, fileName: 's.csv' })
const lineIds = () => [...fake.docs.keys()].filter(p => p.startsWith('crm_bank_lines/')).map(p => p.split('/')[1])
const one = async (line: string) => { await imp(csv(line)); return lineIds()[0] }
const confirm = (lineId: string, candidateId: string, email = 'acc@x.com') => call(bankLineConfirm, email, { lineId, candidateId })

describe('bank import: roles', () => {
  it('refuses no auth, unknown role and a role without bankImport on every callable; admin always passes', async () => {
    await expect((bankImport as Fn)({ data: {} })).rejects.toThrow('Sign in')
    for (const email of ['exe@x.com', 'odd@x.com']) {
      await expect(imp(csv(...credits(1)), 'A1', email)).rejects.toThrow('Not permitted')
      await expect(call(bankSuggest, email, { accountId: 'A1' })).rejects.toThrow('Not permitted')
      await expect(confirm('x', 'crm_receipts/R1', email)).rejects.toThrow('Not permitted')
      await expect(call(bankLineUndo, email, { lineId: 'x' })).rejects.toThrow('Not permitted')
      await expect(call(bankLineIgnore, email, { lineId: 'x' })).rejects.toThrow('Not permitted')
    }
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: { ...row('shared_documents/crm_settings').doc.finance, roles: { bankImport: [] } } } })
    await expect(imp(csv(...credits(1)), 'A1', 'acc@x.com')).rejects.toThrow('Not permitted')
    await expect(imp(csv(...credits(1)), 'A1', 'adm@x.com')).resolves.toMatchObject({ imported: 1 })
  })
})

describe('bank import: input', () => {
  it('refuses empty input, a header-only file, an unknown or archived account or format', async () => {
    await expect(call(bankImport, 'acc@x.com', null)).rejects.toThrow('bank account')
    await expect(imp('')).rejects.toThrow('empty')
    await expect(imp('   \n ')).rejects.toThrow('empty')
    await expect(imp(csv())).rejects.toThrow('No lines')
    await expect(imp(csv(...credits(1)), 'A9')).rejects.toThrow('bank account')
    await expect(imp(csv(...credits(1)), 'A3')).rejects.toThrow('bank account')
    await expect(call(bankImport, 'acc@x.com', { accountId: 'A1', formatId: 'f-old', csv: csv(...credits(1)) })).rejects.toThrow('statement format')
    await expect(call(bankImport, 'acc@x.com', { accountId: 'A1', formatId: 'f1', csv: 42 })).rejects.toThrow('empty')
  })
  it('refuses a statement larger than 5,000,000 characters', async () => {
    await expect(imp(csv(...credits(1)) + ' '.repeat(5_000_001))).rejects.toThrow('too large')
  })
  it('accepts exactly 5000 lines and refuses 5001', async () => {
    await expect(imp(csv(...credits(5001)))).rejects.toThrow('At most 5000')
    expect(lineIds()).toHaveLength(0)
    expect([...fake.docs.keys()].some(k => k.startsWith('crm_bank_statements/'))).toBe(false)
    const out = await imp(csv(...credits(5000)))
    expect(out).toMatchObject({ imported: 5000, duplicates: 0 })
    expect(lineIds()).toHaveLength(5000)
  }, 60000)
  it('one bad row refuses the whole file and writes nothing', async () => {
    await expect(imp(csv(...credits(3), '99/99/2026,bad,,,1.00'))).rejects.toThrow('Fix 1 row')
    expect(lineIds()).toHaveLength(0)
  })
})

describe('bank import: batching at 400', () => {
  it('400 lines: one write batch of 400, one getAll of 400', async () => {
    await imp(csv(...credits(400)))
    expect(setOps).toEqual([400])
    expect(getAllSizes).toEqual([400])
    expect(Math.max(...fake.batchSizes)).toBe(400)
  })
  it('401 lines: batches of 400 and 1 for reads, writes and suggestions', async () => {
    await imp(csv(...credits(401)))
    expect(setOps).toEqual([400, 1])
    expect(getAllSizes).toEqual([400, 1])
    expect(fake.batchSizes).toEqual([400, 1, 400, 1])
  })
  it('399 lines: a single batch', async () => {
    await imp(csv(...credits(399)))
    expect(setOps).toEqual([399])
    expect(getAllSizes).toEqual([399])
  })
})

describe('bank import: duplicate hashes', () => {
  it('re-importing a file with one more identical line imports only the extra copy', async () => {
    const line = '10/12/2026,Cash dep,,,100.00'
    expect(await imp(csv(line, line))).toMatchObject({ imported: 2, duplicates: 0 })
    expect(await imp(csv(line, line, line))).toMatchObject({ imported: 1, duplicates: 2 })
    expect(lineIds()).toHaveLength(3)
  })
  it('an overlapping statement imports only the new lines and counts the overlap', async () => {
    await imp(csv(...credits(3)))
    const out = await imp(csv(...credits(3, 2)))
    expect(out).toMatchObject({ imported: 2, duplicates: 1 })
    expect(row(`crm_bank_statements/${out.statementId}`)).toMatchObject({ lineCount: 3, importedCount: 2, duplicateCount: 1 })
  })
  it('an all-duplicate re-import does not touch the existing lines', async () => {
    await imp(csv('10/12/2026,UTR12345,UTR12345,,5000.00'))
    const id = lineIds()[0]
    await confirm(id, 'crm_receipts/R1')
    const before = structuredClone(row(`crm_bank_lines/${id}`))
    expect(await imp(csv('10/12/2026,UTR12345,UTR12345,,5000.00'))).toMatchObject({ imported: 0, duplicates: 1 })
    expect(row(`crm_bank_lines/${id}`)).toEqual(before)
  })
  it('the same line on another account of the same entity is not a duplicate', async () => {
    await imp(csv(...credits(1)), 'A1')
    expect(await imp(csv(...credits(1)), 'A2')).toMatchObject({ imported: 1, duplicates: 0 })
    expect(lineIds()).toHaveLength(2)
  })
})

describe('bank import: suggestions', () => {
  it('never suggests a reconciled, cancelled, TDS, other-entity or unpaid record', async () => {
    fake.docs.set('crm_receipts/R1', { ...row('crm_receipts/R1'), reconciled: true })
    await imp(csv('10/12/2026,UTR12345,UTR12345,,5000.00', '11/12/2026,payout,,300.00,'))
    const lines = lineIds().map(id => row(`crm_bank_lines/${id}`))
    expect(lines.find(l => l.direction === 'credit')!.suggestion).toBeNull()
    expect(lines.find(l => l.direction === 'debit')!.suggestion.candidateId).toBe('crm_commission_payouts/P1')
  })
})

describe('bank line confirm', () => {
  it('refuses an already reconciled record and leaves the line unmatched', async () => {
    fake.docs.set('crm_receipts/R1', { ...row('crm_receipts/R1'), reconciled: true, reconciledLineId: 'other' })
    const id = await one('10/12/2026,x,,,5000.00')
    await expect(confirm(id, 'crm_receipts/R1')).rejects.toThrow('already reconciled')
    expect(row(`crm_bank_lines/${id}`).status).toBe('unmatched')
    expect(row('crm_receipts/R1').reconciledLineId).toBe('other')
  })
  it('refuses another entity\'s record', async () => {
    const id = await one('10/12/2026,x,,,5000.00')
    await expect(confirm(id, 'crm_receipts/R2')).rejects.toThrow('another entity')
    expect(row('crm_receipts/R2').reconciled).toBeUndefined()
  })
  it('refuses an amount 1 paisa off either way and a direction mismatch', async () => {
    const lo = await one('10/12/2026,lo,,,4999.99')
    await expect(confirm(lo, 'crm_receipts/R1')).rejects.toThrow('does not match')
    fake.reset()
    fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: { bankAccounts: [{ id: 'A1', label: 'HDFC', entityId: 'E1', last4: '1234', tracks: [] }], bankFormats: [FORMAT] } } })
    fake.docs.set('crm_receipts/R1', { entityId: 'E1', status: 'active', amountPaise: 500000, receivedOn: '2026-12-10', mode: 'NEFT' })
    fake.docs.set('crm_vendor_payments/V1', { entityId: 'E1', status: 'paid', amountPaise: 500000, paidOn: '2026-12-11' })
    const hi = await one('10/12/2026,hi,,,5000.01')
    await expect(confirm(hi, 'crm_receipts/R1')).rejects.toThrow('does not match')
    await expect(confirm(hi, 'crm_vendor_payments/V1')).rejects.toThrow('does not match')
  })
  it('refuses a cancelled receipt, a TDS receipt and an unpaid payout even when amounts match', async () => {
    const credit = await one('10/12/2026,x,,,5000.00')
    await expect(confirm(credit, 'crm_receipts/RX')).rejects.toThrow('not eligible')
    await expect(confirm(credit, 'crm_receipts/RT')).rejects.toThrow('not eligible')
    await imp(csv('11/12/2026,p,,300.00,'))
    const debit = lineIds().find(id => row(`crm_bank_lines/${id}`).direction === 'debit')!
    await expect(confirm(debit, 'crm_commission_payouts/P2')).rejects.toThrow('not eligible')
  })
  it('matches a paid commission payout on its netPaise', async () => {
    const id = await one('11/12/2026,p,,300.00,')
    await confirm(id, 'crm_commission_payouts/P1')
    expect(row('crm_commission_payouts/P1')).toMatchObject({ reconciled: true, reconciledLineId: id })
  })
  it('refuses a bad candidate id, a missing record and a missing line', async () => {
    const id = await one('10/12/2026,x,,,5000.00')
    for (const candidateId of ['', 'crm_bookings/B1', 'crm_receipts', 'crm_receipts/R1/extra', 'crm_receipts/']) await expect(confirm(id, candidateId)).rejects.toThrow('Choose a record')
    await expect(confirm(id, 'crm_receipts/NOPE')).rejects.toThrow('Record not found')
    await expect(confirm('nope', 'crm_receipts/R1')).rejects.toThrow('Line not found')
    await expect(call(bankLineConfirm, 'acc@x.com', { candidateId: 'crm_receipts/R1' })).rejects.toThrow('Line')
  })
  it('undo then confirm again re-stamps the record; the log keeps every step', async () => {
    const id = await one('10/12/2026,x,,,5000.00')
    await confirm(id, 'crm_receipts/R1')
    await call(bankLineUndo, 'acc@x.com', { lineId: id })
    expect(row('crm_receipts/R1')).toMatchObject({ reconciled: false })
    expect(row('crm_receipts/R1').reconciledLineId).toBeUndefined()
    await confirm(id, 'crm_receipts/R1')
    expect(row('crm_receipts/R1')).toMatchObject({ reconciled: true, reconciledLineId: id })
    expect(row(`crm_bank_lines/${id}`).log.map((l: any) => l.action)).toEqual(['imported', 'matched', 'undone', 'matched'])
  })
  it('undo frees the record for a different line', async () => {
    await imp(csv('10/12/2026,a,,,5000.00', '10/12/2026,b,,,5000.00'))
    const [a, b] = lineIds()
    await confirm(a, 'crm_receipts/R1')
    await call(bankLineUndo, 'acc@x.com', { lineId: a })
    await confirm(b, 'crm_receipts/R1')
    expect(row('crm_receipts/R1').reconciledLineId).toBe(b)
  })
  it('an ignored line cannot be confirmed; after undo it can', async () => {
    const id = await one('10/12/2026,x,,,5000.00')
    await call(bankLineIgnore, 'acc@x.com', { lineId: id, reason: 'dup' })
    await expect(confirm(id, 'crm_receipts/R1')).rejects.toThrow('already matched or ignored')
    expect(row('crm_receipts/R1').reconciled).toBeUndefined()
    await call(bankLineUndo, 'acc@x.com', { lineId: id })
    await confirm(id, 'crm_receipts/R1')
    const log = row(`crm_bank_lines/${id}`).log
    expect(log.map((l: any) => l.action)).toEqual(['imported', 'ignored', 'undone', 'matched'])
    expect(log[2].was).toBe('ignored')
  })
  it('a matched line cannot be confirmed to a second record, nor ignored', async () => {
    fake.docs.set('crm_receipts/R3', { entityId: 'E1', status: 'active', amountPaise: 500000, receivedOn: '2026-12-10', mode: 'NEFT' })
    const id = await one('10/12/2026,x,,,5000.00')
    await confirm(id, 'crm_receipts/R1')
    await expect(confirm(id, 'crm_receipts/R3')).rejects.toThrow('already matched')
    await expect(call(bankLineIgnore, 'acc@x.com', { lineId: id })).rejects.toThrow('unmatched')
    expect(row('crm_receipts/R3').reconciled).toBeUndefined()
  })
  it('undo on an unmatched line or a missing line is refused', async () => {
    const id = await one('10/12/2026,x,,,5000.00')
    await expect(call(bankLineUndo, 'acc@x.com', { lineId: id })).rejects.toThrow('Nothing to undo')
    await expect(call(bankLineUndo, 'acc@x.com', { lineId: 'nope' })).rejects.toThrow('not found')
  })
  it('two concurrent confirms of two lines on one record: exactly one wins', async () => {
    await imp(csv('10/12/2026,a,,,5000.00', '10/12/2026,b,,,5000.00'))
    const [a, b] = lineIds()
    const results = await Promise.allSettled([confirm(a, 'crm_receipts/R1'), confirm(b, 'crm_receipts/R1')])
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    const winner = results[0].status === 'fulfilled' ? a : b
    const loser = winner === a ? b : a
    expect(row('crm_receipts/R1').reconciledLineId).toBe(winner)
    expect(row(`crm_bank_lines/${loser}`).status).toBe('unmatched')
  })
  it('the same line confirmed twice at once: one wins, one log entry', async () => {
    const id = await one('10/12/2026,x,,,5000.00')
    const results = await Promise.allSettled([confirm(id, 'crm_receipts/R1'), confirm(id, 'crm_receipts/R1')])
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(row(`crm_bank_lines/${id}`).log.filter((l: any) => l.action === 'matched')).toHaveLength(1)
  })
})

describe('bank lines: append-only log, no deletes', () => {
  it('every step keeps the earlier log entries unchanged', async () => {
    const id = await one('10/12/2026,x,,,5000.00')
    const steps = [
      () => confirm(id, 'crm_receipts/R1'),
      () => call(bankLineUndo, 'acc@x.com', { lineId: id }),
      () => call(bankLineIgnore, 'acc@x.com', { lineId: id, reason: 'fee' }),
      () => call(bankLineUndo, 'acc@x.com', { lineId: id }),
    ]
    for (const step of steps) {
      const before = structuredClone(row(`crm_bank_lines/${id}`).log)
      await step()
      const after = row(`crm_bank_lines/${id}`).log
      expect(after).toHaveLength(before.length + 1)
      expect(after.slice(0, before.length)).toEqual(before)
      expect(after.at(-1).by).toBe('acc@x.com')
    }
  })
  it('a failed step adds nothing to the log', async () => {
    const id = await one('10/12/2026,x,,,5000.00')
    await expect(confirm(id, 'crm_receipts/R2')).rejects.toThrow()
    expect(row(`crm_bank_lines/${id}`).log).toHaveLength(1)
  })
  it('exports no delete callable and never deletes a document', async () => {
    expect(Object.keys(bank).filter(k => /delete|remove|destroy/i.test(k))).toEqual([])
    const id = await one('10/12/2026,x,,,5000.00')
    await confirm(id, 'crm_receipts/R1')
    await call(bankLineUndo, 'acc@x.com', { lineId: id })
    await imp(csv('10/12/2026,x,,,5000.00'))
    expect(deleteSpy).not.toHaveBeenCalled()
  })
})
