// Channel partner commission. Pure; integer paise; rates in basis points; dates IST (YYYY-MM-DD).

export type CommissionKind = 'percent' | 'flat' | 'slab'
export type CommissionBasis = 'agreement' | 'receipts'
export interface CommissionSlab { fromCount: number; rateBp?: number; flatPaise?: number }
export interface CommissionRule {
  id: string
  partnerId: string // '*' = any partner
  projectId: string // '*' = any project
  basis: CommissionBasis
  kind: CommissionKind
  rateBp?: number
  atsRateBp?: number // percent rules only; the land and construction parts, rateBp for the rest
  atbRateBp?: number
  flatPaise?: number
  slabs?: CommissionSlab[]
  active: boolean
}
export interface ClawbackPolicy { enabled: boolean; mode: 'full' | 'percent'; rateBp: number }
export interface EligibilityConditions { agreementSigned: boolean; kycValid: boolean; invoiceReceived: boolean }
export const DEFAULT_ELIGIBILITY: EligibilityConditions = { agreementSigned: true, kycValid: true, invoiceReceived: true }
export interface CommissionSettings { rules: CommissionRule[]; clawback: ClawbackPolicy; eligibility: EligibilityConditions }

const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n)
const bp = (n: unknown, what: string): number => {
  if (!isInt(n) || n < 0 || n > 10000) throw new Error(`${what} must be integer basis points 0-10000`)
  return n
}
const paise = (n: unknown, what: string): number => {
  if (!isInt(n) || n < 0) throw new Error(`${what} must be non-negative integer paise`)
  return n
}

/** Validates admin input. Throws on the first bad rule; never guesses. No default rule: nothing accrues until admin sets a rate. */
export function sanitizeCommission(raw: unknown): CommissionSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const rawRules = Array.isArray(o.rules) ? o.rules : []
  const seen = new Set<string>()
  const rules = rawRules.map((r, i): CommissionRule => {
    const x = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>
    const id = String(x.id ?? `rule${i + 1}`).trim()
    if (!id || seen.has(id)) throw new Error(`Rule ${i + 1}: id missing or duplicate`)
    seen.add(id)
    const kind = x.kind
    if (kind !== 'percent' && kind !== 'flat' && kind !== 'slab') throw new Error(`Rule ${id}: kind must be percent, flat or slab`)
    const basis: CommissionBasis = x.basis === 'receipts' ? 'receipts' : 'agreement'
    const rule: CommissionRule = {
      id, kind, basis,
      partnerId: String(x.partnerId ?? '*').trim() || '*',
      projectId: String(x.projectId ?? '*').trim() || '*',
      active: x.active !== false,
    }
    if (kind === 'percent') rule.rateBp = bp(x.rateBp, `Rule ${id} rateBp`)
    for (const key of ['atsRateBp', 'atbRateBp'] as const) {
      if (x[key] === undefined || x[key] === null) continue
      if (kind !== 'percent') throw new Error(`Rule ${id}: ${key} is only for percent rules`)
      rule[key] = bp(x[key], `Rule ${id} ${key}`)
    }
    if (kind === 'flat') rule.flatPaise = paise(x.flatPaise, `Rule ${id} flatPaise`)
    if (kind === 'slab') {
      const slabs = Array.isArray(x.slabs) ? x.slabs : []
      if (!slabs.length) throw new Error(`Rule ${id}: slabs required`)
      rule.slabs = slabs.map((s: any, j: number) => {
        const fromCount = s?.fromCount
        if (!isInt(fromCount) || fromCount < 1) throw new Error(`Rule ${id} slab ${j + 1}: fromCount must be an integer >= 1`)
        const hasRate = s.rateBp !== undefined, hasFlat = s.flatPaise !== undefined
        if (hasRate === hasFlat) throw new Error(`Rule ${id} slab ${j + 1}: give exactly one of rateBp or flatPaise`)
        return hasRate ? { fromCount, rateBp: bp(s.rateBp, `Rule ${id} slab rateBp`) } : { fromCount, flatPaise: paise(s.flatPaise, `Rule ${id} slab flatPaise`) }
      }).sort((a, b) => a.fromCount - b.fromCount)
      if (new Set(rule.slabs.map(s => s.fromCount)).size !== rule.slabs.length) throw new Error(`Rule ${id}: duplicate slab fromCount`)
    }
    return rule
  })
  const c = (o.clawback && typeof o.clawback === 'object' ? o.clawback : {}) as Record<string, unknown>
  const mode = c.mode === 'percent' ? 'percent' : 'full'
  const clawback: ClawbackPolicy = {
    enabled: c.enabled !== false,
    mode,
    rateBp: mode === 'percent' ? bp(c.rateBp, 'clawback rateBp') : 10000,
  }
  const e = (o.eligibility && typeof o.eligibility === 'object' ? o.eligibility : {}) as Record<string, unknown>
  const eligibility: EligibilityConditions = {
    agreementSigned: e.agreementSigned !== false,
    kycValid: e.kycValid !== false,
    invoiceReceived: e.invoiceReceived !== false,
  }
  return { rules, clawback, eligibility }
}

