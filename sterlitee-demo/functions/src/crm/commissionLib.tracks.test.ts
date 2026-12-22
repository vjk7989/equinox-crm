import { describe, expect, it } from 'vitest'
import { accrue, sanitizeCommission, type AccrualInput } from './commissionLib'

const rules = sanitizeCommission({ rules: [
  { id: 'p', kind: 'percent', rateBp: 200 }, { id: 'r', kind: 'percent', rateBp: 175, basis: 'receipts' }, { id: 'f', kind: 'flat', flatPaise: 500000 },
  { id: 's', kind: 'slab', slabs: [{ fromCount: 1, rateBp: 150 }, { fromCount: 3, flatPaise: 900000 }] },
] }).rules

describe('ATS and ATB rates', () => {
  it('leaves rules without them exactly as before, whatever the split', () => {
    for (const rule of rules) {
      for (const value of [0, 1, 333_333_333, 2_500_000_001]) {
        for (const villaCountInFy of [1, 3]) {
          const input: AccrualInput = { rule, agreementValuePaise: value, receiptsPaise: value, tds26qbPaise: 0, villaCountInFy }
          expect(accrue({ ...input, split: { atsPaise: Math.floor(value / 3), atbPaise: Math.floor(value / 2) } })).toBe(accrue(input))
        }
      }
      expect(rule).not.toHaveProperty('atsRateBp')
    }
    expect(accrue({ rule: rules[0], agreementValuePaise: 333_333_333 })).toBe(Math.round((333_333_333 * 200) / 10000))
  })

  it('rates each track, with the main rate for the rest', () => {
    const [rule] = sanitizeCommission({ rules: [{ id: 'x', kind: 'percent', rateBp: 100, atsRateBp: 300 }] }).rules
    expect(accrue({ rule, agreementValuePaise: 1_000_000, split: { atsPaise: 500_000, atbPaise: 300_000 } })).toBe(15_000 + 3_000 + 2_000)
    expect(accrue({ rule, agreementValuePaise: 1_000_000 })).toBe(10_000)
  })

  it('accepts them on percent rules only', () => {
    expect(() => sanitizeCommission({ rules: [{ id: 'x', kind: 'flat', flatPaise: 1, atsRateBp: 100 }] })).toThrow(/percent/)
    expect(() => sanitizeCommission({ rules: [{ id: 'x', kind: 'percent', rateBp: 1, atbRateBp: 10001 }] })).toThrow(/basis points/)
  })
})
