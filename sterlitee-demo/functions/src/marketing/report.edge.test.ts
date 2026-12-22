import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './mktFirestore.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./mktFirestore.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { mktReport } = await import('./exports')
const { sanitizeLists } = await import('../crm/listsLib')
const { computeKpis, sanitizeDashboard } = await import('../crm/summaryLib')
const { addMonths, buildReport, DEFAULT_MARKETING, istMonthOf, monthsBetween, sanitizeMarketing } = await import('./mktLib')
const { ADMIN, MARKETER, PROJECT, call } = fake

const MONTH = '2026-12'
const report = (data: object = {}) => call(mktReport, MARKETER, { from: MONTH, to: MONTH, ...data })
const lead = (id: string, extra: object = {}) => fake.docs.set(`crm_leads/${id}`, { created: '2026-12-05T06:00:00.000Z', source: 'Google Ads', project: PROJECT, ...extra })
const deal = (id: string, leadId: string, value: unknown = 100, extra: object = {}) => fake.docs.set(`crm_deals/${id}`, { leadId, value, stage: 'Token Paid', project: PROJECT, created: '2026-12-06T06:00:00.000Z', ...extra })
const spend = (id: string, paise: number, extra: object = {}) => fake.docs.set(`mkt_spend/${id}`, { month: MONTH, channelId: 'google', projectId: '', agencyId: '', billId: '', paise, archived: false, version: 1, ...extra })
const stat = (id: string, date: string, rupees: unknown) => fake.docs.set(`meta_ad_stats/${id}`, { date, spend: rupees })
const channelOf = (out: any, id: string) => out.channels.find((item: any) => item.channelId === id)
const sumOf = (rows: any[], key: string) => rows.reduce((sum, row) => sum + row[key], 0)
const COUNTS = ['leads', 'qualified', 'visits', 'customers', 'bookings', 'revenuePaise']
const numbersIn = (value: any): number[] => (typeof value === 'number' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(numbersIn) : [])

beforeEach(fake.reset)

