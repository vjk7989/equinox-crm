import { describe, expect, it } from 'vitest'
import { DEFAULT_SCHEDULE, planPayments } from './paymentLib'

const deal = { id: 'D1', unit: 'V-12', customer: 'Asha', value: 12_345_679, execEmail: 'ravi@x.com' }

describe('planPayments', () => {
  it('creates one payment per schedule row with ids D1-m1.. and amounts that add up to the deal value', () => {
    const payments = planPayments(deal, null, '2026-12-18')
    expect(payments.map(payment => payment.id)).toEqual(DEFAULT_SCHEDULE.construction.map((_, index) => `D1-m${index + 1}`))
    expect(payments.reduce((sum, payment) => sum + (payment.data.amount as number), 0)).toBe(12_345_679)
    expect(payments[0].data).toMatchObject({ dealId: 'D1', booking: 'V-12', customer: 'Asha', milestone: 'On Execution of ATB', status: 'Due', paid: 0, execEmail: 'ravi@x.com', due: '2027-01-02' })
    expect(payments[1].data.due).toBe('')
  })

  it('uses a custom schedule and gives the remainder to the last row', () => {
    const custom = { atsLandPercent: 25, construction: [{ particulars: 'A', percent: 33, timeline: '', prePossessionPercent: 50 }, { particulars: 'B', percent: 33, timeline: '', prePossessionPercent: 50 }, { particulars: 'C', percent: 34, timeline: '', prePossessionPercent: 0 }] }
    expect(planPayments({ ...deal, value: 100 }, custom, '2026-12-18').map(payment => payment.data.amount)).toEqual([33, 33, 34])
  })

  it('creates nothing for a deal without a positive value', () => {
    expect(planPayments({ ...deal, value: 0 }, null, '2026-12-18')).toEqual([])
    expect(planPayments({ ...deal, value: undefined }, null, '2026-12-18')).toEqual([])
  })

  it('is deterministic so a replay targets the same documents', () => {
    expect(planPayments(deal, null, '2026-12-18')).toEqual(planPayments(deal, null, '2026-12-18'))
  })

  it('uses exactly the priced cost-sheet rows when a sheet is given', () => {
    const sheet = [
      { particulars: 'Booking Advance', timeline: '0 days', amount: null },
      { particulars: 'On Registered ATS (incl. Legal Charges)', timeline: '15 Days from Booking', amount: 700 },
      { particulars: 'ATB', timeline: '', amount: null, header: true },
      { particulars: 'On Completion of Plinth Beam', timeline: 'On Milestone completion', amount: 300 },
    ]
    const payments = planPayments({ ...deal, value: 1000 }, null, '2026-12-18', sheet)
    expect(payments.map(payment => [payment.id, payment.data.milestone, payment.data.amount, payment.data.due])).toEqual([
      ['D1-m1', 'On Registered ATS (incl. Legal Charges)', 700, '2027-01-02'],
      ['D1-m2', 'On Completion of Plinth Beam', 300, ''],
    ])
  })

  it('falls back to the percent split when the sheet has no priced rows', () => {
    expect(planPayments(deal, null, '2026-12-18', [])).toHaveLength(DEFAULT_SCHEDULE.construction.length)
  })

  it('scales the cost-sheet rows to a negotiated deal value, exactly, with the remainder on the last row', () => {
    const sheet = [{ particulars: 'A', timeline: '', amount: 333 }, { particulars: 'B', timeline: '', amount: 333 }, { particulars: 'C', timeline: '', amount: 334 }]
    const amounts = (value: number) => planPayments({ ...deal, value }, null, '2026-12-18', sheet).map(payment => payment.data.amount as number)
    expect(amounts(1000)).toEqual([333, 333, 334])
    const scaled = amounts(901)
    expect(scaled).toEqual([300, 300, 301])
    expect(scaled.reduce((sum, amount) => sum + amount, 0)).toBe(901)
    const odd = amounts(1001)
    expect(odd.reduce((sum, amount) => sum + amount, 0)).toBe(1001)
  })

  it('keeps the sheet figures when the deal has no value', () => {
    const sheet = [{ particulars: 'A', timeline: '', amount: 700 }, { particulars: 'B', timeline: '', amount: 300 }]
    expect(planPayments({ ...deal, value: undefined }, null, '2026-12-18', sheet).map(payment => payment.data.amount)).toEqual([700, 300])
  })
})
