import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../firebase', () => ({ db: {}, functions: {}, auth: {}, storage: {}, app: {} }))
const { advanceLeftOf, ageingOf, atsVsAtb, balanceOf, chargeGross, forecastRows, grossRow, previewAllocation, settingsOf, targetsOf, taxContextOf } = await import('../receivablesClient')
const { totalsOf } = await import('./CollectionsPanel')
const { sanitizeBookings } = await import('../../../functions/src/crm/bookingSettingsLib')

const bookings = sanitizeBookings(undefined)
const tax = taxContextOf(settingsOf(undefined))
// A 10 L construction row stored before GST; construction defaults to 5% added on top, land is exempt.
const atb = { id: 'b', amount: 1000000, paid: 0, due: '2026-02-01', track: 'atb', milestone: 'Slab' }
const ats = { id: 'a', amount: 1000000, paid: 0, due: '2026-01-01', track: 'ats', milestone: 'Land' }

describe('gross balance per tax mode', () => {
  it('exclusive row owes row plus GST; exempt row owes the row', () => {
    expect(balanceOf(atb, tax)).toBe(105000000)
    expect(balanceOf(ats, tax)).toBe(100000000)
  })
  it('without a tax context the balance stays taxable-only', () => expect(balanceOf(atb)).toBe(100000000))
  it('a part-paid exclusive row owes the rest plus GST', () => expect(balanceOf({ ...atb, paid: 400000 }, tax)).toBe(63000000))
  it('a fully paid row owes nothing', () => expect(balanceOf({ ...atb, paid: 1000000 }, tax)).toBe(0))
  it('forecast and totals show the gross outstanding', () => {
    expect(forecastRows([atb], [], tax)[0].balancePaise).toBe(105000000)
    const totals = totalsOf([atb, ats], tax)
    expect(totals).toEqual({ billed: 205000000, received: 0, balance: 205000000 })
    expect(grossRow({ ...atb, paid: 400000 }, tax)).toEqual({ billed: 105000000, received: 42000000, balance: 63000000 })
  })
})

describe('ageing and ATS/ATB views use the same gross figures', () => {
  const rows = [{ ...atb, due: '2026-01-01' }, { ...ats, due: '2026-01-01' }]
  it('a 10 L ATB row at 5% ages as 10.5 L; ATS stays plain', () => {
    const bucket = ageingOf(rows, bookings, '2026-01-11', tax)[0]
    expect(bucket).toMatchObject({ atb: 105000000, ats: 100000000, total: 205000000 })
  })
  it('without a tax context ageing and sides are unchanged', () => {
    expect(ageingOf(rows, bookings, '2026-01-11')[0]).toMatchObject({ atb: 100000000, total: 200000000 })
    expect(atsVsAtb([{ ...atb, paid: 4000 }])).toMatchObject({ atb: { billed: 100000000, received: 400000 } })
  })
  it('sides match balanceOf', () => {
    const sides = atsVsAtb([{ ...atb, paid: 4000 }, ats], tax)
    expect(sides.atb.billed - sides.atb.received).toBe(balanceOf({ ...atb, paid: 4000 }, tax))
    expect(sides.ats).toEqual({ billed: 100000000, received: 0 })
  })
})

describe('receipt allocation and GST preview', () => {
  it('a receipt of row plus GST clears the row and leaves no advance', () => {
    const result = previewAllocation(105000000, [atb], bookings, { tax })
    expect(result.advancePaise).toBe(0)
    expect(result.lines).toEqual([expect.objectContaining({ rowId: 'b', amountPaise: 105000000 })])
  })
  it('the remainder becomes the advance', () => {
    const result = previewAllocation(110000000, [atb], bookings, { tax })
    expect(result.advancePaise).toBe(5000000)
  })
  it('the track picker keeps money off the other track', () => {
    const result = previewAllocation(50000, [ats, atb], bookings, { track: 'atb', tax })
    expect(result.lines.map(line => line.rowId)).toEqual(['b'])
  })
  it('manual row amounts are filled first and the rest goes by order', () => {
    const { targets } = targetsOf({ b: '2,000', a: '' })
    const result = previewAllocation(500000, [ats, atb], bookings, { targets, tax })
    expect(result.lines.map(line => [line.rowId, line.amountPaise])).toEqual([['b', 200000], ['a', 300000]])
  })
  it('manual amounts above what is owed give an error and no GST', () => {
    const result = previewAllocation(200000000, [ats], bookings, { targets: [{ rowId: 'a', amountPaise: 200000000 }], tax })
    expect(result.error).toMatch(/exceeds outstanding/)
    expect(result.gst).toBeUndefined()
  })
  it('GST preview sums exactly to the cash', () => {
    for (const cash of [105000000, 1, 99, 12345, 777777, 110000000]) {
      const gst = previewAllocation(cash, [atb, ats], bookings, { tax, track: 'atb' }).gst!
      expect(gst.taxable + gst.cgst + gst.sgst + gst.igst).toBe(cash)
    }
    const whole = previewAllocation(105000000, [atb], bookings, { tax }).gst!
    expect(whole).toMatchObject({ taxable: 100000000, cgst: 2500000, sgst: 2500000 })
  })
})

describe('rupees to paise', () => {
  it('has no float errors', () => {
    expect(targetsOf({ x: '0.29' }).targets[0].amountPaise).toBe(29)
    expect(targetsOf({ x: '1,23,456.70' }).targets[0].amountPaise).toBe(12345670)
    expect(targetsOf({ x: '19.99' }).targets[0].amountPaise).toBe(1999)
  })
  it('reports a bad row instead of throwing', () => {
    expect(targetsOf({ x: '1.005', y: '-5', z: '0' }).problems).toEqual({ x: expect.any(String), y: expect.any(String), z: 'Amount must be more than 0' })
  })
})

describe('charges and advance', () => {
  it('a taxable Rs 200 charge at 18% is paid as Rs 236; an untaxed type is not grossed up', () => {
    expect(chargeGross(20000, 'Legal', tax)).toBe(23600)
    expect(chargeGross(20000, 'Registration', tax)).toBe(20000)
  })
  it('advance left reads the derived field, falls back to the advance, and is zero for cancelled receipts', () => {
    expect(advanceLeftOf({ id: 'r', status: 'active', advancePaise: 500, advanceLeftPaise: 200 })).toBe(200)
    expect(advanceLeftOf({ id: 'r', status: 'active', advancePaise: 500 })).toBe(500)
    expect(advanceLeftOf({ id: 'r', status: 'cancelled', advancePaise: 500 })).toBe(0)
    expect(advanceLeftOf({ id: 'r', status: 'active', advancePaise: 500, reversalOf: 'x' })).toBe(0)
  })
})

describe('source shape', () => {
  const dialog = readFileSync(new URL('./ReceiptDialog.tsx', import.meta.url), 'utf8')
  const panel = readFileSync(new URL('./CollectionsPanel.tsx', import.meta.url), 'utf8')
  it('uses the Segmented track picker and the three callables', () => {
    expect(dialog).toContain('<Segmented')
    expect(dialog).toMatch(/addCharge\(/)
    expect(dialog).toMatch(/applyAdvance\(/)
  })
  it('the panel offers Add charge and Apply advance and no raw toLocaleString', () => {
    expect(panel).toContain('Add charge')
    expect(panel).toContain('Apply advance')
    expect(dialog + panel).not.toContain('toLocaleString')
  })
})
