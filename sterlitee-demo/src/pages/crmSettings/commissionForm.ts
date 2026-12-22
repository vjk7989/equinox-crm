import { sanitizeCommission, type CommissionBasis, type CommissionKind, type CommissionSettings, type EligibilityConditions } from '../../../functions/src/crm/commissionLib'
import { paiseToRupees, percentToBp, rupeesToPaise, bpToPercent } from './financeSettingsForm'

// Draft <-> settings for the commission section. Percent typed, basis points stored; rupees typed, paise stored.
export type SlabDraft = { fromCount: string; by: 'rate' | 'flat'; value: string }
export type RuleDraft = {
  id: string; partnerId: string; projectId: string; basis: CommissionBasis; kind: CommissionKind
  rate: string; flat: string; slabs: SlabDraft[]; active: boolean
  // Percent rules only: their own rate for the ATS and ATB parts of a booking; absent or blank uses the main rate.
  atsRate?: string; atbRate?: string
}
export type CommissionDraft = { rules: RuleDraft[]; clawback: { enabled: boolean; mode: 'full' | 'percent'; rate: string }; eligibility: EligibilityConditions }

export const ANY = '*'

export function draftOf(settings: CommissionSettings): CommissionDraft {
  return {
    rules: settings.rules.map(rule => ({
      id: rule.id, partnerId: rule.partnerId, projectId: rule.projectId, basis: rule.basis, kind: rule.kind,
      rate: rule.rateBp === undefined ? '' : bpToPercent(rule.rateBp),
      flat: rule.flatPaise === undefined ? '' : paiseToRupees(rule.flatPaise),
      slabs: (rule.slabs ?? []).map(slab => (slab.flatPaise !== undefined
        ? { fromCount: String(slab.fromCount), by: 'flat' as const, value: paiseToRupees(slab.flatPaise) }
        : { fromCount: String(slab.fromCount), by: 'rate' as const, value: bpToPercent(slab.rateBp ?? 0) })),
      active: rule.active,
      ...(rule.atsRateBp === undefined ? {} : { atsRate: bpToPercent(rule.atsRateBp) }),
      ...(rule.atbRateBp === undefined ? {} : { atbRate: bpToPercent(rule.atbRateBp) }),
    })),
    clawback: { enabled: settings.clawback.enabled, mode: settings.clawback.mode, rate: bpToPercent(settings.clawback.rateBp) },
    eligibility: { ...settings.eligibility },
  }
}

export function newRule(existing: RuleDraft[]): RuleDraft {
  let n = existing.length + 1
  while (existing.some(rule => rule.id === `rule-${n}`)) n++
  return { id: `rule-${n}`, partnerId: ANY, projectId: ANY, basis: 'agreement', kind: 'percent', rate: '', flat: '', slabs: [], active: true }
}

function percentError(text: string, what: string): string | null {
  const value = text.trim()
  if (value === '') return `${what}: enter a percentage`
  if (value.startsWith('-')) return `${what}: a rate cannot be negative`
  const bp = percentToBp(value)
  if (bp === null) return `${what}: "${value}" is not a percentage (at most two decimals)`
  return bp > 10_000 ? `${what}: a rate cannot be over 100%` : null
}
function rupeeError(text: string, what: string): string | null {
  const value = text.trim()
  if (value === '') return `${what}: enter an amount in rupees`
  if (value.startsWith('-')) return `${what}: an amount cannot be negative`
  return rupeesToPaise(value) === null ? `${what}: "${value}" is not an amount in rupees (at most two decimals)` : null
}

const ruleName = (index: number) => `Rule ${index + 1}`

export function draftErrors(draft: CommissionDraft): string[] {
  const errors: string[] = []
  const add = (error: string | null) => { if (error) errors.push(error) }
  draft.rules.forEach((rule, index) => {
    const name = ruleName(index)
    if (rule.kind === 'percent') {
      add(percentError(rule.rate, `${name} rate`))
      if (rule.atsRate?.trim()) add(percentError(rule.atsRate, `${name} ATS rate`))
      if (rule.atbRate?.trim()) add(percentError(rule.atbRate, `${name} ATB rate`))
    }
    if (rule.kind === 'flat') add(rupeeError(rule.flat, `${name} flat amount`))
    if (rule.kind === 'slab') {
      if (!rule.slabs.length) errors.push(`${name}: add at least one slab`)
      const counts: number[] = []
      rule.slabs.forEach((slab, at) => {
        const label = `${name}, slab ${at + 1}`
        if (!/^\d+$/.test(slab.fromCount.trim()) || Number(slab.fromCount) < 1) errors.push(`${label}: "from villa number" must be a whole number, 1 or more`)
        else counts.push(Number(slab.fromCount))
        add(slab.by === 'rate' ? percentError(slab.value, `${label} rate`) : rupeeError(slab.value, `${label} amount`))
      })
      if (new Set(counts).size !== counts.length) errors.push(`${name}: two slabs start at the same villa number`)
    }
  })
  if (draft.clawback.mode === 'percent') add(percentError(draft.clawback.rate, 'Clawback share'))
  return [...new Set(errors)]
}

// Call only when draftErrors is empty. sanitizeCommission sorts slabs and is the server's own check.
export function settingsOf(draft: CommissionDraft): CommissionSettings {
  return sanitizeCommission({
    rules: draft.rules.map(rule => ({
      id: rule.id, partnerId: rule.partnerId, projectId: rule.projectId, basis: rule.basis, kind: rule.kind, active: rule.active,
      ...(rule.kind === 'percent' ? { rateBp: percentToBp(rule.rate) ?? 0 } : {}),
      ...(rule.kind === 'percent' && rule.atsRate?.trim() ? { atsRateBp: percentToBp(rule.atsRate) ?? 0 } : {}),
      ...(rule.kind === 'percent' && rule.atbRate?.trim() ? { atbRateBp: percentToBp(rule.atbRate) ?? 0 } : {}),
      ...(rule.kind === 'flat' ? { flatPaise: rupeesToPaise(rule.flat) ?? 0 } : {}),
      ...(rule.kind === 'slab' ? { slabs: rule.slabs.map(slab => (slab.by === 'flat' ? { fromCount: Number(slab.fromCount), flatPaise: rupeesToPaise(slab.value) ?? 0 } : { fromCount: Number(slab.fromCount), rateBp: percentToBp(slab.value) ?? 0 })) } : {}),
    })),
    clawback: { enabled: draft.clawback.enabled, mode: draft.clawback.mode, rateBp: draft.clawback.mode === 'percent' ? percentToBp(draft.clawback.rate) ?? 0 : 10_000 },
    eligibility: draft.eligibility,
  })
}

// How specific a rule is; the most specific active rule that matches a partner and project wins.
export function specificity(rule: Pick<RuleDraft, 'partnerId' | 'projectId'>): { score: number; text: string } {
  const partner = rule.partnerId !== ANY, project = rule.projectId !== ANY
  if (partner && project) return { score: 3, text: 'Most specific: this partner on this project' }
  if (partner) return { score: 2, text: 'Specific: this partner on any project' }
  if (project) return { score: 1, text: 'General: any partner on this project' }
  return { score: 0, text: 'Fallback: any partner on any project' }
}

// Active rules that cover the same partner and project: only the first listed is used.
export function sharedScope(draft: CommissionDraft): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  draft.rules.forEach((rule, index) => {
    if (!rule.active) return
    const key = `${rule.partnerId}/${rule.projectId}`
    if (seen.has(key)) out.push(`${ruleName(index)} covers the same partner and project as an earlier rule, so it is never used`)
    seen.add(key)
  })
  return out
}
