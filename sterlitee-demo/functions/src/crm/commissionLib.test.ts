import { describe, expect, it } from 'vitest'
import { DEFAULT_ELIGIBILITY, accrue, clawbackFor, eligible, netPayout, pickRule, sanitizeCommission, statementRows, type CommissionRule } from './commissionLib'

const R = (o: Partial<CommissionRule>): CommissionRule => ({ id: 'r', partnerId: '*', projectId: '*', basis: 'agreement', kind: 'percent', rateBp: 200, active: true, ...o })

describe('sanitizeCommission', () => {
  it('accepts valid rules and defaults clawback', () => {
    const s = sanitizeCommission({ rules: [{ id: 'a', kind: 'percent', rateBp: 250 }, { id: 'b', kind: 'flat', flatPaise: 5000000, partnerId: 'p1' }] })
    expect(s.rules[0]).toMatchObject({ partnerId: '*', projectId: '*', basis: 'agreement', rateBp: 250, active: true })
    expect(s.clawback).toEqual({ enabled: true, mode: 'full', rateBp: 10000 })
  })
  it('sorts slabs and rejects bad input', () => {
    const s = sanitizeCommission({ rules: [{ id: 's', kind: 'slab', slabs: [{ fromCount: 5, rateBp: 300 }, { fromCount: 1, rateBp: 200 }] }] })
    expect(s.rules[0].slabs!.map(x => x.fromCount)).toEqual([1, 5])
    expect(() => sanitizeCommission({ rules: [{ id: 'a', kind: 'percent', rateBp: 20000 }] })).toThrow()
    expect(() => sanitizeCommission({ rules: [{ id: 'a', kind: 'percent', rateBp: 1.5 }] })).toThrow()
    expect(() => sanitizeCommission({ rules: [{ id: 'a', kind: 'x' }] })).toThrow()
    expect(() => sanitizeCommission({ rules: [{ id: 'a', kind: 'flat', flatPaise: 1 }, { id: 'a', kind: 'flat', flatPaise: 1 }] })).toThrow()
    expect(() => sanitizeCommission({ rules: [{ id: 's', kind: 'slab', slabs: [{ fromCount: 1, rateBp: 1, flatPaise: 1 }] }] })).toThrow()
    expect(() => sanitizeCommission({ clawback: { mode: 'percent' } })).toThrow()
  })
  it('handles garbage', () => { expect(sanitizeCommission(null).rules).toEqual([]) })
})

describe('pickRule', () => {
  const rules = [R({ id: 'any' }), R({ id: 'proj', projectId: 'J' }), R({ id: 'part', partnerId: 'P' }), R({ id: 'both', partnerId: 'P', projectId: 'J' })]
  it('most specific wins', () => {
    expect(pickRule(rules, 'P', 'J')!.id).toBe('both')
    expect(pickRule(rules, 'P', 'K')!.id).toBe('part')
    expect(pickRule(rules, 'Q', 'J')!.id).toBe('proj')
    expect(pickRule(rules, 'Q', 'K')!.id).toBe('any')
  })
  it('skips inactive; null when none', () => {
    expect(pickRule([R({ id: 'x', active: false })], 'P', 'J')).toBeNull()
    expect(pickRule([R({ id: 'x', partnerId: 'Z' })], 'P', 'J')).toBeNull()
  })
})

describe('accrue', () => {
  it('percent of agreement, rounded once', () => {
    expect(accrue({ rule: R({ rateBp: 250 }), agreementValuePaise: 1_00_00_000_00 })).toBe(2_50_000_00)
    expect(accrue({ rule: R({ rateBp: 333 }), agreementValuePaise: 1001 })).toBe(33)
  })
  it('receipts basis includes TDS 26QB', () => {
    expect(accrue({ rule: R({ basis: 'receipts', rateBp: 200 }), agreementValuePaise: 9e9, receiptsPaise: 9_900_000, tds26qbPaise: 100_000 })).toBe(200_000)
  })
  it('flat', () => { expect(accrue({ rule: R({ kind: 'flat', flatPaise: 123400 }), agreementValuePaise: 1 })).toBe(123400) })
  it('slab by partner villa count in FY', () => {
    const rule = R({ kind: 'slab', slabs: [{ fromCount: 1, rateBp: 100 }, { fromCount: 3, rateBp: 200 }, { fromCount: 6, flatPaise: 777 }] })
    const a = (n: number) => accrue({ rule, agreementValuePaise: 10_000_00, villaCountInFy: n })
    expect([a(1), a(2), a(3), a(5), a(6), a(9)]).toEqual([10000, 10000, 20000, 20000, 777, 777])
    expect(accrue({ rule: R({ kind: 'slab', slabs: [{ fromCount: 2, rateBp: 100 }] }), agreementValuePaise: 1000, villaCountInFy: 1 })).toBe(0)
  })
})

