// One instalment followed from its demand to nil, at every GST rule and with odd paisa; then money on closed rows, the
// buyer's own balance, old rows, and the last check before a reminder goes out.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './collection.testutil'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('./collection.testutil')).storageMock)
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({}) }))
vi.mock('./hr/pdf', () => ({ renderLetter: async () => new Uint8Array([1, 2, 3]) }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentUpdated: (_: unknown, handler: unknown) => handler, onDocumentWritten: (_: unknown, handler: unknown) => handler, onDocumentCreated: (_: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})
vi.mock('./marketing/store', () => ({ assertMarketing: () => ({}), loadReportInput: async () => ({}) }))
vi.mock('./marketing/mktLib', async importOriginal => ({ ...await importOriginal<object>(), buildReport: () => ({ totals: { leads: 0 }, months: [] }) }))

const { runDemandDaily } = await import('./demands')
const { recordReceipt, cancelReceipt } = await import('./receipts')
const { applyAdvance } = await import('./charges')
const { crmApprovalDecide } = await import('./crmApprovals')
const { portalBalances } = await import('./portal')
const { buildSummary } = await import('./command/summary')
const { nothingDue } = await import('./lapsed')
const { processMail } = await import('./mailSend')
const { processOutbox } = await import('./waSend')
const { createGraphFake } = await import('./graphFake')
const { DEFAULT_WHATSAPP } = await import('./waSettings')
const { owedPaise } = await import('./crm/taxSnapshot')
const { sanitizeFinance } = await import('./crm/financeSettingsLib')

type Row = Record<string, any>
type Fn = (r: unknown) => Promise<any>
const NOW = Date.now()
const day = (offset: number) => new Date(NOW + offset * 86_400_000 + 19_800_000).toISOString().slice(0, 10)
const doc = (path: string) => fake.docs.get(path) as Row
const set = (path: string, data: Row) => void fake.docs.set(path, data)
const patch = (path: string, data: Row) => set(path, { ...doc(path), ...data })
const under = (name: string) => [...fake.docs.entries()].filter(([path]) => path.startsWith(`${name}/`) && path.split('/').length === 2).map(([path, data]) => ({ ...data, id: path.split('/')[1] }) as Row)
const staff = (data: Row) => ({ auth: { token: { email: 'adm@x.com', email_verified: true } }, data })
const call = (fn: unknown, data: Row) => (fn as Fn)(staff(data))
const pay = (paise: number, over: Row = {}) => call(recordReceipt, { bookingId: 'B1', amount: String(paise / 100), mode: 'Cash', receivedOn: day(0), ...over })
const asBuyer = (claim: unknown) => (portalBalances as unknown as Fn)({ auth: { token: { email: 'r@example.com', email_verified: true, portalCustomerId: claim } }, data: {} })
const RULES: [string, Row][] = [
  ['1%', { mode: 'exclusive', rateBp: 100 }], ['5%', { mode: 'exclusive', rateBp: 500 }], ['18%', { mode: 'exclusive', rateBp: 1800 }],
  ['exempt', { mode: 'exempt', rateBp: 0 }], ['5% inclusive', { mode: 'inclusive', rateBp: 500 }], ['18% inclusive', { mode: 'inclusive', rateBp: 1800 }],
]
let rowTax: Row = {}
const finance = () => sanitizeFinance({ tax: { rowTax } })
const owed = (id = 'P1') => owedPaise({ ...doc(`crm_payments/${id}`), id }, finance(), [])
const settings = (more: Row = {}) => set('shared_documents/crm_settings', { doc: { finance: { tax: { rowTax } }, ...more } })
const row = { bookingId: 'B1', dealId: 'D1', customerId: 'C1', projectId: 'regal', milestone: 'Slab', rowKey: 'slab', amount: 100000, paid: 0, status: 'Due', due: day(2), track: 'atb', execEmail: 'exe@x.com' }

const query = (name: string, filters: [string, string, any][] = []): any => ({
  where: (field: string, op: string, value: unknown) => query(name, [...filters, [field, op, value]]), limit: () => query(name, filters),
  get: async () => ({ docs: under(name).filter(item => filters.every(([field, op, value]) => op === '>=' ? item[field] >= value : op === 'in' ? value.includes(item[field]) : op === 'not-in' ? !value.includes(item[field]) : item[field] === value)).map(({ id, ...data }) => ({ id, data: () => data })) }),
})
const summary = async () => (await buildSummary({ collection: (name: string) => query(name), doc: (path: string) => ({ get: async () => ({ exists: fake.docs.has(path), data: () => fake.docs.get(path) }), set: async () => undefined }) } as never, { role: 'accounts', email: 'acc@x.com', isAdmin: false, isHr: false } as never, new Date(NOW)) as Row).collections

beforeEach(() => {
  fake.reset()
  rowTax = {}
  settings()
  set('allowlist/adm@x.com', { role: 'admin' })
  set('crm_bookings/B1', { execEmail: 'exe@x.com', number: 'B-1', customerId: 'C1', projectId: 'regal', dealId: 'D1', status: 'confirmed' })
  set('crm_customers/C1', { applicants: [{ name: 'Asha', email: 'r@example.com' }] })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

describe.each(RULES)('one instalment to the end, %s', (_name, rule) => {
  const amounts = [100000.07, 33333.33, 0.03, 1, 99999.99, 1234567.89]
  it.each(amounts)('of %s rupees: demand, two part payments, then the owed figure', async amount => {
    rowTax = { slab: rule }
    settings()
    set('crm_payments/P1', { ...row, amount })
    const full = owed()
    await runDemandDaily(fake.db, NOW)
    const [demand] = under('crm_demands')
    expect(demand.amountPaise).toBe(full)
    let cash = 0
    const agree = async () => {
      const left = owed()
      expect(Math.abs(left - (full - cash))).toBeLessThanOrEqual(1)
      expect((await asBuyer('C1')).balances).toEqual({ B1: left })
      const seen = await summary()
      expect(seen.windows.slice(-1)[0].duePaise).toBe(left)
      expect(doc('crm_payments/P1').status === 'Paid').toBe(left === 0)
    }
    await agree()
    for (const part of [Math.floor(full / 3), Math.floor(full / 4)]) {
      if (part < 1) continue
      expect((await pay(part)).advancePaise).toBe(0)
      cash += part
      await agree()
    }
    const rest = owed()
    if (rest > 0) { expect((await pay(rest)).advancePaise).toBe(0); cash += rest }
    await agree()
    expect(owed()).toBe(0)
    expect(doc('crm_payments/P1').paidPaise).toBe(Math.round(amount * 100))
    const receipts = under('crm_receipts')
    for (const receipt of receipts) expect(receipt.tax.taxable + receipt.tax.cgst + receipt.tax.sgst + receipt.tax.igst + (receipt.tax.exempt ?? 0)).toBe(receipt.amountPaise)
    expect(receipts.reduce((sum, receipt) => sum + receipt.amountPaise, 0)).toBe(cash)
    await runDemandDaily(fake.db, NOW + 86_400_000)
    expect(under('crm_demands')).toHaveLength(1)
    expect(under('crm_demands')[0].status).toBe('paid')
  })
})

describe('many small part payments', () => {
  it('the cash taken in all stays within a rupee of the demand, and ends at nil', async () => {
    set('crm_payments/P1', { ...row, amount: 5000.07 })
    const full = owed()
    let cash = 0
    for (let count = 0; count < 60 && owed() > 0; count++) {
      const part = Math.min(owed(), 9_111 + count)
      expect((await pay(part)).advancePaise).toBe(0)
      cash += part
    }
    expect(owed()).toBe(0)
    expect(Math.abs(cash - full)).toBeLessThanOrEqual(100)
  })
})

describe('no money on Paid or Cancelled rows', () => {
  const decide = async (receiptId: string) => {
    const made = await call(cancelReceipt, { receiptId, reason: 'Cheque bounced' })
    await call(crmApprovalDecide, { id: made.id, decision: 'approve' })
  }
  it.each(['Paid', 'Cancelled'])('%s: the open row is filled, the rest is held as an advance, none is lost', async status => {
    set('crm_payments/P1', { ...row, status, due: day(-30) })
    set('crm_payments/P2', { ...row, amount: 1000 })
    const before = structuredClone(doc('crm_payments/P1'))
    const done = await pay(500000)
    expect(done).toMatchObject({ advancePaise: 500000 - 105000, allocations: [{ rowId: 'P2', amountPaise: 105000 }] })
    expect(doc('crm_payments/P1')).toEqual(before)
    const receipt = doc(`crm_receipts/${done.id}`)
    expect(receipt).toMatchObject({ amountPaise: 500000, advanceLeftPaise: 395000 })
    expect(receipt.tax.taxable + receipt.tax.cgst + receipt.tax.sgst + receipt.tax.igst + (receipt.tax.exempt ?? 0)).toBe(500000)
  })
  it('a receipt aimed at a closed row is refused, and no number is used up', async () => {
    set('crm_payments/P1', { ...row, status: 'Cancelled' })
    await expect(pay(1000, { allocations: [{ rowId: 'P1', amount: '10' }] })).rejects.toThrow()
    expect(under('crm_receipts')).toHaveLength(0)
    expect((await pay(1000)).number).toMatch(/0*1$/)
  })
  it('the held advance goes to a later row, and never to the closed one', async () => {
    set('crm_payments/P1', { ...row, status: 'Cancelled' })
    const { id } = await pay(200000)
    await expect(call(applyAdvance, { receiptId: id })).rejects.toThrow('no open row')
    expect(doc(`crm_receipts/${id}`).advanceLeftPaise).toBe(200000)
    set('crm_payments/P2', { ...row, amount: 1000 })
    expect(await call(applyAdvance, { receiptId: id })).toMatchObject({ appliedPaise: 105000, advanceLeftPaise: 95000 })
    expect(owed('P2')).toBe(0)
    expect(doc('crm_payments/P1').paid).toBe(0)
  })
  it('a bounced receipt puts an open row back to what was owed', async () => {
    set('crm_payments/P1', { ...row, amount: 100000.07 })
    const full = owed()
    const { id } = await pay(3333333)
    await decide(id)
    expect(owed()).toBe(full)
  })
  it('a bounced receipt does not bring a cancelled row back as owed', async () => {
    set('crm_payments/P1', row)
    const { id } = await pay(1000000)
    patch('crm_payments/P1', { status: 'Cancelled' })
    await decide(id)
    expect(doc('crm_payments/P1').paidPaise).toBe(0)
    expect(owed()).toBe(0)
  })
  it('a demand whose instalment was cancelled is not marked as paid', async () => {
    set('crm_payments/P1', row)
    await runDemandDaily(fake.db, NOW)
    patch('crm_payments/P1', { status: 'Cancelled' })
    await runDemandDaily(fake.db, NOW + 86_400_000)
    expect(under('crm_demands')[0].status).not.toBe('open')
    expect(under('crm_demands')[0].status).not.toBe('paid')
  })
})

describe('the balance a buyer sees', () => {
  beforeEach(() => {
    set('crm_payments/P1', row)
    set('crm_bookings/B9', { customerId: 'C9', dealId: 'D9', status: 'confirmed' })
    set('crm_payments/P9', { ...row, bookingId: 'B9', dealId: 'D9', customerId: 'C9' })
  })
  it('names their own bookings only', async () => {
    expect(await asBuyer('C1')).toEqual({ balances: { B1: 10500000 } })
    expect(await asBuyer('C9')).toEqual({ balances: { B9: 10500000 } })
    expect(await asBuyer('C-unknown')).toEqual({ balances: {} })
  })
  it('ignores a booking or customer named in the request', async () => {
    const out = await (portalBalances as unknown as Fn)({ auth: { token: { portalCustomerId: 'C1' } }, data: { bookingId: 'B9', customerId: 'C9', portalCustomerId: 'C9' } })
    expect(Object.keys(out.balances)).toEqual(['B1'])
  })
  it.each([
    ['signed out', {}], ['signed out, null', { auth: null }], ['staff', staff({})], ['a partner', { auth: { token: { email: 'p@x.com', email_verified: true, partnerId: 'C1' } } }],
    ['an empty claim', { auth: { token: { portalCustomerId: '' } } }], ['a claim that is not text', { auth: { token: { portalCustomerId: ['C1'] } } }],
  ])('refuses %s', async (_who, request) => {
    await expect((portalBalances as unknown as Fn)({ data: { customerId: 'C1' }, ...request })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('cancelled or without instalments: no figure; everything paid: nil', async () => {
    set('crm_bookings/B2', { customerId: 'C1', dealId: 'D2', status: 'cancelled', archived: true })
    set('crm_payments/P2', { ...row, bookingId: 'B2', dealId: 'D2' })
    set('crm_bookings/B3', { customerId: 'C1', status: 'confirmed' })
    set('crm_bookings/B4', { customerId: 'C1', dealId: 'D4', status: 'confirmed' })
    set('crm_payments/P4', { ...row, bookingId: 'B4', dealId: 'D4', status: 'Paid' })
    expect(await asBuyer('C1')).toEqual({ balances: { B1: 10500000, B4: 0 } })
  })
  it('a deal resold to another buyer: the old buyer’s rows are not theirs', async () => {
    const { bookingId: _, customerId: __, ...bare } = row
    set('crm_bookings/B1', { ...doc('crm_bookings/B1'), status: 'cancelled', archived: true })
    set('crm_bookings/B5', { customerId: 'C5', dealId: 'D1', status: 'confirmed' })
    set('crm_payments/P5', { ...bare, bookingId: 'B5', customerId: 'C5', amount: 10 })
    set('crm_payments/P6', { ...bare, customerId: 'C1' })
    expect(await asBuyer('C5')).toEqual({ balances: { B5: 1050 } })
  })
})

describe('old rows without track, rowKey or bookingId', () => {
  const { track: _t, rowKey: _r, ...plain } = row
  it('without track or rowKey: exempt everywhere, and can be paid to nil', async () => {
    set('crm_payments/P1', plain)
    await runDemandDaily(fake.db, NOW)
    expect(under('crm_demands')[0].amountPaise).toBe(10000000)
    expect((await asBuyer('C1')).balances.B1).toBe(10000000)
    expect((await pay(10000000)).advancePaise).toBe(0)
    expect(owed()).toBe(0)
  })
  it('without bookingId: what the buyer is told to pay can be paid', async () => {
    const { bookingId: _, ...old } = plain
    set('crm_payments/P1', old)
    const { B1 } = (await asBuyer('C1')).balances
    expect(B1).toBe(10000000)
    await pay(B1)
    expect((await asBuyer('C1')).balances.B1).toBe(0)
  })
})

describe('the last check before a message goes out', () => {
  const sent: string[] = []
  const mail = async (over: Row = {}) => {
    set('mail_outbox/M1', { customerId: 'C1', to: 'r@example.com', category: 'utility', subject: 's', body: 'b', context: { name: 'Asha' }, status: 'queued', sendAfter: 0, ...over })
    sent.length = 0
    return processMail(fake.db, 'M1', { now: NOW, send: (async (_: string, to: string) => { sent.push(to); return 'm1' }) as never })
  }
  beforeEach(() => settings({ mail: { enabled: true, sender: 'office@example.com' } }))
  it.each([
    ['one of two rows is still owed', ['P1', 'P2']], ['the paid one is last', ['P2', 'P1']], ['only the last is owed', ['gone', 'P1', 'P1', 'P2']],
    ['a row without a booking is owed', ['P3']], ['a row with an unknown status is owed', ['P4']], ['a paisa is owed', ['P5']],
    ['no list', undefined], ['an empty list', []], ['a list that is not one', 'P1'],
  ])('a mail goes out when %s', async (_why, dues) => {
    set('crm_payments/P1', { ...row, status: 'Paid' })
    set('crm_payments/P2', row)
    if (_why === 'only the last is owed') { set('crm_payments/P1', { ...row, status: 'Cancelled' }) }
    set('crm_payments/P3', { ...row, bookingId: undefined, dealId: undefined })
    set('crm_payments/P4', { ...row, status: 'Awaiting' })
    set('crm_payments/P5', { ...row, paid: 99999.99, paidPaise: 9999999, status: 'Partial' })
    expect(await mail(dues === undefined ? {} : { dues })).toBe('sent')
    expect(sent).toEqual(['r@example.com'])
  })
  it('a mail about nothing owed is held, and its key is not used up by a send', async () => {
    set('crm_payments/P1', { ...row, status: 'Paid' })
    expect(await mail({ dues: ['P1'], dedupeKey: 'k1' })).toBe('held')
    expect(doc('mail_outbox/M1').reason).toBe('nothing_due')
    expect(sent).toEqual([])
  })
  it('a bounced payment after a held reminder: the next reminder is still sent', async () => {
    set('crm_payments/P1', row)
    await runDemandDaily(fake.db, NOW)
    const { id } = await pay(10500000)
    const [first] = under('mail_outbox')
    expect(await processMail(fake.db, first.id, { now: NOW, send: (async () => 'm1') as never })).toBe('held')
    const made = await call(cancelReceipt, { receiptId: id, reason: 'Cheque bounced' })
    await call(crmApprovalDecide, { id: made.id, decision: 'approve' })
    let queued = 0
    for (let ahead = 1; ahead <= 12; ahead++) queued += (await runDemandDaily(fake.db, NOW + ahead * 86_400_000)).reminders
    expect(queued).toBeGreaterThan(0)
  })
  it('an unreadable payment does not count as nothing due', async () => {
    const broken = { doc: () => ({ get: async () => { throw new Error('unavailable') } }) }
    await expect(nothingDue(broken as never, ['P1'])).rejects.toThrow('unavailable')
  })
  it.each([
    ['nothing owed', ['P1'], 'nothing_due'], ['one row still owed', ['P1', 'P2'], 'sent'], ['no list', undefined, 'sent'],
  ])('WhatsApp, %s', async (_why, dues, want) => {
    settings({ whatsapp: { ...DEFAULT_WHATSAPP, enabled: true } })
    set('crm_payments/P1', { ...row, status: 'Paid' })
    set('crm_payments/P2', row)
    set('crm_leads/L1', { phone: '9999900001', waOptIn: true })
    set('wa_templates/hello_en', { status: 'APPROVED' })
    set('wa_outbox/W1', { leadId: 'L1', category: 'utility', template: { name: 'hello', language: 'en', params: [] }, body: 'x', status: 'queued', ...(dues ? { dues } : {}) })
    const midday = Date.parse(`${day(0)}T07:00:00Z`)
    const graph = createGraphFake()
    try {
      const result = await processOutbox(fake.db, 'W1', { token: 'tok', phoneNumberId: '555', base: await graph.start(), now: midday })
      expect([result, doc('wa_outbox/W1').reason]).toEqual(want === 'sent' ? ['sent', ''] : ['held', 'nothing_due'])
      expect(graph.requests.filter(request => request.path === '/555/messages')).toHaveLength(want === 'sent' ? 1 : 0)
    } finally {
      await graph.stop()
    }
  })
})
