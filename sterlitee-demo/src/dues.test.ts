import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Role } from './auth/roles'
import type { BookingRow } from './crm/booking/bookingClient'

vi.mock('./firebase', () => ({ db: {}, functions: {}, auth: {}, storage: {}, app: {} }))
const { DEFAULT_CRM_SETTINGS } = await import('./crm/crmSettings')
const { CollectionsView } = await import('./crm/booking/CollectionsPanel')
const { balanceOf, paymentProblem } = await import('./crm/paymentRecord')
const { paymentColumns, toCsv } = await import('./crm/csvExport')
const { PAYMENTS_STORE } = await import('./data/records')
const { computeMetrics } = await import('./hr/kpi')
const { taxContext } = await import('../functions/src/crm/taxSnapshot')

const atb = { id: 'P1', bookingId: 'B-1', booking: 'V1', customer: 'Asha', milestone: 'Slab', due: '2026-12-01', amount: 100000, paid: 0, status: 'Due', mode: '', track: 'atb', paidOn: '2026-12-05' }
const tax = taxContext(DEFAULT_CRM_SETTINGS)

describe('instalment statuses in the store', () => {
  const status = (value: unknown) => (PAYMENTS_STORE.fromRemote({ added: [{ ...atb, status: value }] as never }).added[0] as { status: string }).status
  it.each(['Due', 'Partial', 'Overdue', 'Paid', 'Cancelled'])('keeps %s', value => expect(status(value)).toBe(value))
  it.each(['Waived', '', undefined])('an unknown status %j is open, never Paid', value => expect(status(value)).toBe('Due'))
})

describe('recording a payment against a row with GST', () => {
  const input = (amount: number) => ({ amount, mode: 'Cash', reference: '', date: '2026-12-20' })
  const now = new Date('2026-12-23T06:00:00Z')
  it('accepts up to the balance including GST and no more', () => {
    expect(balanceOf(atb, tax)).toBe(105000)
    expect(paymentProblem(atb, input(105000), now, tax)).toBe('')
    expect(paymentProblem(atb, input(105000.01), now, tax)).toMatch(/more than the balance/)
  })
  it.each(['Paid', 'Cancelled'])('a %s row owes nothing whatever paid says', value => expect(balanceOf({ ...atb, status: value }, tax)).toBe(0))
})

describe('booking file schedule', () => {
  it('shows each amount before GST, then GST and total, with the same three in the totals row', () => {
    const html = renderToStaticMarkup(h(CollectionsView, { booking: { id: 'B-1' } as BookingRow, customer: null, settings: DEFAULT_CRM_SETTINGS, role: { id: 'accounts' } as Role, payments: [atb, { ...atb, id: 'P2', track: 'ats' }], receipts: [] } as never))
    expect(html).toMatch(/Amount before GST.*GST.*Total.*Balance, incl\. GST/s)
    for (const figure of ['₹1,00,000', '₹5,000', '₹1,05,000', '₹2,00,000', '₹2,05,000']) expect(html).toContain(figure)
  })
})

describe('collections export', () => {
  const csv = (bookings: Record<string, unknown>[]) => toCsv(paymentColumns({ lists: DEFAULT_CRM_SETTINGS.lists, statuses: [], finance: DEFAULT_CRM_SETTINGS.finance, bookings }), [atb as never]).split(/\r?\n/)
  const cells = (line: string) => line.replace(/"/g, '').split(',')
  it('adds GST and Balance after the columns sheets already use', () => {
    const [head, line] = csv([])
    expect(cells(head).slice(-4)).toEqual(['GST', 'Balance', 'Paid', ' including GST'])
    expect(cells(line).slice(-3)).toEqual(['5000', '105000', '0'])
  })
  it('a cancelled booking has no balance', () => expect(cells(csv([{ id: 'B-1', status: 'cancelled' }])[1]).slice(-2, -1)).toEqual(['0']))
})

describe('collections KPI', () => {
  it('counts money received on part-paid rows as well as paid ones', () => {
    const rows = [{ ...atb, status: 'Partial', paid: 400, booking: 'D1' }, { ...atb, status: 'Paid', paid: 600, booking: 'D1' }, { ...atb, status: 'Due', paid: 0, booking: 'D1' }]
    const range = { start: '2026-12-01', end: '2026-12-31' }
    expect(computeMetrics({ crmName: 'Sam', email: 's@x.com', range, activities: [], visits: [], deals: [{ id: 'D1', exec: 'Sam', created: '2026-01-01' }] as never, payments: rows as never }).collections).toBe(1000)
  })
})