describe('commission eligibility settings', () => {
  it('defaults to all three conditions on, for missing or garbage settings', () => {
    const on = { agreementSigned: true, kycValid: true, invoiceReceived: true }
    expect(DEFAULT_ELIGIBILITY).toEqual(on)
    for (const raw of [undefined, null, 'x', 7, [], {}, { eligibility: null }, { eligibility: 'no' }, { eligibility: [] }, { eligibility: { agreementSigned: 'maybe', kycValid: 0, invoiceReceived: null } }]) {
      expect(sanitizeCommission(raw).eligibility).toEqual(on)
    }
  })
  it('keeps a switched-off condition and ignores unknown keys', () => {
    expect(sanitizeCommission({ eligibility: { kycValid: false, other: false } }).eligibility).toEqual({ agreementSigned: true, kycValid: false, invoiceReceived: true })
  })
})

describe('eligible with admin conditions', () => {
  const none = { bookingConfirmed: true, agreementSigned: false, kycValid: false, invoiceReceived: false }
  const on = { agreementSigned: true, kycValid: true, invoiceReceived: true }
  it('explicit defaults behave exactly like no argument', () => {
    for (const i of [none, { ...none, kycValid: true }, { ...none, agreementSigned: true, kycValid: true, invoiceReceived: true }, { ...none, bookingConfirmed: false }]) {
      expect(eligible(i, on)).toEqual(eligible(i))
    }
  })
  it('each switched-off condition is no longer required', () => {
    expect(eligible(none, { ...on, agreementSigned: false })).toEqual({ status: 'accrued', missing: ['kycValid', 'invoiceReceived'] })
    expect(eligible(none, { ...on, kycValid: false })).toEqual({ status: 'accrued', missing: ['agreementSigned', 'invoiceReceived'] })
    expect(eligible(none, { ...on, invoiceReceived: false })).toEqual({ status: 'accrued', missing: ['agreementSigned', 'kycValid'] })
    expect(eligible({ ...none, agreementSigned: true, kycValid: true }, { ...on, invoiceReceived: false })).toEqual({ status: 'payable', missing: [] })
  })
  it('all off: payable once the booking is confirmed, still none before', () => {
    const off = { agreementSigned: false, kycValid: false, invoiceReceived: false }
    expect(eligible(none, off)).toEqual({ status: 'payable', missing: [] })
    expect(eligible({ ...none, bookingConfirmed: false }, off).status).toBe('none')
  })
})

describe('eligible', () => {
  const ok = { bookingConfirmed: true, agreementSigned: true, kycValid: true, invoiceReceived: true }
  it('none before booking', () => { expect(eligible({ ...ok, bookingConfirmed: false }).status).toBe('none') })
  it('accrued lists what is missing', () => {
    expect(eligible({ ...ok, kycValid: false, invoiceReceived: false })).toEqual({ status: 'accrued', missing: ['kycValid', 'invoiceReceived'] })
  })
  it('payable when all hold', () => { expect(eligible(ok)).toEqual({ status: 'payable', missing: [] }) })
})

describe('clawback and payout', () => {
  it('full clawback of paid, cancels unpaid', () => {
    expect(clawbackFor({ accruedPaise: 1000, paidPaise: 400, policy: { enabled: true, mode: 'full', rateBp: 10000 } })).toEqual({ clawbackPaise: 400, cancelledAccrualPaise: 600 })
  })
  it('percent and disabled', () => {
    expect(clawbackFor({ accruedPaise: 1000, paidPaise: 400, policy: { enabled: true, mode: 'percent', rateBp: 5000 } }).clawbackPaise).toBe(200)
    expect(clawbackFor({ accruedPaise: 1000, paidPaise: 400, policy: { enabled: false, mode: 'full', rateBp: 10000 } }).clawbackPaise).toBe(0)
  })
  it('deducted from next payout, remainder carried', () => {
    expect(netPayout(1000, 300)).toEqual({ grossPaise: 1000, clawbackAppliedPaise: 300, netPaise: 700, clawbackCarriedPaise: 0 })
    expect(netPayout(200, 300)).toEqual({ grossPaise: 200, clawbackAppliedPaise: 200, netPaise: 0, clawbackCarriedPaise: 100 })
  })
})

describe('statementRows', () => {
  it('running balance, date order', () => {
    const rows = statementRows([
      { id: '3', date: '2026-03-01', kind: 'clawback', amountPaise: 100 },
      { id: '1', date: '2026-01-01', kind: 'accrual', amountPaise: 1000 },
      { id: '2', date: '2026-02-01', kind: 'payout', amountPaise: 600 },
    ])
    expect(rows.map(r => r.balancePaise)).toEqual([1000, 400, 300])
    expect(rows[1]).toMatchObject({ debitPaise: 600, creditPaise: 0 })
  })
})
