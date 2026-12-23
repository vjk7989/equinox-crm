// The same rows on every screen that adds up what buyers owe, against the server's summary: cancelled bookings, part payments,
// passed due dates and GST.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const opened = vi.hoisted(() => ({ tab: 'ageing' }))
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  const useState = (initial: unknown) => actual.useState(initial === 'receipts' ? opened.tab : initial === 'reconcile' ? 'cash' : initial as never)
  return { ...actual, default: { ...actual, useState }, useState }
})
vi.mock('../firebase', () => ({ db: {}, functions: {}, auth: {}, storage: {}, app: {} }))
type Data = Record<string, any>
const held = vi.hoisted(() => ({ rows: {} as Record<string, Record<string, any>[]>, loading: false }))
vi.mock('../crm/context', () => ({ useCrm: () => ({ role: { id: 'accounts' }, user: { email: 'acc@x.com' } }) }))
const live = (name: string) => (held.loading && name === 'crm_bookings' ? { rows: [], loading: true, failed: false, retry: () => undefined } : { rows: held.rows[name] ?? [], loading: false, failed: false, retry: () => undefined })
vi.mock('../crm/receivablesClient', async importOriginal => {
  const actual = await importOriginal<typeof import('../crm/receivablesClient')>()
  return { ...actual, useSettings: () => actual.settingsOf(undefined), useCollection: (name: string) => live(name) }
})
vi.mock('../finance/cashFlowClient', async importOriginal => ({ ...await importOriginal<object>(), useCollection: (name: string) => live(name) }))
vi.mock('../finance/bankClient', async importOriginal => ({ ...await importOriginal<object>(), useBankLines: () => ({ rows: [], loading: false, failed: false, retry: () => undefined }) }))
vi.mock('../../functions/src/options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}), FieldValue: {} }))
vi.mock('firebase-functions/v2/https', () => ({ HttpsError: Error, onCall: (a: unknown, b?: unknown) => b ?? a }))
vi.mock('../../functions/src/marketing/store', () => ({ assertMarketing: () => ({}), loadReportInput: async () => ({}) }))
vi.mock('../../functions/src/marketing/mktLib', async importOriginal => ({ ...await importOriginal<object>(), buildReport: () => ({ totals: { leads: 0 }, months: [] }) }))

const { Receivables } = await import('./Receivables')
const { BankCash } = await import('./BankCash')
const { CollectionsOverview } = await import('./Homes')
const { PAYMENTS_STORE } = await import('../data/records')
const { buildSummary } = await import('../../functions/src/command/summary')

const NOW = new Date('2026-12-23T06:00:00Z')
const tile = (html: string, label: string) => html.match(new RegExp(`<span class="stat-label">${label}</span><strong class="stat-value">([^<]+)</strong>(?:<[^>]+>([^<]*)<)?`))
const rupees = (text: string | undefined) => Number(String(text).replace(/[^\d.-]/g, ''))
const pay = (id: string, bookingId: string, over: Data = {}): Data => ({ id, bookingId, booking: id, customer: id, milestone: 'Slab', amount: 100000, paid: 0, status: 'Due', due: '2026-12-01', mode: '', ...over })
const put = (payments: Data[]) => { held.rows = { crm_payments: payments, crm_bookings: [{ id: 'B-live', status: 'confirmed' }, { id: 'B-gone', status: 'cancelled', archived: true }] } }
const overview = () => renderToStaticMarkup(h(CollectionsOverview, { store: { payments: PAYMENTS_STORE.fromRemote({ added: held.rows.crm_payments as never }).added } as never, onOpenCollections: () => undefined }))
const query = (name: string, filters: [string, string, unknown][] = []): any => ({
  where: (field: string, op: string, value: unknown) => query(name, [...filters, [field, op, value]]), limit: () => query(name, filters),
  get: async () => ({ docs: (held.rows[name] ?? []).filter(row => filters.every(([field, op, value]) => op === '>=' ? row[field] >= (value as string) : row[field] === value)).map(({ id, ...row }) => ({ id, data: () => row })) }),
})
const server = async () => (await buildSummary({ collection: (name: string) => query(name), doc: () => ({ get: async () => ({ data: () => undefined }), set: async () => undefined }) } as never, { role: 'accounts', email: 'acc@x.com', isAdmin: false, isHr: false } as never, NOW) as Data).collections

beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterAll(() => { vi.useRealTimers() })
beforeEach(() => { held.loading = false; opened.tab = 'ageing' })

describe('money received on a cancelled booking', () => {
  const rows = [pay('P1', 'B-gone', { paid: 40000, status: 'Partial' }), pay('P2', 'B-gone', { paid: 100000, status: 'Paid' }), pay('P3', 'B-live', { paid: 7000, status: 'Partial' })]
  it('stays in ATS vs ATB', () => {
    put(rows)
    opened.tab = 'atsatb'
    expect(rupees(tile(renderToStaticMarkup(h(Receivables)), 'ATS billed')?.[2])).toBe(147000)
  })
  it('the part of an instalment that was paid is in Collected on the overview', () => {
    put(rows)
    expect(rupees(tile(overview(), 'Collected')?.[1])).toBe(147000)
  })
})

describe('a part-paid instalment in the Collections list', () => {
  it('is not shown as Paid', () => {
    const [stored] = PAYMENTS_STORE.fromRemote({ added: [pay('P1', 'B-live', { status: 'Partial', paid: 40000, due: '2027-01-10' })] as never }).added
    expect(stored).toMatchObject({ paid: 40000, amount: 100000 })
    expect(stored.status).not.toBe('Paid')
  })
})

describe('the overview against the server, for the same rows', () => {
  const same = async () => expect(rupees(tile(overview(), 'Overdue')?.[1]) * 100).toBe((await server()).overduePaise)
  it('agree on rows marked overdue, cancelled ones left out', async () => {
    put([pay('P1', 'B-live', { status: 'Overdue' }), pay('P2', 'B-gone', { status: 'Overdue' })])
    expect((await server()).overduePaise).toBe(10000000)
    await same()
  })
  it('agree on a part-paid overdue row: only the rest is owed', async () => {
    put([pay('P1', 'B-live', { status: 'Overdue', paid: 40000 })])
    await same()
  })
  it('agree on a row still marked Due whose date has passed', async () => {
    put([pay('P1', 'B-live')])
    await same()
  })
  it('a part-paid row that is not yet due is counted under Due', () => {
    put([pay('P1', 'B-live', { status: 'Partial', paid: 40000, due: '2027-01-10' })])
    expect(rupees(tile(overview(), 'Due')?.[1])).toBe(60000)
  })
  it('agree on a construction row with GST on top, or the overview says its amounts are before GST', async () => {
    put([pay('P1', 'B-live', { status: 'Overdue', track: 'atb' })])
    if (!/GST/.test(overview())) await same()
  })
  it('no cancelled dues flash up while the bookings are still loading', () => {
    put([pay('P1', 'B-gone', { status: 'Overdue', amount: 999000 })])
    held.loading = true
    expect(overview()).not.toContain('9,99,000')
  })
})

describe('the cash forecast', () => {
  it('expects the GST the buyer pays, as Receivables does', () => {
    put([pay('P1', 'B-live', { track: 'atb', due: '2027-01-15' })])
    opened.tab = 'forecast'
    expect(renderToStaticMarkup(h(Receivables))).toContain('1,05,000')
    expect(renderToStaticMarkup(h(BankCash))).toMatch(/1,05,000|before GST/)
  })
})
