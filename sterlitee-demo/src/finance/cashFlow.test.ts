import { describe, expect, it } from 'vitest'
import { buildEntryPayload, buildItemPayload, buildLoanPayload, forecastOf, loanSummary, outflowsOf, rupeesToPaise, type Row } from './cashFlowClient'
import { monthColumns } from './CashFlowPanel'

const today = '2026-04-10'
const loanBody = { id: 'L1', archived: false, outstandingPaise: 500000, schedule: [
  { n: 1, dueOn: '2026-03-15', emiPaise: 1000, interestPaise: 100, principalPaise: 900, balancePaise: 4000 },
  { n: 2, dueOn: '2026-04-15', emiPaise: 1000, interestPaise: 100, principalPaise: 900, balancePaise: 3100 },
  { n: 3, dueOn: '2026-05-15', emiPaise: 1000, interestPaise: 90, principalPaise: 910, balancePaise: 2190 },
] }

describe('outflowsOf', () => {
  it('takes unpaid bills, future instalments and live planned items', () => {
    const bills: Row[] = [
      { id: 'b1', dueOn: '2026-04-20', netPayablePaise: 10000, paidPaise: 4000, status: 'open' },
      { id: 'b2', dueOn: '2026-04-20', netPayablePaise: 5000, paidPaise: 5000, status: 'paid' },
      { id: 'b3', dueOn: '2026-04-20', netPayablePaise: 5000, status: 'cancelled' },
      { id: 'b4', dueOn: '2026-04-20', netPayablePaise: 5000, status: 'pending-approval' },
    ]
    const items: Row[] = [{ id: 'i1', dueOn: '2026-06-01', amountPaise: 7000 }, { id: 'i2', dueOn: '2026-06-01', amountPaise: 9000, archived: true }]
    const out = outflowsOf({ bills, loans: [loanBody, { ...loanBody, id: 'L2', archived: true }], items, today })
    expect(out.map(o => [o.id, o.amountPaise])).toEqual([['bill-b1', 6000], ['loan-L1-2', 1000], ['loan-L1-3', 1000], ['item-i1', 7000]])
  })
})

describe('forecastOf', () => {
  it('turns a month negative when outflows exceed the opening balance', () => {
    const forecast = forecastOf({ today, horizonMonths: 3, openingPaise: 5000, payments: [], certs: [], bills: [{ id: 'b', dueOn: '2026-05-05', netPayablePaise: 20000 }], loans: [], items: [] })
    expect(forecast.months.map(m => m.key)).toEqual(['2026-04', '2026-05', '2026-06'])
    expect(forecast.months.map(m => m.negative)).toEqual([false, true, true])
    expect(forecast.months[1].closingPaise).toBe(-15000)
  })
  it('puts a past-due bill in the current month, flagged', () => {
    const forecast = forecastOf({ today, horizonMonths: 2, openingPaise: 100000, payments: [], certs: [], bills: [{ id: 'b', dueOn: '2026-03-01', netPayablePaise: 2000 }], loans: [], items: [] })
    expect(forecast.months[0]).toMatchObject({ outflowPaise: 2000, hasOverdue: true })
  })
})

describe('month table', () => {
  const [, , , , closing] = monthColumns()
  const month = (negative: boolean) => ({ key: '2026-05', inflowPaise: 0, outflowPaise: 0, netPaise: 0, closingPaise: negative ? -100 : 100, hasOverdue: false, negative })
  it('uses the bad tone only for negative months', () => {
    expect((closing.render(month(true)) as { props: { tone?: string } }).props.tone).toBe('bad')
    expect((closing.render(month(false)) as { props: { tone?: string } }).props.tone).toBeUndefined()
  })
})

describe('forms', () => {
  it('converts rupees to paise and rejects junk', () => {
    expect(rupeesToPaise('1,00,000.50')).toBe(10000050)
    expect(rupeesToPaise('abc')).toBeNull()
    expect(rupeesToPaise('-5')).toBeNull()
  })
  const loan = { entityId: 'e', lender: ' Bank ', principal: '10,00,000', ratePercent: '9.5', months: '12', firstDueOn: '2026-05-01', note: '' }
  it('builds a loan payload with rate in basis points', () => {
    expect(buildLoanPayload(loan)).toMatchObject({ ok: true, value: { lender: 'Bank', principalPaise: 100000000, annualRateBp: 950, months: 12 } })
  })
  it('refuses a bad loan', () => {
    expect(buildLoanPayload({ ...loan, lender: ' ' }).ok).toBe(false)
    expect(buildLoanPayload({ ...loan, months: '0' }).ok).toBe(false)
    expect(buildLoanPayload({ ...loan, ratePercent: '' }).ok).toBe(false)
    expect(buildLoanPayload({ ...loan, firstDueOn: '' }).ok).toBe(false)
  })
  it('builds entries; interest only on a repayment', () => {
    const base = { loanId: 'L', amount: '1000', interest: '100', on: '2026-04-01', reference: '' }
    expect(buildEntryPayload({ ...base, kind: 'repayment' })).toMatchObject({ ok: true, value: { amountPaise: 100000, interestPaise: 10000 } })
    expect(buildEntryPayload({ ...base, kind: 'disbursement' })).toEqual({ ok: true, value: { loanId: 'L', kind: 'disbursement', amountPaise: 100000, on: '2026-04-01', reference: '' } })
    expect(buildEntryPayload({ ...base, kind: 'repayment', amount: '' }).ok).toBe(false)
  })
  it('builds a planned item', () => {
    expect(buildItemPayload({ entityId: 'e', label: 'GST', amount: '500', dueOn: '2026-05-20', note: '' })).toMatchObject({ ok: true, value: { amountPaise: 50000 } })
    expect(buildItemPayload({ entityId: 'e', label: '', amount: '500', dueOn: '2026-05-20', note: '' }).ok).toBe(false)
  })
  it('summarises a loan', () => {
    expect(loanSummary(loanBody, today)).toMatchObject({ outstandingPaise: 500000, next: { n: 2 } })
    expect(loanSummary({ id: 'x' }, today).next).toBeNull()
  })
})
