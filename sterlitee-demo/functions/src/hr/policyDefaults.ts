// Defaults for the admin-editable HR policies; the server and the settings screen both start from these.
import type { ApprovalChains, ChainStepSpec, CompOffSettings, IncentiveSettings, RegularizeSettings, RequestType } from './types'

export const DEFAULT_COMPOFF: CompOffSettings = { enabled: true, claimWindowDays: 30, expiryDays: 0, halfDayAllowed: true }
export const DEFAULT_REGULARIZE: RegularizeSettings = { enabled: true, maxDaysBack: 30 }
export const DEFAULT_INCENTIVES: IncentiveSettings = { enabled: true, label: 'Incentive', inEsi: true, inPt: true, inTds: true, inPf: false, defaultPerBooking: 10000, defaultPercent: 0 }

const MANAGER_THEN_HR: ChainStepSpec[] = ['manager', 'hr']
export const DEFAULT_CHAINS: Record<RequestType, ChainStepSpec[]> = {
  leave: MANAGER_THEN_HR,
  advance: MANAGER_THEN_HR,
  reimbursement: MANAGER_THEN_HR,
  resignation: MANAGER_THEN_HR,
  probation: MANAGER_THEN_HR,
  regularize: MANAGER_THEN_HR,
  compoff: MANAGER_THEN_HR,
  revision: ['manager', 'managersManager', 'hr', 'admin'],
  requisition: ['hr', 'admin'],
  incentive: ['admin'],
}

export const MAX_CHAIN_STEPS = 8
const STEP_PATTERN = /^(manager|managersManager|hr|admin|role:[A-Za-z0-9_-]{1,60})$/

// Keeps valid steps in order; a type with no valid step falls back to its default chain.
export function sanitizeChains(raw: unknown): Record<RequestType, ChainStepSpec[]> {
  const stored = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const result = Object.fromEntries((Object.keys(DEFAULT_CHAINS) as RequestType[]).map(type => [type, [...DEFAULT_CHAINS[type]]])) as Record<RequestType, ChainStepSpec[]>
  for (const type of Object.keys(DEFAULT_CHAINS) as RequestType[]) {
    const steps = Array.isArray(stored[type]) ? (stored[type] as unknown[]).filter((step): step is ChainStepSpec => typeof step === 'string' && STEP_PATTERN.test(step)).slice(0, MAX_CHAIN_STEPS) : []
    if (steps.length) result[type] = steps
  }
  return result
}

const count = (value: unknown, fallback: number, max: number) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(Math.round(value), max) : fallback)
const flag = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback)
const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {})

export function sanitizeCompOff(raw: unknown): CompOffSettings {
  const value = record(raw)
  return { enabled: flag(value.enabled, DEFAULT_COMPOFF.enabled), claimWindowDays: count(value.claimWindowDays, DEFAULT_COMPOFF.claimWindowDays, 365), expiryDays: count(value.expiryDays, DEFAULT_COMPOFF.expiryDays, 3650), halfDayAllowed: flag(value.halfDayAllowed, DEFAULT_COMPOFF.halfDayAllowed) }
}

export function sanitizeRegularize(raw: unknown): RegularizeSettings {
  const value = record(raw)
  return { enabled: flag(value.enabled, DEFAULT_REGULARIZE.enabled), maxDaysBack: count(value.maxDaysBack, DEFAULT_REGULARIZE.maxDaysBack, 365) }
}

// A missing or invalid figure falls back to the default; 0 is a valid choice.
const amount = (value: unknown, fallback: number, max: number) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? value : fallback)

export function sanitizeIncentives(raw: unknown): IncentiveSettings {
  const value = record(raw)
  const label = typeof value.label === 'string' && value.label.trim() ? value.label.trim().slice(0, 40) : DEFAULT_INCENTIVES.label
  return { enabled: flag(value.enabled, DEFAULT_INCENTIVES.enabled), label, inEsi: flag(value.inEsi, DEFAULT_INCENTIVES.inEsi), inPt: flag(value.inPt, DEFAULT_INCENTIVES.inPt), inTds: flag(value.inTds, DEFAULT_INCENTIVES.inTds), inPf: flag(value.inPf, DEFAULT_INCENTIVES.inPf), defaultPerBooking: amount(value.defaultPerBooking, DEFAULT_INCENTIVES.defaultPerBooking, 10_000_000), defaultPercent: amount(value.defaultPercent, DEFAULT_INCENTIVES.defaultPercent, 100) }
}
