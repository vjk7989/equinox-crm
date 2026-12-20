import { describe, expect, it } from 'vitest'
import { accrue, clawbackFor, eligible, netPayout, pickRule, sanitizeCommission, statementRows, type ClawbackPolicy, type CommissionRule } from './commissionLib'

const R = (o: Partial<CommissionRule>): CommissionRule => ({ id: 'r', partnerId: '*', projectId: '*', basis: 'agreement', kind: 'percent', rateBp: 200, active: true, ...o })
const FULL: ClawbackPolicy = { enabled: true, mode: 'full', rateBp: 10000 }

// Either rejects the input or returns a result that keeps the payout invariants.
const payoutSafe = (payable: number, open: number) => {
  let r: ReturnType<typeof netPayout>
  try { r = netPayout(payable, open) } catch { return }
  expect(r.clawbackAppliedPaise).toBeGreaterThanOrEqual(0)
  expect(r.netPaise).toBeGreaterThanOrEqual(0)
  expect(r.netPaise).toBeLessThanOrEqual(Math.max(0, r.grossPaise))
  expect(r.clawbackCarriedPaise).toBeGreaterThanOrEqual(0)
  expect(Number.isInteger(r.netPaise) && Number.isInteger(r.clawbackAppliedPaise)).toBe(true)
}

describe('sanitizeCommission edges', () => {
  it('rate boundaries: 0 and 10000 accepted, -1 and 10001 rejected', () => {
    expect(sanitizeCommission({ rules: [{ id: 'a', kind: 'percent', rateBp: 0 }] }).rules[0].rateBp).toBe(0)
    expect(sanitizeCommission({ rules: [{ id: 'a', kind: 'percent', rateBp: 10000 }] }).rules[0].rateBp).toBe(10000)
    expect(() => sanitizeCommission({ rules: [{ id: 'a', kind: 'percent', rateBp: -1 }] })).toThrow()
    expect(() => sanitizeCommission({ rules: [{ id: 'a', kind: 'percent', rateBp: 10001 }] })).toThrow()
  })
  it('missing, string, NaN and Infinity rates are rejected, never coerced', () => {
    for (const rateBp of [undefined, null, '200', NaN, Infinity]) {
      expect(() => sanitizeCommission({ rules: [{ id: 'a', kind: 'percent', rateBp }] })).toThrow()
    }
  })
  it('flat: zero accepted, negative and fractional paise rejected', () => {
    expect(sanitizeCommission({ rules: [{ id: 'a', kind: 'flat', flatPaise: 0 }] }).rules[0].flatPaise).toBe(0)
    expect(() => sanitizeCommission({ rules: [{ id: 'a', kind: 'flat', flatPaise: -100 }] })).toThrow()
    expect(() => sanitizeCommission({ rules: [{ id: 'a', kind: 'flat', flatPaise: 10.5 }] })).toThrow()
  })
  it('slab fromCount 1 accepted, 0 and fractional rejected; empty slabs rejected; duplicate fromCount rejected', () => {
    expect(sanitizeCommission({ rules: [{ id: 's', kind: 'slab', slabs: [{ fromCount: 1, rateBp: 100 }] }] }).rules[0].slabs).toEqual([{ fromCount: 1, rateBp: 100 }])
    expect(() => sanitizeCommission({ rules: [{ id: 's', kind: 'slab', slabs: [{ fromCount: 0, rateBp: 100 }] }] })).toThrow()
    expect(() => sanitizeCommission({ rules: [{ id: 's', kind: 'slab', slabs: [{ fromCount: 1.5, rateBp: 100 }] }] })).toThrow()
    expect(() => sanitizeCommission({ rules: [{ id: 's', kind: 'slab', slabs: [] }] })).toThrow()
    expect(() => sanitizeCommission({ rules: [{ id: 's', kind: 'slab' }] })).toThrow()
    expect(() => sanitizeCommission({ rules: [{ id: 's', kind: 'slab', slabs: [{ fromCount: 3, rateBp: 1 }, { fromCount: 3, flatPaise: 1 }] }] })).toThrow()
    expect(() => sanitizeCommission({ rules: [{ id: 's', kind: 'slab', slabs: [{ fromCount: 1 }] }] })).toThrow()
  })
  it('blank partner/project become wildcard; blank id is rejected; inactive kept', () => {
    const s = sanitizeCommission({ rules: [{ id: ' a ', kind: 'percent', rateBp: 1, partnerId: '  ', projectId: '', active: false }] })
    expect(s.rules[0]).toMatchObject({ id: 'a', partnerId: '*', projectId: '*', active: false })
    expect(() => sanitizeCommission({ rules: [{ id: '   ', kind: 'percent', rateBp: 1 }] })).toThrow()
  })
  it('ids that collide after trimming are duplicates', () => {
    expect(() => sanitizeCommission({ rules: [{ id: 'a', kind: 'flat', flatPaise: 1 }, { id: ' a', kind: 'flat', flatPaise: 1 }] })).toThrow()
  })
  it('clawback: full ignores rateBp, percent bounds enforced, disabled kept', () => {
    expect(sanitizeCommission({ clawback: { mode: 'full', rateBp: 99999 } }).clawback).toEqual({ enabled: true, mode: 'full', rateBp: 10000 })
    expect(sanitizeCommission({ clawback: { mode: 'percent', rateBp: 0 } }).clawback.rateBp).toBe(0)
    expect(() => sanitizeCommission({ clawback: { mode: 'percent', rateBp: 10001 } })).toThrow()
    expect(sanitizeCommission({ clawback: { enabled: false } }).clawback.enabled).toBe(false)
  })
  it('garbage shapes give empty rules', () => {
    for (const raw of [undefined, 42, 'x', [], { rules: 'nope' }]) expect(sanitizeCommission(raw).rules).toEqual([])
  })
})

