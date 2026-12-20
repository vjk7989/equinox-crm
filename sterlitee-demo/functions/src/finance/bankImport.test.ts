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

const { bankImport, bankSuggest, bankLineConfirm, bankLineUndo, bankLineIgnore } = await import('./bankImport')
type Fn = (r: unknown) => Promise<any>
const call = (fn: unknown, email: string, data: unknown) => (fn as Fn)({ auth: { token: { email, email_verified: true } }, data })
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const db = fake.db
const FORMAT = { id: 'f1', label: 'HDFC', skipRows: 1, dateCol: 0, dateFormat: 'DD/MM/YYYY', narrationCol: 1, refCol: 2, debitCol: 3, creditCol: 4, balanceCol: null }
const csv = (...lines: string[]) => ['Date,Narration,Ref,Debit,Credit', ...lines].join('\n')

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T05:00:00Z'))
  // the shared in-memory db has no batch.set or getAll
  db.batch = () => {
    const ops: (() => Promise<void>)[] = []
    return {
      update: (r: any, p: any) => void ops.push(() => r.update(p)),
      set: (r: any, d: any) => void ops.push(() => r.set(d)),
      commit: async () => { fake.batchSizes.push(ops.length); for (const op of ops) await op() },
    }
  }
  db.getAll = async (...refs: any[]) => Promise.all(refs.map(r => r.get()))
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('shared_documents/crm_settings', { doc: { finance: { bankAccounts: [{ id: 'A1', label: 'HDFC', entityId: 'E1', last4: '1234', tracks: [] }], bankFormats: [FORMAT] } } })
  fake.docs.set('crm_receipts/R1', { entityId: 'E1', status: 'active', amountPaise: 500000, receivedOn: '2026-12-10', reference: 'UTR12345', mode: 'NEFT' })
  fake.docs.set('crm_receipts/R2', { entityId: 'E2', status: 'active', amountPaise: 500000, receivedOn: '2026-12-10', reference: 'UTR12345', mode: 'NEFT' })
  fake.docs.set('crm_vendor_payments/V1', { entityId: 'E1', status: 'paid', amountPaise: 20000, paidOn: '2026-12-11', reference: 'CHQ9' })
})
const imp = (text: string) => call(bankImport, 'acc@x.com', { accountId: 'A1', formatId: 'f1', csv: text, fileName: 's.csv' })

describe('bankImport', () => {
  it('imports lines, suggests only same-entity active records, skips duplicates on re-import', async () => {
    const text = csv('10/12/2026,NEFT UTR12345 Ravi,UTR12345,,5000.00', '11/12/2026,Vendor,CHQ9,200.00,')
    const first = await imp(text)
    expect(first).toMatchObject({ imported: 2, duplicates: 0, suggested: 2 })
    const lines = [...fake.docs.entries()].filter(([p]) => p.startsWith('crm_bank_lines/'))
    const credit = lines.find(([, l]) => l.direction === 'credit')![1]
    expect(credit.suggestion.candidateId).toBe('crm_receipts/R1')
    const again = await imp(text)
    expect(again).toMatchObject({ imported: 0, duplicates: 2 })
    expect(row(`crm_bank_statements/${again.statementId}`).duplicateCount).toBe(2)
  })
  it('keeps two identical lines in one file apart', async () => {
    const line = '10/12/2026,Cash dep,,,100.00'
    expect(await imp(csv(line, line))).toMatchObject({ imported: 2 })
  })
  it('refuses a row with both debit and credit, wrong role, and too many lines', async () => {
    await expect(imp(csv('10/12/2026,x,,1.00,2.00'))).rejects.toThrow('Fix 1 row')
    await expect(call(bankImport, 'exe@x.com', { accountId: 'A1', formatId: 'f1', csv: csv('10/12/2026,x,,,1.00') })).rejects.toThrow('Not permitted')
    const many = Array.from({ length: 5001 }, (_, i) => `10/12/2026,n${i},,,${i + 1}.00`)
    await expect(imp(csv(...many))).rejects.toThrow('At most 5000')
  })
  it('writes in batches of at most 400', async () => {
    const many = Array.from({ length: 900 }, (_, i) => `10/12/2026,n${i},,,${i + 1}.00`)
    await imp(csv(...many))
    expect(Math.max(...fake.batchSizes)).toBeLessThanOrEqual(400)
  })
  it('confirm stamps both sides; a second line cannot take the same record; undo and ignore are logged', async () => {
    await imp(csv('10/12/2026,UTR12345,UTR12345,,5000.00', '10/12/2026,Other,,,5000.00'))
    const ids = [...fake.docs.keys()].filter(p => p.startsWith('crm_bank_lines/')).map(p => p.split('/')[1])
    await call(bankLineConfirm, 'acc@x.com', { lineId: ids[0], candidateId: 'crm_receipts/R1' })
    expect(row('crm_receipts/R1').reconciled).toBe(true)
    expect(row(`crm_bank_lines/${ids[0]}`).status).toBe('matched')
    await expect(call(bankLineConfirm, 'acc@x.com', { lineId: ids[1], candidateId: 'crm_receipts/R1' })).rejects.toThrow('already reconciled')
    await expect(call(bankLineConfirm, 'acc@x.com', { lineId: ids[1], candidateId: 'crm_receipts/R2' })).rejects.toThrow('another entity')
    await call(bankLineUndo, 'acc@x.com', { lineId: ids[0] })
    expect(row('crm_receipts/R1').reconciled).toBe(false)
    expect(row(`crm_bank_lines/${ids[0]}`).log.map((l: any) => l.action)).toEqual(['imported', 'matched', 'undone'])
    await call(bankLineIgnore, 'acc@x.com', { lineId: ids[1], reason: 'bank fee' })
    expect(row(`crm_bank_lines/${ids[1]}`).status).toBe('ignored')
    await expect(call(bankLineIgnore, 'acc@x.com', { lineId: ids[1] })).rejects.toThrow('unmatched')
    expect(fake.docs.has(`crm_bank_lines/${ids[1]}`)).toBe(true)
  })
  it('refuses a direction or amount mismatch', async () => {
    await imp(csv('10/12/2026,x,,200.00,'))
    const id = [...fake.docs.keys()].find(p => p.startsWith('crm_bank_lines/'))!.split('/')[1]
    await expect(call(bankLineConfirm, 'acc@x.com', { lineId: id, candidateId: 'crm_receipts/R1' })).rejects.toThrow('does not match')
  })
  it('bankSuggest refreshes suggestions for unmatched lines', async () => {
    await imp(csv('10/12/2026,x,,,9999.00'))
    fake.docs.set('crm_receipts/R9', { entityId: 'E1', status: 'active', amountPaise: 999900, receivedOn: '2026-12-10', mode: 'NEFT' })
    expect(await call(bankSuggest, 'acc@x.com', { accountId: 'A1' })).toMatchObject({ lines: 1, suggested: 1 })
  })
})
