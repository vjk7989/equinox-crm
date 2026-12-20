// Refund quote for a cancelled booking. Pure; integer paise, basis points.

export type RefundReceipt = { amountPaise: number; isTds?: boolean; cancelled?: boolean; reversal?: boolean }
export type RefundRecord = { amountPaise: number; cancelled?: boolean }
export type DeductionRule = { kind: 'percent'; bp: number } | { kind: 'fixed'; paise: number } | { kind: 'token-forfeit'; tokenPaise: number }
// percent applies to the agreed value.
export type RefundPolicy = DeductionRule | { kind: 'by-stage'; stages: Record<string, DeductionRule> }
export type RefundQuote = { receivedPaise: number; tdsPaise: number; chargePaise: number; refundedPaise: number; refundablePaise: number }

const int = (n: unknown, what: string): number => {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw new Error(`${what} must be a non-negative integer`)
  return n
}

function chargeFor(rule: DeductionRule, agreedValuePaise: number): number {
  if (rule.kind === 'percent') return Math.floor((agreedValuePaise * int(rule.bp, 'bp') + 5000) / 10_000)
  if (rule.kind === 'fixed') return int(rule.paise, 'paise')
  return int(rule.tokenPaise, 'tokenPaise')
}

export function refundQuote(a: { receipts: RefundReceipt[]; refunds: RefundRecord[]; policy: RefundPolicy; agreedValuePaise: number; stageKey?: string }): RefundQuote {
  int(a.agreedValuePaise, 'agreedValuePaise')
  let receivedPaise = 0
  let tdsPaise = 0
  for (const r of a.receipts) {
    if (r.cancelled || r.reversal) continue
    int(r.amountPaise, 'receipt amountPaise')
    if (r.isTds) tdsPaise += r.amountPaise
    else receivedPaise += r.amountPaise
  }
  const rule = a.policy.kind === 'by-stage' ? a.policy.stages[a.stageKey ?? ''] : a.policy
  if (!rule) throw new Error(`no refund rule for stage ${a.stageKey ?? ''}`)
  const chargePaise = Math.min(receivedPaise, chargeFor(rule, a.agreedValuePaise))
  const refundedPaise = a.refunds.filter((x) => !x.cancelled).reduce((s, x) => s + int(x.amountPaise, 'refund amountPaise'), 0)
  return { receivedPaise, tdsPaise, chargePaise, refundedPaise, refundablePaise: Math.max(0, receivedPaise - chargePaise - refundedPaise) }
}