describe('pickRule specificity', () => {
  it('ties at the same specificity go to the first listed', () => {
    expect(pickRule([R({ id: 'p1', partnerId: 'P' }), R({ id: 'p2', partnerId: 'P' })], 'P', 'J')!.id).toBe('p1')
    expect(pickRule([R({ id: 'a1' }), R({ id: 'a2' })], 'P', 'J')!.id).toBe('a1')
    expect(pickRule([R({ id: 'b1', partnerId: 'P', projectId: 'J' }), R({ id: 'b2', partnerId: 'P', projectId: 'J' })], 'P', 'J')!.id).toBe('b1')
  })
  it('order does not matter across specificity levels', () => {
    const rules = [R({ id: 'both', partnerId: 'P', projectId: 'J' }), R({ id: 'part', partnerId: 'P' }), R({ id: 'proj', projectId: 'J' }), R({ id: 'any' })]
    expect(pickRule(rules, 'P', 'J')!.id).toBe('both')
    expect(pickRule([...rules].reverse(), 'P', 'J')!.id).toBe('both')
  })
  it('partner-only beats project-only', () => {
    expect(pickRule([R({ id: 'proj', projectId: 'J' }), R({ id: 'part', partnerId: 'P' })], 'P', 'J')!.id).toBe('part')
  })
  it('inactive more-specific rule falls back to the next level', () => {
    expect(pickRule([R({ id: 'both', partnerId: 'P', projectId: 'J', active: false }), R({ id: 'any' })], 'P', 'J')!.id).toBe('any')
  })
  it('empty rule list returns null', () => { expect(pickRule([], 'P', 'J')).toBeNull() })
})

describe('accrue edges', () => {
  it('default 2% of agreement value', () => {
    expect(accrue({ rule: R({}), agreementValuePaise: 75_00_000_00 })).toBe(1_50_000_00)
  })
  it('rounds half up once, not per step', () => {
    expect(accrue({ rule: R({ rateBp: 100 }), agreementValuePaise: 50 })).toBe(1) // 0.5
    expect(accrue({ rule: R({ rateBp: 100 }), agreementValuePaise: 49 })).toBe(0) // 0.49
    expect(accrue({ rule: R({ rateBp: 1 }), agreementValuePaise: 15000 })).toBe(2) // 1.5
    expect(accrue({ rule: R({ rateBp: 333 }), agreementValuePaise: 1_23_45_678_91 })).toBe(Math.round(1_23_45_678_91 * 333 / 10000))
  })
  it('zero base and zero rate give zero', () => {
    expect(accrue({ rule: R({}), agreementValuePaise: 0 })).toBe(0)
    expect(accrue({ rule: R({ rateBp: 0 }), agreementValuePaise: 1_00_000 })).toBe(0)
  })
  it('negative or fractional agreement value is rejected', () => {
    expect(() => accrue({ rule: R({}), agreementValuePaise: -1 })).toThrow()
    expect(() => accrue({ rule: R({}), agreementValuePaise: 100.5 })).toThrow()
    expect(() => accrue({ rule: R({}), agreementValuePaise: NaN })).toThrow()
  })
  it('receipts basis: missing receipts count as zero; TDS alone counts; negative sum rejected', () => {
    const rule = R({ basis: 'receipts', rateBp: 1000 })
    expect(accrue({ rule, agreementValuePaise: 1e9 })).toBe(0)
    expect(accrue({ rule, agreementValuePaise: 1e9, tds26qbPaise: 1000 })).toBe(100)
    expect(() => accrue({ rule, agreementValuePaise: 1e9, receiptsPaise: 100, tds26qbPaise: -200 })).toThrow()
  })
  it('receipts basis ignores the agreement value entirely', () => {
    expect(accrue({ rule: R({ basis: 'receipts' }), agreementValuePaise: -5, receiptsPaise: 10000 })).toBe(200)
  })
  it('slab boundaries on both sides of each fromCount', () => {
    const rule = R({ kind: 'slab', slabs: [{ fromCount: 1, rateBp: 100 }, { fromCount: 5, rateBp: 150 }, { fromCount: 10, rateBp: 200 }] })
    const a = (n: number) => accrue({ rule, agreementValuePaise: 1_000_000, villaCountInFy: n })
    expect([a(4), a(5), a(9), a(10), a(1000)]).toEqual([10000, 15000, 15000, 20000, 20000])
  })
  it('slab count defaults to 1 when not given', () => {
    const rule = R({ kind: 'slab', slabs: [{ fromCount: 1, rateBp: 100 }, { fromCount: 2, rateBp: 900 }] })
    expect(accrue({ rule, agreementValuePaise: 10000 })).toBe(100)
  })
  it('slab works on the sanitized (sorted) output even when entered out of order', () => {
    const s = sanitizeCommission({ rules: [{ id: 's', kind: 'slab', slabs: [{ fromCount: 10, rateBp: 300 }, { fromCount: 1, rateBp: 100 }, { fromCount: 5, flatPaise: 4242 }] }] })
    const a = (n: number) => accrue({ rule: s.rules[0], agreementValuePaise: 100_000, villaCountInFy: n })
    expect([a(1), a(4), a(5), a(9), a(10)]).toEqual([1000, 1000, 4242, 4242, 3000])
  })
})

