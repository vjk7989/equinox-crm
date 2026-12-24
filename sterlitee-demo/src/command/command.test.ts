import { describe, expect, it, vi } from 'vitest'

vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))
const { dueItems, groupItems, overdueTasksOf, receiptItems, salesItems } = await import('./commandDrill')
const { collectionTotals } = await import('../../functions/src/command/commandLib')
const { DEFAULT_CRM_SETTINGS } = await import('../crm/crmSettings')
const { taxContextOf } = await import('../crm/receivablesClient')

const { lists, dashboard, finance } = DEFAULT_CRM_SETTINGS
const tax = taxContextOf({ finance, lists } as never)
const deals = [{ id: 'D1', stage: 'Token Paid', project: 'Sterlitee Heights', exec: 'Ravi', customer: 'Asha', value: 1000, created: '2026-12-20', unit: 'A-1' }]

describe('command centre drill-down', () => {
  it('lists the bookings of a period and leaves cancelled ones out', () => {
    expect(salesItems(deals, [], lists, dashboard, '2026-12-22', 30, new Date('2026-12-22T06:00:00Z'))).toMatchObject([{ id: 'D1', paise: 100000, href: '#/deals/D1' }])
    expect(salesItems(deals, [{ id: 'B-D1', status: 'cancelled' }], lists, dashboard, '2026-12-22', 30)).toEqual([])
  })
  it('overdue and due lists add up to the server figures', () => {
    const payments = [{ id: 'P1', bookingId: 'B-D1', due: '2026-12-01', amount: 500, paid: 100, needsCertification: false }, { id: 'P2', bookingId: 'B-D1', due: '2026-12-25', amount: 300, paid: 0, needsCertification: true, projectId: 'x', rowKey: 'r' }]
    const late = dueItems(payments, deals, lists, tax, [], { overdueBefore: '2026-12-22' })
    const next = dueItems(payments, deals, lists, tax, [], { from: '2026-12-22', to: '2027-01-20' })
    expect(late).toMatchObject([{ id: 'P1', customer: 'Asha', person: 'Ravi' }])
    const totals = collectionTotals(late.concat(next).map(item => ({ id: item.id, dueOn: item.date, balancePaise: item.paise!, needsCertification: item.id === 'P2', certified: false, ownerEmail: '' })), [], '2026-12-22', [30])
    expect([totals.overduePaise, totals.windows[0].duePaise]).toEqual([late[0].paise, next[0].paise])
    expect(dueItems(payments, deals, lists, tax, [], { from: '2026-12-22', to: '2027-01-20' }, true)).toEqual([])
  })
  it('lists an unstamped row as waiting while the admin setting gates its key, until it is certified', () => {
    const payments = [{ id: 'P1', due: '2026-12-25', amount: 500, paid: 0, projectId: 'x', rowKey: 'slab' }]
    const waiting = (certs: typeof payments, gated?: Record<string, boolean>) => dueItems(payments, deals, lists, tax, certs, { from: '2026-12-22', to: '2027-01-20' }, false, gated).map(item => item.id)
    expect(waiting([])).toEqual([])
    expect(waiting([], { slab: true })).toEqual(['P1'])
    expect(waiting([{ ...payments[0], rowKey: ' slab ' }], { slab: true })).toEqual([])
  })
  it('counts only live receipts in the period, groups them, and finds late tasks', () => {
    const items = receiptItems([{ id: 'R1', bookingId: 'B-D1', status: 'active', receivedOn: '2026-12-22', amountPaise: 50 }, { id: 'R2', status: 'cancelled', receivedOn: '2026-12-22', amountPaise: 9 }], deals, lists, '2026-12-22', 30)
    expect(groupItems(items, 'person')).toEqual([{ key: 'Ravi', count: 1, paise: 50 }])
    const now = Date.parse('2026-12-22T00:00:00Z')
    expect(overdueTasksOf([{ id: 'a', status: 'Open', start: '2026-12-01' }, { id: 'b', status: 'Done', start: '2026-12-01' }], 1, now).map(task => task.id)).toEqual(['a'])
  })
})

describe('command centre page', () => {
  it('shows a loading state before the totals arrive', async () => {
    const { createElement } = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { CommandCentre } = await import('./CommandCentre')
    const { CrmContext } = await import('../crm/context')
    const page = createElement(CommandCentre, { store: { leads: [], deals: [], visits: [], tasks: [] }, staff: [], email: 'a@x.com', roleId: 'admin' })
    const html = renderToStaticMarkup(createElement(CrmContext.Provider, { value: { statuses: [] } as never }, page))
    expect(html).toContain('Command centre')
  })
})