describe('range', () => {
  it.each([
    ['from after to', { from: '2026-12', to: '2026-11' }],
    ['25 months', { from: '2024-12', to: '2026-12' }],
    ['no months', { from: undefined, to: undefined }],
    ['a date', { from: '2026-12-01' }],
    ['month 13', { to: '2026-13' }],
  ])('refuses %s', async (_, range) => {
    await expect(report(range)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('accepts one month and 24 months', async () => {
    expect((await report()).months).toHaveLength(1)
    const out = await report({ from: '2025-01', to: '2026-12' })
    expect(out.months.map((item: any) => item.month)).toEqual(monthsBetween('2025-01', '2026-12'))
    expect(out.months).toHaveLength(24)
  })
  it('gives zeros and nulls for future months', async () => {
    const out = await report({ from: '2030-01', to: '2030-02' })
    expect(out.totals).toEqual({ leads: 0, qualified: 0, visits: 0, customers: 0, bookings: 0, revenuePaise: 0, spendPaise: 0, cplPaise: null, costPerQualifiedPaise: null, costPerVisitPaise: null, cacPaise: null })
    expect(Object.values(out.months[1].mom).every(value => value === null)).toBe(true)
  })
  it('refuses a range ending in 9999-12, which once never finished', async () => {
    await expect(report({ from: '2026-01', to: '9999-12' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it.each([['2026-12'], ['2099-12']])('steps forward from %s', month => {
    expect(addMonths(month, 1) > month).toBe(true)
  })
  it('refuses a year it cannot work with instead of crashing', async () => {
    await expect(report({ from: '0001-01', to: '0001-01' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('India months', () => {
  it('puts leads on the right side of midnight, for text, Timestamp and date-only values', async () => {
    lead('nov', { created: '2026-11-30T18:29:59.999Z' })
    lead('dec', { created: '2026-11-30T18:30:00.000Z' })
    lead('stamp', { created: { toDate: () => new Date('2026-12-31T18:29:59.999Z') } })
    lead('jan', { created: { toDate: () => new Date('2026-12-31T18:30:00.000Z') } })
    lead('day', { created: '2026-12-01' })
    const out = await report({ from: '2026-11', to: '2027-01' })
    expect(out.months.map((item: any) => item.leads)).toEqual([1, 3, 1])
  })
  it('has no month for a missing or damaged date', () => {
    expect([undefined, null, '', 'x', 5].map(istMonthOf)).toEqual(['', '', '', '', ''])
  })
})

describe('synced Meta spend', () => {
  it('replaces typed Meta spend, billed or not, and reports what it ignored', async () => {
    fake.docs.set('crm_bills/B1', { status: 'open' })
    spend('a', 500, { channelId: 'meta', agencyId: 'AG1' })
    spend('b', 300, { channelId: 'meta', billId: 'B1' })
    spend('c', 40)
    stat('1', '2026-12-01', 1.1)
    stat('2', '2026-12-31', 2.2)
    const out = await report()
    expect(out.totals.spendPaise).toBe(370)
    expect(channelOf(out, 'meta').spendPaise).toBe(330)
    expect(out.months[0].metaSpendSource).toBe('synced')
    expect(out.excluded.typedNotUsedPaise).toBe(800)
  })
  it('decides month by month', async () => {
    spend('nov', 500, { channelId: 'meta', month: '2026-11' })
    spend('dec', 700, { channelId: 'meta' })
    stat('1', '2026-12-20', 3)
    const out = await report({ from: '2026-10', to: MONTH })
    expect(out.months.map((item: any) => [item.metaSpendSource, item.spendPaise])).toEqual([['none', 0], ['typed', 500], ['synced', 300]])
    expect(out.excluded.typedNotUsedPaise).toBe(700)
  })
  it.each([[0], ['0'], [null], ['x']])('treats a month synced with spend %j as synced and zero', async value => {
    spend('a', 500, { channelId: 'meta' })
    stat('1', '2026-12-02', value)
    const out = await report()
    expect([out.totals.spendPaise, out.months[0].metaSpendSource, out.excluded.typedNotUsedPaise]).toEqual([0, 'synced', 500])
  })
  it('stays in whole paise when many rupee fractions add up', async () => {
    for (let index = 0; index < 30; index += 1) stat(String(index), `2026-12-${String(index + 1).padStart(2, '0')}`, 0.1)
    expect((await report()).totals.spendPaise).toBe(300)
  })
  it('uses typed rows for one project and names the spend without a project', async () => {
    spend('a', 500, { channelId: 'meta', projectId: PROJECT })
    spend('b', 60)
    spend('c', 7, { projectId: 'Sterlitee Greens' })
    stat('1', '2026-12-02', 9)
    const out = await report({ projectId: PROJECT })
    expect([out.totals.spendPaise, out.months[0].metaSpendSource, out.excluded.spendWithoutProjectPaise]).toEqual([500, 'typed', 60])
  })
})

describe('leads and bookings', () => {
  it('follows qualified() in the WhatsApp bot and the admin settings', async () => {
    lead('hot', { scoreBand: 'hot' })
    lead('warm', { scoreBand: 'warm' })
    lead('visited')
    lead('planned')
    fake.docs.set('crm_visits/1', { leadId: 'visited', status: 'Completed' })
    fake.docs.set('crm_visits/2', { leadId: 'visited', status: 'Completed' })
    fake.docs.set('crm_visits/3', { leadId: 'planned', status: 'Scheduled' })
    fake.docs.set('crm_visits/4', { status: 'Completed' })
    expect((await report()).totals).toMatchObject({ leads: 4, qualified: 2, visits: 1 })
    fake.settings({ permissions: { marketingRoles: ['marketing'] }, waBot: { qualify: { bands: ['warm'], visitDone: false } } })
    expect((await report()).totals).toMatchObject({ qualified: 1, visits: 1 })
  })
  it('counts the same bookings and revenue as computeKpis when every booking has a live lead', async () => {
    lead('1')
    lead('2', { source: 'Website' })
    deal('a', '1', 100.25)
    deal('b', '1', 200, { stage: 'Agreement' })
    deal('c', '2', 'x')
    deal('d', '2', 50, { needsVerification: true })
    deal('e', '2', 50, { placeholder: true })
    deal('f', '2', 50, { archived: true })
    deal('g', '2', 50, { stage: 'Negotiation' })
    const { bookings } = computeKpis({ deals: fake.rowsOf('crm_deals') }, sanitizeLists(undefined), sanitizeDashboard(undefined))
    const out = await report()
    expect(out.totals).toMatchObject({ customers: 2, bookings: bookings.length, revenuePaise: 30025 })
  })
  it('leaves out cancelled bookings by finance record and by deal status', async () => {
    lead('1')
    deal('a', '1')
    deal('b', '1', 70)
    deal('c', '1', 30, { status: ' Lost ' })
    fake.docs.set('crm_bookings/B-a', { status: 'cancelled' })
    fake.docs.set('crm_bookings/B-b', { status: 'active' })
    const out = await report()
    expect(out.totals).toMatchObject({ customers: 1, bookings: 1, revenuePaise: 7000 })
    expect(out.excluded.cancelledBookings).toBe(2)
  })
  it('names bookings whose lead is missing', async () => {
    deal('a', '', 5)
    deal('b', 'gone', 6)
    deal('c', 'gone', 6, { created: '2026-11-01T00:00:00.000Z' })
    const out = await report()
    expect(out.excluded).toMatchObject({ bookingsWithoutLead: 2, revenueWithoutLeadPaise: 1100 })
    expect(out.totals.revenuePaise).toBe(0)
  })
  it('leaves out archived and merged leads', async () => {
    lead('kept')
    lead('old', { archived: true })
    lead('one', { archived: 1 })
    lead('merged', { archived: true, mergedInto: 'kept' })
    const out = await report()
    expect([out.totals.leads, out.excluded.archivedLeads]).toEqual([1, 3])
  })
  it('accounts for a live booking whose lead was archived: counted, or named as left out', async () => {
    lead('old', { archived: true })
    deal('a', 'old', 100)
    const out = await report()
    expect(out.totals.revenuePaise + out.excluded.revenueWithoutLeadPaise).toBe(10000)
  })
  it('accounts for a live booking whose lead has no usable created date', async () => {
    lead('undated', { created: null })
    deal('a', 'undated', 100)
    const out = await report()
    expect(out.totals.revenuePaise + out.excluded.revenueWithoutLeadPaise).toBe(10000)
  })
})

describe('sources', () => {
  it('credits the first source, not the current one, and keeps unknown and removed sources in sight', async () => {
    lead('1', { firstSource: 'Google Ads', source: 'Website' })
    lead('2', { source: '' })
    lead('3', { source: 'Old Portal' })
    lead('4', { source: ' google ads ' })
    deal('a', '1', 10)
    deal('b', '3', 20)
    const out = await report()
    expect(channelOf(out, 'google')).toMatchObject({ leads: 2, revenuePaise: 1000 })
    expect(channelOf(out, 'website').leads).toBe(0)
    expect(channelOf(out, 'unmapped')).toMatchObject({ leads: 2, revenuePaise: 2000, label: 'Unmapped sources' })
    expect(out.sources.find((item: any) => item.source === '').label).toBe('Unknown source')
  })
  it('credits the earliest registration when an older lead was merged into this one', async () => {
    // The shape mergeLib.planMerge appends to the kept lead.
    lead('kept', { firstSource: 'Google Ads', firstSourceAt: '2026-12-05T06:00:00.000Z', registrations: [{ mergedFrom: 'older', source: 'Website', at: '2026-10-01T06:00:00.000Z' }] })
    lead('older', { source: 'Website', firstSource: 'Website', created: '2026-10-01T06:00:00.000Z', archived: true, mergedInto: 'kept' })
    deal('a', 'kept', 10)
    const out = await report({ from: '2026-10', to: MONTH })
    expect(channelOf(out, 'website').revenuePaise).toBe(1000)
  })
  it('ignores a later repeat registration', async () => {
    lead('1', { firstSource: 'Google Ads', registrations: [{ source: 'Website', at: '2026-12-20T06:00:00.000Z' }] })
    deal('a', '1', 10)
    expect(channelOf(await report(), 'google').revenuePaise).toBe(1000)
  })
  it('keeps spend of a channel the admin removed', async () => {
    fake.settings({ permissions: { marketingRoles: ['marketing'] }, marketing: { channels: [{ id: 'website' }] } })
    spend('a', 40)
    const out = await report()
    expect([out.totals.spendPaise, channelOf(out, 'google').spendPaise]).toEqual([40, 40])
  })
})

describe('figures', () => {
  it('adds months, channels, sources and agencies up to the totals', async () => {
    const sources = ['Google Ads', 'Website', '', 'Gone', 'Meta Lead Ad', 'Walk-in']
    sources.forEach((source, index) => {
      lead(`l${index}`, { source, created: `2026-${index % 2 ? '11' : '12'}-10T00:00:00.000Z`, scoreBand: index % 3 ? 'cold' : 'hot' })
      deal(`d${index}`, `l${index}`, 33.335 * (index + 1))
      spend(`s${index}`, 7 * index + 1, { channelId: ['google', 'meta', 'website'][index % 3], month: index % 2 ? '2026-11' : MONTH, agencyId: index % 2 ? 'AG1' : '' })
    })
    fake.docs.set('crm_visits/1', { leadId: 'l0', status: 'Completed' })
    stat('1', '2026-12-02', 12.34)
    const out = await report({ from: '2026-11', to: MONTH })
    for (const key of COUNTS) {
      expect(sumOf(out.months, key), key).toBe(out.totals[key])
      expect(sumOf(out.channels, key), key).toBe(out.totals[key])
      expect(sumOf(out.sources, key), key).toBe(out.totals[key])
    }
    for (const part of [out.months, out.channels, out.agencies]) expect(sumOf(part, 'spendPaise')).toBe(out.totals.spendPaise)
    expect(Number.isSafeInteger(out.totals.spendPaise) && Number.isSafeInteger(out.totals.revenuePaise)).toBe(true)
  })
  it('gives null for every zero divisor and never Infinity or NaN', async () => {
    spend('a', 500)
    spend('b', 500, { month: '2026-11' })
    const none = await report()
    expect(none.totals).toMatchObject({ cplPaise: null, costPerQualifiedPaise: null, costPerVisitPaise: null, cacPaise: null })
    lead('1')
    const some = await report({ from: '2026-10', to: '2027-01' })
    expect(some.totals).toMatchObject({ cplPaise: 1000, costPerQualifiedPaise: null, costPerVisitPaise: null, cacPaise: null })
    expect([...numbersIn(none), ...numbersIn(some)].every(Number.isFinite)).toBe(true)
  })
  it('compares with the month and the year before the range, and shows null for a missing or zero base', async () => {
    spend('ly', 200, { month: '2025-12' })
    spend('lm', 400, { month: '2026-11' })
    spend('now', 100)
    lead('1')
    const [month] = (await report()).months
    expect([month.mom.spendPaise, month.yoy.spendPaise, month.mom.leads, month.yoy.cplPaise]).toEqual([-0.75, -0.5, null, null])
    const [next] = (await report({ from: '2027-01', to: '2027-01' })).months
    expect([next.mom.spendPaise, next.mom.cplPaise, next.yoy.spendPaise]).toEqual([-1, null, null])
  })
})

describe('page records', () => {
  beforeEach(() => {
    fake.docs.set('crm_bills/B1', { status: 'open', taxablePaise: 700, projectId: PROJECT, vendorName: 'secret' })
    fake.docs.set('crm_bills/B2', { status: 'cancelled', taxablePaise: 900, projectId: PROJECT })
    spend('live', 700, { billId: 'B1' })
    spend('dead', 900, { billId: 'B2' })
    spend('gone', 5, { archived: true })
    fake.docs.set(`mkt_budgets/${MONTH}_google`, { month: MONTH, channelId: 'google', paise: 1000, version: 1, revisions: [] })
  })
  it('lists live rows, marks a cancelled bill and keeps it out of what the budget spent', async () => {
    const out = await report()
    expect(out.spendRows.map((item: any) => [item.id, item.billCancelled])).toEqual([['live', false], ['dead', true]])
    expect(out.budgets).toMatchObject([{ channelId: 'google', paise: 1000, spentPaise: 700 }])
    expect((await report({ projectId: 'Sterlitee Greens' })).budgets[0].spentPaise).toBe(700)
  })
  it('shows bills to finance and admin only', async () => {
    const hidden = await report()
    expect([hidden.bills, hidden.may]).toEqual([[], { setBudget: false, linkBill: false }])
    const shown = await call(mktReport, 'both@x.com', { from: MONTH, to: MONTH })
    expect(shown.bills.map((item: any) => item.id)).toEqual(['B1'])
    expect(JSON.stringify(shown.bills)).not.toContain('secret')
    expect(shown.may).toEqual({ setBudget: false, linkBill: true })
    expect((await call(mktReport, ADMIN, { from: MONTH, to: MONTH })).may).toEqual({ setBudget: true, linkBill: true })
  })
})

describe('sanitizeMarketing', () => {
  it.each([[undefined], [null], ['x'], [[]], [{ channels: {}, sourceGroups: 'x', alerts: [] }], [{ channels: [{ id: 'UPPER' }, { id: 'a/b' }, { id: 'unmapped' }, 5] }]])('gives the defaults for %j', raw => {
    expect(sanitizeMarketing(raw)).toEqual(DEFAULT_MARKETING)
  })
  it.each([[-1], [1.5], ['90'], [NaN], [null]])('refuses %s as an alert limit', value => {
    expect(sanitizeMarketing({ alerts: { budgetPercents: value, cplPaise: value, email: value } }).alerts).toEqual(DEFAULT_MARKETING.alerts)
    expect(sanitizeMarketing({ alerts: { budgetPercents: [value, 80] } }).alerts.budgetPercents).toEqual([80])
  })
  it('falls back to the default source groups when every stored group is junk', () => {
    expect(sanitizeMarketing({ sourceGroups: [null, 'x', { id: '../' }] }).sourceGroups).toEqual(DEFAULT_MARKETING.sourceGroups)
  })
  it('never shares the default objects between calls', () => {
    sanitizeMarketing(undefined).channels[0].label = 'changed'
    expect(sanitizeMarketing(undefined).channels[0].label).toBe('Meta ads')
  })
})

describe('buildReport', () => {
  it('works on empty input', () => {
    const out = buildReport({ from: MONTH, to: MONTH, projectId: '', settings: DEFAULT_MARKETING, qualify: { bands: [], visitDone: false }, doneStates: [], leads: [], visits: [], bookings: [], cancelledDealIds: new Set(), spend: [], synced: {} })
    expect(out.months[0].metaSpendSource).toBe('none')
    expect(out.sources).toEqual([])
  })
})
