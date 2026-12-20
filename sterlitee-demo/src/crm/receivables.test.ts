import { describe, expect, it } from 'vitest'
import { receiptProblems } from './booking/ReceiptDialog'
import { atsVsAtb, forecastRows, ageingOf, receiptLabel, receiptsCsv, previewAllocation } from './receivablesClient'
import { sanitizeBookings } from '../../functions/src/crm/bookingSettingsLib'

const bookings = sanitizeBookings(undefined)
const pay = (id: string, extra: Record<string, unknown> = {}) => ({ id, amount: 1000, paid: 0, due: '2026-01-01', ...extra })

describe('receipt form', () => {
  it('asks for a challan number on TDS', () => {
    expect(receiptProblems({ amount: '100', mode: 'TDS (26QB)', reference: '', receivedOn: '2026-01-01' }, '2026-02-01').reference).toMatch(/challan/)
    expect(receiptProblems({ amount: '100', mode: 'TDS (26QB)', reference: 'CH1', receivedOn: '2026-01-01' }, '2026-02-01')).toEqual({})
  })
  it('refuses bad amount and future date', () => {
    const problems = receiptProblems({ amount: 'x', mode: 'NEFT', reference: '', receivedOn: '2026-03-01' }, '2026-02-01')
    expect(Object.keys(problems).sort()).toEqual(['amount', 'receivedOn'])
  })
})
describe('receivables helpers', () => {
  it('labels opening receipts', () => expect(receiptLabel({ id: 'r', number: 'OPEN-1', opening: true })).toContain('Opening balance'))
  it('previews allocation oldest first with advance', () => {
    const result = previewAllocation(150000, [pay('a'), pay('b', { due: '2026-02-01' })], bookings)
    expect(result.allocations.map(item => item.amountPaise)).toEqual([100000, 50000])
    expect(previewAllocation(300000, [pay('a')], bookings).advancePaise).toBe(200000)
  })
  it('splits ATS and ATB', () => {
    const sides = atsVsAtb([pay('a', { track: 'atb', paid: 400 }), pay('b')])
    expect(sides.atb).toEqual({ billed: 100000, received: 40000 })
    expect(sides.ats.billed).toBe(100000)
  })
  it('ages overdue rows and marks uncertified forecast rows', () => {
    expect(ageingOf([pay('a')], bookings, '2026-01-11')[0].total).toBe(100000)
    const rows = forecastRows([pay('a', { needsCertification: true, projectId: 'p', rowKey: 'k' })], [])
    expect(rows[0].certified).toBe(false)
  })
  it('exports a CSV with the opening label', () => {
    expect(receiptsCsv([{ id: 'r', number: 'OPEN-1', opening: true, amountPaise: 12345, status: 'active' }])).toContain('Opening balance,')
  })
})