describe('eligible edges', () => {
  it('nothing done: none, only bookingConfirmed reported', () => {
    expect(eligible({ bookingConfirmed: false, agreementSigned: false, kycValid: false, invoiceReceived: false })).toEqual({ status: 'none', missing: ['bookingConfirmed'] })
  })
  it('accrues at booking confirmed even if every payable condition is missing', () => {
    expect(eligible({ bookingConfirmed: true, agreementSigned: false, kycValid: false, invoiceReceived: false })).toEqual({ status: 'accrued', missing: ['agreementSigned', 'kycValid', 'invoiceReceived'] })
  })
  it('each payable condition alone blocks payable', () => {
    const ok = { bookingConfirmed: true, agreementSigned: true, kycValid: true, invoiceReceived: true }
    for (const k of ['agreementSigned', 'kycValid', 'invoiceReceived'] as const) {
      expect(eligible({ ...ok, [k]: false })).toEqual({ status: 'accrued', missing: [k] })
    }
  })
  it('agreement, KYC and invoice without a confirmed booking is still none', () => {
    expect(eligible({ bookingConfirmed: false, agreementSigned: true, kycValid: true, invoiceReceived: true }).status).toBe('none')
  })
})

describe('clawbackFor edges', () => {
  it('nothing paid: no clawback, whole accrual cancelled', () => {
    expect(clawbackFor({ accruedPaise: 1000, paidPaise: 0, policy: FULL })).toEqual({ clawbackPaise: 0, cancelledAccrualPaise: 1000 })
  })
  it('fully paid: full clawback, nothing to cancel', () => {
    expect(clawbackFor({ accruedPaise: 1000, paidPaise: 1000, policy: FULL })).toEqual({ clawbackPaise: 1000, cancelledAccrualPaise: 0 })
  })
  it('overpaid (paid > accrued) never cancels a negative amount', () => {
    const r = clawbackFor({ accruedPaise: 1000, paidPaise: 1500, policy: FULL })
    expect(r.cancelledAccrualPaise).toBe(0)
    expect(r.clawbackPaise).toBe(1500)
  })
  it('percent clawback rounds to whole paise and is capped at paid', () => {
    expect(clawbackFor({ accruedPaise: 10, paidPaise: 3, policy: { enabled: true, mode: 'percent', rateBp: 5000 } }).clawbackPaise).toBe(2)
    expect(clawbackFor({ accruedPaise: 10, paidPaise: 3, policy: { enabled: true, mode: 'percent', rateBp: 0 } }).clawbackPaise).toBe(0)
    expect(clawbackFor({ accruedPaise: 10, paidPaise: 3, policy: { enabled: true, mode: 'percent', rateBp: 10000 } }).clawbackPaise).toBe(3)
  })
  it('disabled policy still cancels the unpaid part', () => {
    expect(clawbackFor({ accruedPaise: 1000, paidPaise: 300, policy: { ...FULL, enabled: false } })).toEqual({ clawbackPaise: 0, cancelledAccrualPaise: 700 })
  })
})

