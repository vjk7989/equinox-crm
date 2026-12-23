// Figures a person reads next to each other must be of one kind: GST included, or labelled as before GST. Also the receipt
// preview against the server's rule for closed rows, and the staff collections target.
import { describe, expect, it, vi } from 'vitest'

vi.mock('../firebase', () => ({ db: {}, functions: {}, auth: {}, storage: {}, app: {} }))

const { scheduleSummary, advanceHeldPaise } = await import('../portal/portalClient')
const { previewAllocation, settingsOf, balanceOf, grossRow } = await import('../crm/receivablesClient')
const { paymentColumns } = await import('../crm/csvExport')
const { computeMetrics } = await import('../hr/kpi')
const { sanitizeFinance } = await import('../../functions/src/crm/financeSettingsLib')
const { sanitizeLists } = await import('../../functions/src/crm/listsLib')
const { paymentPatch, ledgerRowOf } = await import('../../functions/src/crm/approvalsLib')

type Data = Record<string, any>
const tax = { finance: sanitizeFinance(undefined), taxableCharges: [] as string[] }
const row: Data = { id: 'P1', bookingId: 'B1', milestone: 'Slab', amount: 100000, paid: 0, status: 'Due', due: '2027-01-10', track: 'atb' }

describe('the buyer portal, next payment beside the balance', () => {
  const data = (receivedPaise: number, balance: number) => ({
    bookings: [{ id: 'B1', agreedValuePaise: 10000000 }], receipts: [{ id: 'R1', bookingId: 'B1', status: 'active', amountPaise: receivedPaise, advanceLeftPaise: 0 }],
    demands: [{ id: 'D1', bookingId: 'B1', status: 'open', dueOn: '2027-01-10', amountPaise: 10500000, paymentIds: ['P1'] }], documents: [], services: [], designChanges: [], balances: { B1: balance },
  }) as never
  it('after a part payment the next payment is not more than the whole balance', () => {
    expect(scheduleSummary(data(5000000, 5500000), 'B1').nextDue?.amountPaise ?? 0).toBeLessThanOrEqual(5500000)
  })
  it('paid in full: nothing more is asked, also before the next daily run closes the demand', () => {
    expect(scheduleSummary(data(10500000, 0), 'B1').nextDue?.amountPaise ?? 0).toBe(0)
  })
  it('an advance is named from active receipts of that booking only', () => {
    const receipts = [
      { id: '1', bookingId: 'B1', status: 'active', advancePaise: 700 }, { id: '2', bookingId: 'B1', status: 'active', advancePaise: 700, advanceLeftPaise: 100 },
      { id: '3', bookingId: 'B1', status: 'cancelled', advancePaise: 900 }, { id: '4', bookingId: 'B1', status: 'active', advancePaise: -900, reversalOf: 'x' }, { id: '5', bookingId: 'B2', status: 'active', advancePaise: 900 },
    ]
    expect(advanceHeldPaise({ receipts } as never, 'B1')).toBe(800)
  })
})

describe('the payments export', () => {
  const columns = paymentColumns({ lists: sanitizeLists(undefined), finance: undefined, bookings: [] } as never)
  const value = (header: string, payment: Data) => Number(columns.find(column => column.header === header)?.value(payment as never))
  it('amount and GST less paid give the balance, or the paid column says it is before GST', () => {
    const part = { ...row, paid: 40000, status: 'Partial' }
    if (columns.some(column => /paid.*before GST/i.test(column.header))) return
    expect(value('Amount', part) + value('GST', part) - value('Paid', part)).toBe(value('Balance', part))
  })
})

describe('the staff collections target', () => {
  const person = (payment: Data) => computeMetrics({ crmName: 'Exec', email: 'e@x.com', range: { start: '2026-12-01', end: '2026-12-31' }, activities: [], visits: [], deals: [{ id: 'D1', exec: 'Exec', created: '2026-01-01' }], payments: [{ booking: 'D1 · A-101', paidOn: '2026-12-10T06:30:00Z', ...payment } as never] }).collections
  it('counts a part payment taken on a row whose due date has passed', () => {
    const after = paymentPatch(ledgerRowOf('P1', { ...row, due: '2026-11-01' }), [{ rowId: 'P1', amountPaise: 4000000 }], '2026-12-10')
    expect(after.paid).toBe(40000)
    expect(person(after)).toBe(40000)
  })
  it('counts a part payment on a row not yet due', () => {
    expect(person({ status: 'Partial', paid: 40000 })).toBe(40000)
  })
})

describe('the receipt preview', () => {
  const bookings = settingsOf(undefined).bookings
  it.each(['Paid', 'Cancelled'])('puts nothing on a %s row and shows the rest as an advance, as the server does', status => {
    const out = previewAllocation(20000000, [{ ...row, status }, { ...row, id: 'P2', amount: 1000 }] as never, bookings, { tax })
    expect(out.allocations).toEqual([{ rowId: 'P2', amountPaise: 105000 }])
    expect(out.advancePaise).toBe(20000000 - 105000)
  })
  it('billed less received is the balance after any part payment, to a paisa', () => {
    for (let paidPaise = 1; paidPaise < 10000007; paidPaise += 777_777) {
      const payment = { ...row, amount: 100000.07, paid: paidPaise / 100, paidPaise, status: 'Partial' } as never
      const { billed, received, balance } = grossRow(payment, tax)
      expect(balance).toBe(balanceOf(payment, tax))
      expect(billed - received).toBe(balance)
    }
  })
})
