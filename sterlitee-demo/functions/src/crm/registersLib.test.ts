import { describe, expect, it } from 'vitest'
import { csvText, fyOf, fyPeriod, gstCsv, gstInput, gstOutput, quarterOf, tdsCsv, tdsPayable, tdsReceivable } from './registersLib'

const tax = (t: number) => ({ taxablePaise: t, cgst: t / 100 * 2.5, sgst: t / 100 * 2.5, igst: 0 })

describe('periods', () => {
  it('FY and quarter by IST date', () => {
    expect(fyOf('2027-03-31')).toBe('2026-27')
    expect(fyOf('2026-04-01')).toBe('2026-27')
    expect(fyOf('2099-12-31')).toBe('2099-00')
    expect([quarterOf('2026-04-01'), quarterOf('2026-06-30'), quarterOf('2026-07-01'), quarterOf('2026-12-31'), quarterOf('2027-01-01')]).toEqual(['Q1', 'Q1', 'Q2', 'Q3', 'Q4'])
    expect(fyPeriod('2026-27')).toEqual({ from: '2026-04-01', to: '2027-03-31' })
    expect(() => fyPeriod('2026')).toThrow()
  })
})
describe('gstOutput', () => {
  const receipts = [
    { id: 'r1', date: '2026-10-05', tax: tax(100_000) },
    { id: 'r2', date: '2026-10-20', cancelledOn: '2026-11-02', tax: tax(200_000) },
    { id: 'r3', date: '2026-10-21' },
  ]
  it('sums exactly with reversal negative in the reversal month', () => {
    const all = gstOutput(receipts)
    expect(all.rows).toHaveLength(3)
    expect(all.totals.taxablePaise).toBe(100_000)
    expect(all.totals.totalPaise).toBe(5_000)
    const oct = gstOutput(receipts, { from: '2026-10-01', to: '2026-10-31' })
    expect(oct.totals.totalPaise).toBe(15_000)
    const nov = gstOutput(receipts, { from: '2026-11-01', to: '2026-11-30' })
    expect(nov.rows).toHaveLength(1)
    expect(nov.totals.totalPaise).toBe(-10_000)
  })
  it('rejects non-integer paise', () => {
    expect(() => gstOutput([{ id: 'x', date: '2026-10-01', tax: { taxablePaise: 1.5, cgst: 0, sgst: 0, igst: 0 } }])).toThrow()
  })
})
describe('gstInput', () => {
  it('from bills in period', () => {
    const bills = [{ id: 'b1', date: '2026-10-05', gst: tax(100_000) }, { id: 'b2', date: '2026-12-05', gst: tax(100_000) }, { id: 'b3', date: '2026-10-06' }]
    expect(gstInput(bills, { from: '2026-10-01', to: '2026-10-31' }).totals.totalPaise).toBe(5_000)
  })
})
describe('tds', () => {
  it('payable groups by FY quarter and section', () => {
    const rows = tdsPayable(
      [{ id: 'b1', date: '2026-05-10', tdsSection: '194C', tdsPaise: 100 }, { id: 'b2', date: '2026-06-10', tdsSection: '194C', tdsPaise: 50 }, { id: 'b3', date: '2026-08-01', tdsSection: '194J', tdsPaise: 7 }],
      [{ id: 'p1', date: '2026-05-11', tdsSection: '194J', tdsPaise: 9 }, { id: 'p2', date: '2026-05-12' }],
    )
    expect(rows).toEqual([
      { fy: '2026-27', quarter: 'Q1', section: '194C', tdsPaise: 150, count: 2 },
      { fy: '2026-27', quarter: 'Q1', section: '194J', tdsPaise: 9, count: 1 },
      { fy: '2026-27', quarter: 'Q2', section: '194J', tdsPaise: 7, count: 1 },
    ])
  })
  it('receivable needs a challan', () => {
    const r = tdsReceivable([{ id: 'a', date: '2026-05-01', tdsPaise: 1000, challan: 'C1' }, { id: 'b', date: '2026-05-02', tdsPaise: 500 }])
    expect(r.totalPaise).toBe(1000)
    expect(r.rows).toHaveLength(1)
  })
})
describe('csv', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(csvText(['a', 'b'], [['x,y', 'say "hi"'], ['l1\nl2', 3]])).toBe('a,b\r\n"x,y","say ""hi"""\r\n"l1\nl2",3\r\n')
  })
  it('registers render rupees with totals', () => {
    const csv = gstCsv(gstOutput([{ id: 'r1', date: '2026-10-05', tax: tax(100_000) }]))
    expect(csv.split('\r\n')[1]).toBe('2026-10-05,r1,"1,000.00",25.00,25.00,0.00,50.00')
    expect(csv).toContain('Total,,')
    expect(tdsCsv([{ fy: '2026-27', quarter: 'Q1', section: '194C', tdsPaise: 150, count: 2 }])).toBe('FY,Quarter,Section,TDS,Entries\r\n2026-27,Q1,194C,1.50,2\r\n')
  })
})