describe('netPayout edges (clawback deducted from next payout)', () => {
  it('clawback larger than the payout: net zero, rest carried', () => {
    expect(netPayout(500, 2000)).toEqual({ grossPaise: 500, clawbackAppliedPaise: 500, netPaise: 0, clawbackCarriedPaise: 1500 })
  })
  it('clawback exactly equal to the payout', () => {
    expect(netPayout(700, 700)).toEqual({ grossPaise: 700, clawbackAppliedPaise: 700, netPaise: 0, clawbackCarriedPaise: 0 })
  })
  it('zero payable carries the whole clawback; zero clawback pays in full', () => {
    expect(netPayout(0, 300)).toEqual({ grossPaise: 0, clawbackAppliedPaise: 0, netPaise: 0, clawbackCarriedPaise: 300 })
    expect(netPayout(300, 0)).toEqual({ grossPaise: 300, clawbackAppliedPaise: 0, netPaise: 300, clawbackCarriedPaise: 0 })
  })
  it('carry-forward across successive payouts recovers exactly the clawback', () => {
    let open = 2500, recovered = 0, paid = 0
    for (const payable of [1000, 0, 800, 2000]) {
      const r = netPayout(payable, open)
      recovered += r.clawbackAppliedPaise; paid += r.netPaise; open = r.clawbackCarriedPaise
    }
    expect(recovered).toBe(2500)
    expect(open).toBe(0)
    expect(paid).toBe(3800 - 2500)
  })
  it('applied + carried = open clawback; net + applied = gross', () => {
    for (const [p, c] of [[0, 0], [1, 1], [1000, 999], [999, 1000], [123456, 7]]) {
      const r = netPayout(p, c)
      expect(r.clawbackAppliedPaise + r.clawbackCarriedPaise).toBe(c)
      expect(r.netPaise + r.clawbackAppliedPaise).toBe(r.grossPaise)
    }
  })
  it('negative open clawback must not raise the payout above payable', () => { payoutSafe(1000, -300) })
  it('negative payable must not grow the carried clawback or apply a negative amount', () => { payoutSafe(-100, 300) })
  it('fractional paise are rejected or kept integral', () => { payoutSafe(100.5, 0.25) })
})

describe('statementRows edges', () => {
  it('empty statement', () => { expect(statementRows([])).toEqual([]) })
  it('same date sorts by id; input not mutated', () => {
    const input = [
      { id: 'b', date: '2027-03-31', kind: 'payout' as const, amountPaise: 300 },
      { id: 'a', date: '2027-03-31', kind: 'accrual' as const, amountPaise: 1000 },
    ]
    const rows = statementRows(input)
    expect(rows.map(r => r.id)).toEqual(['a', 'b'])
    expect(input[0].id).toBe('b')
  })
  it('FY rollover: 31 Mar before 1 Apr', () => {
    const rows = statementRows([
      { id: '1', date: '2027-04-01', kind: 'payout', amountPaise: 100 },
      { id: '2', date: '2027-03-31', kind: 'accrual', amountPaise: 100 },
    ])
    expect(rows.map(r => r.date)).toEqual(['2027-03-31', '2027-04-01'])
    expect(rows.map(r => r.balancePaise)).toEqual([100, 0])
  })
  it('clawback larger than owed takes the balance negative (partner owes); reversal credits it back', () => {
    const rows = statementRows([
      { id: '1', date: '2027-01-01', kind: 'accrual', amountPaise: 1000 },
      { id: '2', date: '2027-01-02', kind: 'payout', amountPaise: 1000 },
      { id: '3', date: '2027-01-03', kind: 'clawback', amountPaise: 1000 },
      { id: '4', date: '2027-01-04', kind: 'reversal', amountPaise: 1000 },
    ])
    expect(rows.map(r => r.balancePaise)).toEqual([1000, 0, -1000, 0])
    expect(rows[2]).toMatchObject({ debitPaise: 1000, creditPaise: 0 })
    expect(rows[3]).toMatchObject({ debitPaise: 0, creditPaise: 1000 })
  })
  it('final balance = credits - debits', () => {
    const rows = statementRows([
      { id: '1', date: '2027-01-01', kind: 'accrual', amountPaise: 12345 },
      { id: '2', date: '2027-02-01', kind: 'payout', amountPaise: 2345 },
      { id: '3', date: '2027-02-01', kind: 'accrual', amountPaise: 1 },
      { id: '4', date: '2027-02-02', kind: 'clawback', amountPaise: 999 },
    ])
    const c = rows.reduce((a, r) => a + r.creditPaise, 0), d = rows.reduce((a, r) => a + r.debitPaise, 0)
    expect(rows[rows.length - 1].balancePaise).toBe(c - d)
  })
})
