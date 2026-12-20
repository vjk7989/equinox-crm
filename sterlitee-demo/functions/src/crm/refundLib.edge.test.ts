import { describe, expect, it } from 'vitest'
import { refundQuote, type DeductionRule, type RefundPolicy } from './refundLib'

const pct = (bp: number): DeductionRule => ({ kind: 'percent', bp })

describe('refundQuote edges', () => {
  it('cancelled and reversal receipts are ignored', () => {
    const q = refundQuote({ receipts: [{ amountPaise: 100_000 }, { amountPaise: 50_000, cancelled: true }, { amountPaise: 20_000, reversal: true }], refunds: [], policy: pct(0), agreedValuePaise: 1_000_000 })
    expect(q.receivedPaise).toBe(100_000)
    expect(q.refundablePaise).toBe(100_000)
  })
  it('26QB TDS receipts are excluded from received and never refunded', () => {
    const q = refundQuote({ receipts: [{ amountPaise: 99_000 }, { amountPaise: 1_000, isTds: true }], refunds: [], policy: pct(0), agreedValuePaise: 100_000 })
    expect(q).toEqual({ receivedPaise: 99_000, tdsPaise: 1_000, chargePaise: 0, refundedPaise: 0, refundablePaise: 99_000 })
  })
  it('only TDS received: nothing refundable', () => {
    const q = refundQuote({ receipts: [{ amountPaise: 1_000, isTds: true }], refunds: [], policy: pct(0), agreedValuePaise: 100_000 })
    expect(q.refundablePaise).toBe(0)
    expect(q.chargePaise).toBe(0)
  })
  it('cancelled TDS receipt is not counted as TDS', () => {
    const q = refundQuote({ receipts: [{ amountPaise: 1_000, isTds: true, cancelled: true }], refunds: [], policy: pct(0), agreedValuePaise: 1 })
    expect(q.tdsPaise).toBe(0)
  })
  it('earlier refunds deducted; cancelled refunds not', () => {
    const q = refundQuote({ receipts: [{ amountPaise: 100_000 }], refunds: [{ amountPaise: 30_000 }, { amountPaise: 10_000, cancelled: true }], policy: { kind: 'fixed', paise: 5_000 }, agreedValuePaise: 1_000_000 })
    expect(q.refundedPaise).toBe(30_000)
    expect(q.refundablePaise).toBe(65_000)
  })
  it('earlier refunds already exhaust the balance: refundable clamps at 0', () => {
    const q = refundQuote({ receipts: [{ amountPaise: 100_000 }], refunds: [{ amountPaise: 99_000 }], policy: { kind: 'fixed', paise: 5_000 }, agreedValuePaise: 1_000_000 })
    expect(q.refundablePaise).toBe(0)
  })
  it('charge greater than received is capped at received', () => {
    const q = refundQuote({ receipts: [{ amountPaise: 10_000 }], refunds: [], policy: { kind: 'token-forfeit', tokenPaise: 50_000 }, agreedValuePaise: 1_000_000 })
    expect(q.chargePaise).toBe(10_000)
    expect(q.refundablePaise).toBe(0)
  })
  it('charge exactly equals received: refundable 0; one paise less: refundable 1', () => {
    const base = { receipts: [{ amountPaise: 10_000 }], refunds: [], agreedValuePaise: 1 }
    expect(refundQuote({ ...base, policy: { kind: 'fixed', paise: 10_000 } }).refundablePaise).toBe(0)
    expect(refundQuote({ ...base, policy: { kind: 'fixed', paise: 9_999 } }).refundablePaise).toBe(1)
  })
  it('percent of agreed value rounds half-up', () => {
    const base = { receipts: [{ amountPaise: 1_000_000 }], refunds: [], policy: pct(1) }
    expect(refundQuote({ ...base, agreedValuePaise: 5_000 }).chargePaise).toBe(1) // 0.5 -> 1
    expect(refundQuote({ ...base, agreedValuePaise: 4_999 }).chargePaise).toBe(0)
  })
  it('by-stage: picks the stage rule', () => {
    const policy: RefundPolicy = { kind: 'by-stage', stages: { booked: pct(100), agreement: { kind: 'fixed', paise: 7_000 } } }
    const q = refundQuote({ receipts: [{ amountPaise: 100_000 }], refunds: [], policy, agreedValuePaise: 1_000_000, stageKey: 'agreement' })
    expect(q.chargePaise).toBe(7_000)
  })
  it('by-stage: missing or unknown stage throws', () => {
    const policy: RefundPolicy = { kind: 'by-stage', stages: { booked: pct(100) } }
    expect(() => refundQuote({ receipts: [], refunds: [], policy, agreedValuePaise: 1 })).toThrow(/no refund rule/)
    expect(() => refundQuote({ receipts: [], refunds: [], policy, agreedValuePaise: 1, stageKey: 'registry' })).toThrow(/no refund rule/)
  })
  it('by-stage: inherited Object keys are not rules', () => {
    const policy: RefundPolicy = { kind: 'by-stage', stages: { booked: pct(100) } }
    expect(() => refundQuote({ receipts: [{ amountPaise: 1 }], refunds: [], policy, agreedValuePaise: 1, stageKey: 'toString' })).toThrow()
  })
  it('no receipts at all: zeros', () => {
    expect(refundQuote({ receipts: [], refunds: [], policy: pct(1000), agreedValuePaise: 1_000_000 })).toEqual({ receivedPaise: 0, tdsPaise: 0, chargePaise: 0, refundedPaise: 0, refundablePaise: 0 })
  })
  it('negative / fractional amounts throw', () => {
    expect(() => refundQuote({ receipts: [{ amountPaise: -1 }], refunds: [], policy: pct(0), agreedValuePaise: 1 })).toThrow()
    expect(() => refundQuote({ receipts: [{ amountPaise: 1.5 }], refunds: [], policy: pct(0), agreedValuePaise: 1 })).toThrow()
    expect(() => refundQuote({ receipts: [], refunds: [{ amountPaise: -1 }], policy: pct(0), agreedValuePaise: 1 })).toThrow()
    expect(() => refundQuote({ receipts: [], refunds: [], policy: pct(-1), agreedValuePaise: 1 })).toThrow()
    expect(() => refundQuote({ receipts: [], refunds: [], policy: pct(0), agreedValuePaise: -1 })).toThrow()
  })
})
