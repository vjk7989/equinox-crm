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

// A stage key such as 'constructor' must not find an inherited property.
const ownRule = (stages: Record<string, DeductionRule>, key: string): DeductionRule | undefined => (Object.prototype.hasOwnProperty.call(stages, key) ? stages[key] : undefined)

// The admin's refund settings as a policy. A by-stage chargeBp is a share of the amount received, but 'percent' means a share of the
// agreed value, so each stage becomes a fixed charge worked out from receivedPaise (the quote's own received amount, without TDS).
export function refundPolicyOf(settings: { kind: string; value: number; byStage: { stageKey: string; chargeBp: number }[] }, receivedPaise: number): RefundPolicy {
  if (settings.kind === 'percent') return { kind: 'percent', bp: settings.value }
  if (settings.kind === 'fixed') return { kind: 'fixed', paise: settings.value }
  if (settings.kind === 'token-forfeit') return { kind: 'token-forfeit', tokenPaise: settings.value }
  const stages: Record<string, DeductionRule> = {}
  for (const stage of settings.byStage) stages[stage.stageKey] = { kind: 'fixed', paise: Math.floor((int(receivedPaise, 'receivedPaise') * int(stage.chargeBp, 'chargeBp') + 5000) / 10_000) }
  return { kind: 'by-stage', stages }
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
  const rule = a.policy.kind === 'by-stage' ? ownRule(a.policy.stages, a.stageKey ?? '') : a.policy
  if (!rule) throw new Error(`no refund rule for stage ${a.stageKey ?? ''}`)
  const chargePaise = Math.min(receivedPaise, chargeFor(rule, a.agreedValuePaise))
  const refundedPaise = a.refunds.filter((x) => !x.cancelled).reduce((s, x) => s + int(x.amountPaise, 'refund amountPaise'), 0)
  return { receivedPaise, tdsPaise, chargePaise, refundedPaise, refundablePaise: Math.max(0, receivedPaise - chargePaise - refundedPaise) }
}
