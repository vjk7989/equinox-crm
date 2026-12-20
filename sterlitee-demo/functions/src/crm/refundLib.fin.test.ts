import { describe, expect, it } from 'vitest'
import { refundPolicyOf, refundQuote } from './refundLib'

describe('refundPolicyOf', () => {
  const byStage = [{ stageKey: 'booked', chargeBp: 1000 }, { stageKey: 'agreement', chargeBp: 2500 }]
  it('turns a share of the amount received into a fixed charge per stage', () => {
    const policy = refundPolicyOf({ kind: 'by-stage', value: 0, byStage }, 1_000_001)
    expect(policy).toEqual({ kind: 'by-stage', stages: { booked: { kind: 'fixed', paise: 100_000 }, agreement: { kind: 'fixed', paise: 250_000 } } })
    const quote = refundQuote({ receipts: [{ amountPaise: 1_000_001 }], refunds: [], policy, agreedValuePaise: 9_000_000, stageKey: 'agreement' })
    expect(quote).toMatchObject({ chargePaise: 250_000, refundablePaise: 750_001 })
  })
  it('maps the other kinds one to one', () => {
    expect(refundPolicyOf({ kind: 'percent', value: 500, byStage: [] }, 0)).toEqual({ kind: 'percent', bp: 500 })
    expect(refundPolicyOf({ kind: 'fixed', value: 7, byStage: [] }, 0)).toEqual({ kind: 'fixed', paise: 7 })
    expect(refundPolicyOf({ kind: 'token-forfeit', value: 9, byStage: [] }, 0)).toEqual({ kind: 'token-forfeit', tokenPaise: 9 })
  })
})

describe('stage lookup', () => {
  const policy = refundPolicyOf({ kind: 'by-stage', value: 0, byStage: [{ stageKey: 'booked', chargeBp: 0 }] }, 100)
  const quote = (stageKey: string) => refundQuote({ receipts: [{ amountPaise: 100 }], refunds: [], policy, agreedValuePaise: 100, stageKey })
  it('finds only own keys', () => {
    expect(quote('booked').chargePaise).toBe(0)
    for (const key of ['constructor', '__proto__', 'toString', 'hasOwnProperty', '']) expect(() => quote(key)).toThrow('no refund rule')
  })
})