/** Most specific active rule: partner+project (3) > partner (2) > project (1) > * (0). Ties: first listed. */
export function pickRule(rules: CommissionRule[], partnerId: string, projectId: string): CommissionRule | null {
  let best: CommissionRule | null = null
  let bestScore = -1
  for (const r of rules) {
    if (!r.active) continue
    const pOk = r.partnerId === '*' || r.partnerId === partnerId
    const jOk = r.projectId === '*' || r.projectId === projectId
    if (!pOk || !jOk) continue
    const score = (r.partnerId !== '*' ? 2 : 0) + (r.projectId !== '*' ? 1 : 0)
    if (score > bestScore) { best = r; bestScore = score }
  }
  return best
}

export interface AccrualInput {
  rule: CommissionRule
  agreementValuePaise: number
  receiptsPaise?: number // cash received, excl. TDS
  tds26qbPaise?: number // buyer-deducted TDS counts as received
  villaCountInFy?: number // partner's villa count in the FY, including this sale
  split?: { atsPaise: number; atbPaise: number } // parts of the base on each track
}

/** Commission in paise, rounded once at the end. */
export function accrue(i: AccrualInput): number {
  const r = i.rule
  const base = r.basis === 'receipts' ? (i.receiptsPaise ?? 0) + (i.tds26qbPaise ?? 0) : i.agreementValuePaise
  if (!isInt(base) || base < 0) throw new Error('Base must be non-negative integer paise')
  if (r.kind === 'flat') return r.flatPaise ?? 0
  let rateBp = r.rateBp ?? 0
  if (r.kind === 'slab') {
    const count = i.villaCountInFy ?? 1
    const slab = [...(r.slabs ?? [])].reverse().find(s => s.fromCount <= count)
    if (!slab) return 0
    if (slab.flatPaise !== undefined) return slab.flatPaise
    rateBp = slab.rateBp ?? 0
  }
  if (r.atsRateBp !== undefined || r.atbRateBp !== undefined) {
    const ats = i.split?.atsPaise ?? 0, atb = i.split?.atbPaise ?? 0
    return Math.round((ats * (r.atsRateBp ?? rateBp) + atb * (r.atbRateBp ?? rateBp) + (base - ats - atb) * rateBp) / 10000)
  }
  return Math.round((base * rateBp) / 10000)
}

export interface EligibilityInput { bookingConfirmed: boolean; agreementSigned: boolean; kycValid: boolean; invoiceReceived: boolean }
/** accrued once booking is confirmed; payable only when every condition the admin has switched on holds. */
export function eligible(i: EligibilityInput, conditions: EligibilityConditions = DEFAULT_ELIGIBILITY): { status: 'none' | 'accrued' | 'payable'; missing: string[] } {
  if (!i.bookingConfirmed) return { status: 'none', missing: ['bookingConfirmed'] }
  const missing: string[] = []
  if (conditions.agreementSigned && !i.agreementSigned) missing.push('agreementSigned')
  if (conditions.kycValid && !i.kycValid) missing.push('kycValid')
  if (conditions.invoiceReceived && !i.invoiceReceived) missing.push('invoiceReceived')
  return { status: missing.length ? 'accrued' : 'payable', missing }
}

/** On cancellation: unpaid accrual is cancelled; the paid part is clawed back per policy (capped at paid). */
export function clawbackFor(i: { accruedPaise: number; paidPaise: number; policy: ClawbackPolicy }): { clawbackPaise: number; cancelledAccrualPaise: number } {
  paise(i.accruedPaise, 'accruedPaise'); paise(i.paidPaise, 'paidPaise')
  const unpaid = Math.max(0, i.accruedPaise - i.paidPaise)
  if (!i.policy.enabled) return { clawbackPaise: 0, cancelledAccrualPaise: unpaid }
  const raw = i.policy.mode === 'full' ? i.paidPaise : Math.round((i.paidPaise * i.policy.rateBp) / 10000)
  return { clawbackPaise: Math.min(raw, i.paidPaise), cancelledAccrualPaise: unpaid }
}

/** Next payout: payable minus open clawback. Unrecovered clawback carries forward. */
export function netPayout(payablePaise: number, openClawbackPaise: number): { grossPaise: number; clawbackAppliedPaise: number; netPaise: number; clawbackCarriedPaise: number } {
  paise(payablePaise, 'payablePaise'); paise(openClawbackPaise, 'openClawbackPaise')
  const applied = Math.min(payablePaise, openClawbackPaise)
  return { grossPaise: payablePaise, clawbackAppliedPaise: applied, netPaise: payablePaise - applied, clawbackCarriedPaise: openClawbackPaise - applied }
}

export interface StatementEntry { id: string; date: string; kind: 'accrual' | 'payout' | 'clawback' | 'reversal'; amountPaise: number; ref?: string }
export interface StatementRow extends StatementEntry { debitPaise: number; creditPaise: number; balancePaise: number }
/** Balance = owed to partner. accrual/reversal-of-clawback credit; payout/clawback debit. Sorted by date then id. */
export function statementRows(entries: StatementEntry[]): StatementRow[] {
  const sorted = [...entries].sort((a, b) => (a.date === b.date ? (a.id < b.id ? -1 : 1) : a.date < b.date ? -1 : 1))
  let bal = 0
  return sorted.map(e => {
    const credit = e.kind === 'accrual' || e.kind === 'reversal' ? e.amountPaise : 0
    const debit = e.kind === 'payout' || e.kind === 'clawback' ? e.amountPaise : 0
    bal += credit - debit
    return { ...e, debitPaise: debit, creditPaise: credit, balancePaise: bal }
  })
}
