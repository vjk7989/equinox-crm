import { describe, expect, it } from 'vitest'
import { refundQuote, type RefundPolicy } from './refundLib'

const receipts = [
  { amountPaise: 100_000 },
  { amountPaise: 50_000 },
  { amountPaise: 10_000, isTds: true },
  { amountPaise: 99_999, cancelled: true },
  { amountPaise: 7_777, reversal: true },
]
const base = { receipts, refunds: [], agreedValuePaise: 1_000_000, stageKey: 'booked' }
const q = (policy: RefundPolicy, extra = {}) => refundQuote({ ...base, policy, ...extra })

describe('refundQuote', () => {
  it('splits TDS out and ignores cancelled and reversal receipts', () => {
    const r = q({ kind: 'fixed', paise: 0 })
    expect(r).toMatchObject({ receivedPaise: 150_000, tdsPaise: 10_000, chargePaise: 0, refundablePaise: 150_000 })
  })
  it('percent of agreed value', () => {
    expect(q({ kind: 'percent', bp: 500 }).chargePaise).toBe(50_000)
    expect(q({ kind: 'percent', bp: 500 }).refundablePaise).toBe(100_000)
  })
  it('fixed and token-forfeit', () => {
    expect(q({ kind: 'fixed', paise: 20_000 }).refundablePaise).toBe(130_000)
    expect(q({ kind: 'token-forfeit', tokenPaise: 100_000 }).refundablePaise).toBe(50_000)
  })
  it('charge never exceeds received; refundable never negative', () => {
    const r = q({ kind: 'fixed', paise: 9_000_000 })
    expect(r.chargePaise).toBe(150_000)
    expect(r.refundablePaise).toBe(0)
  })
  it('by-stage picks the stage rule, throws when missing', () => {
    const policy: RefundPolicy = { kind: 'by-stage', stages: { token: { kind: 'token-forfeit', tokenPaise: 100_000 }, booked: { kind: 'percent', bp: 1000 } } }
    expect(q(policy).chargePaise).toBe(100_000)
    expect(q(policy, { stageKey: 'token' }).chargePaise).toBe(100_000)
    expect(() => q(policy, { stageKey: 'nope' })).toThrow()
  })
  it('deducts earlier refunds, ignoring cancelled ones', () => {
    const r = q({ kind: 'fixed', paise: 0 }, { refunds: [{ amountPaise: 40_000 }, { amountPaise: 9_000, cancelled: true }] })
    expect(r.refundedPaise).toBe(40_000)
    expect(r.refundablePaise).toBe(110_000)
  })
  it('rejects non-integer money', () => {
    expect(() => q({ kind: 'fixed', paise: 1.5 })).toThrow()
  })
})
