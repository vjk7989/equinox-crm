// Automatic lead score: admin-set points per list value and per event, minus a decay for quiet days. Pure and import-free so the
// client settings page, the lead trigger and the nightly job share one implementation. It is separate from the manual temperature.
export type ScoreBand = 'hot' | 'warm' | 'cold'
export type ScoreRule = { field: string; value: string; points: number }
export type EventRule = { points: number; max: number }
export type ScoringSettings = {
  enabled: boolean
  rules: ScoreRule[]
  events: { visitDone: EventRule; callConnected: EventRule }
  decayPerDay: number
  graceDays: number
  bands: { hot: number; warm: number }
  // Multiplier on a lead's booking chance in the dashboard forecast, by score band.
  forecastFactor: Record<ScoreBand, number>
}
export type ScoreSignals = { visitsDone: number; callsConnected: number }
export type Row = Record<string, unknown>

export const SCORE_MARK = 'system:score'
export const SCORE_BANDS: ScoreBand[] = ['hot', 'warm', 'cold']
export const BAND_LABEL: Record<ScoreBand, string> = { hot: 'Hot', warm: 'Warm', cold: 'Cold' }
export const MAX_SCORE = 100
export const MAX_RULES = 200
const DAY_MS = 86_400_000
const RULE_FIELD = /^(budgetRange|config|source|custom\.[A-Za-z][A-Za-z0-9]{0,39})$/

export const DEFAULT_SCORING: ScoringSettings = {
  enabled: true,
  rules: [
    { field: 'custom.purchaseTimeline', value: 'c-03months', points: 25 },
    { field: 'custom.purchaseTimeline', value: 'c-36months', points: 15 },
    { field: 'custom.purchaseTimeline', value: 'c-612months', points: 5 },
    { field: 'source', value: 'Walk-in', points: 15 },
    { field: 'source', value: 'Channel Partner', points: 10 },
  ],
  events: { visitDone: { points: 20, max: 2 }, callConnected: { points: 5, max: 4 } },
  decayPerDay: 1,
  graceDays: 3,
  bands: { hot: 60, warm: 30 },
  forecastFactor: { hot: 1.2, warm: 1, cold: 0.8 },
}

const isRecord = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
const whole = (value: unknown, min: number, max: number, fallback: number): number => {
  const number = Number(value)
  return Number.isFinite(number) && value !== '' && value !== null ? Math.min(max, Math.max(min, Math.round(number))) : fallback
}
const factor = (value: unknown, fallback: number): number => {
  const number = Number(value)
  return Number.isFinite(number) && value !== '' && value !== null ? Math.min(3, Math.max(0, Math.round(number * 100) / 100)) : fallback
}
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const eventRule = (raw: unknown, fallback: EventRule): EventRule => {
  const stored = isRecord(raw) ? raw : {}
  return { points: whole(stored.points, -100, 100, fallback.points), max: whole(stored.max, 0, 50, fallback.max) }
}

export function sanitizeScoring(raw: unknown): ScoringSettings {
  const stored = isRecord(raw) ? raw : {}
  const rules: ScoreRule[] = Array.isArray(stored.rules)
    ? stored.rules.flatMap(item => {
        if (!isRecord(item)) return []
        const field = text(item.field, 60)
        const value = text(item.value, 80)
        return RULE_FIELD.test(field) && value ? [{ field, value, points: whole(item.points, -100, 100, 0) }] : []
      }).slice(0, MAX_RULES)
    : DEFAULT_SCORING.rules.map(rule => ({ ...rule }))
  const bands = isRecord(stored.bands) ? stored.bands : {}
  const hot = whole(bands.hot, 1, MAX_SCORE, DEFAULT_SCORING.bands.hot)
  const events = isRecord(stored.events) ? stored.events : {}
  const forecast = isRecord(stored.forecastFactor) ? stored.forecastFactor : {}
  return {
    enabled: typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULT_SCORING.enabled,
    rules,
    events: { visitDone: eventRule(events.visitDone, DEFAULT_SCORING.events.visitDone), callConnected: eventRule(events.callConnected, DEFAULT_SCORING.events.callConnected) },
    decayPerDay: whole(stored.decayPerDay, 0, 50, DEFAULT_SCORING.decayPerDay),
    graceDays: whole(stored.graceDays, 0, 365, DEFAULT_SCORING.graceDays),
    // Warm can never sit above hot.
    bands: { hot, warm: Math.min(hot, whole(bands.warm, 0, MAX_SCORE, DEFAULT_SCORING.bands.warm)) },
    forecastFactor: { hot: factor(forecast.hot, DEFAULT_SCORING.forecastFactor.hot), warm: factor(forecast.warm, DEFAULT_SCORING.forecastFactor.warm), cold: factor(forecast.cold, DEFAULT_SCORING.forecastFactor.cold) },
  }
}

// Milliseconds from an ISO string, a Date, or a Firestore Timestamp (admin `toMillis` or client `seconds`); NaN when unreadable.
export function toMs(value: unknown): number {
  if (typeof value === 'string' && value) return Date.parse(value)
  if (value instanceof Date) return value.getTime()
  if (isRecord(value)) {
    if (typeof value.toMillis === 'function') return Number((value.toMillis as () => unknown)())
    const seconds = value.seconds ?? value._seconds
    if (typeof seconds === 'number') return seconds * 1000
  }
  return NaN
}

const valuesOf = (lead: Row, field: string): string[] => {
  const raw = field.startsWith('custom.') ? (isRecord(lead.custom) ? lead.custom[field.slice(7)] : undefined) : lead[field]
  return (Array.isArray(raw) ? raw : [raw]).filter((item): item is string => typeof item === 'string' && item !== '')
}

// The last time anyone spoke to the customer; a lead never contacted ages from its creation.
export const lastTouchMs = (lead: Row): number => {
  const contact = toMs(lead.lastContactAt)
  return Number.isNaN(contact) ? toMs(lead.created) : contact
}

export const bandFor = (score: number, bands: ScoringSettings['bands']): ScoreBand => (score >= bands.hot ? 'hot' : score >= bands.warm ? 'warm' : 'cold')
const isBand = (value: unknown): value is ScoreBand => value === 'hot' || value === 'warm' || value === 'cold'

export function computeScore(lead: Row, settings: ScoringSettings, signals: ScoreSignals, now: Date): { score: number; scoreBand: ScoreBand } {
  let points = 0
  for (const rule of settings.rules) if (valuesOf(lead, rule.field).includes(rule.value)) points += rule.points
  const count = (value: number) => (Number.isFinite(value) ? Math.max(0, value) : 0)
  points += Math.min(count(signals.visitsDone), settings.events.visitDone.max) * settings.events.visitDone.points
  points += Math.min(count(signals.callsConnected), settings.events.callConnected.max) * settings.events.callConnected.points
  const touched = lastTouchMs(lead)
  const quietDays = Number.isNaN(touched) ? 0 : Math.max(0, Math.floor((now.getTime() - touched) / DAY_MS) - settings.graceDays)
  const score = Math.min(MAX_SCORE, Math.max(0, Math.round(points - quietDays * settings.decayPerDay)))
  return { score, scoreBand: bandFor(score, settings.bands) }
}

// What to store on the lead, or null when it already holds it (so a trigger never rewrites an unchanged lead).
// A band a manager pinned (`scoreBandPin`) wins over the computed band; the number stays the computed one.
export function planScore(lead: Row, settings: ScoringSettings, signals: ScoreSignals, now: Date): { score: number; scoreBand: ScoreBand } | null {
  if (!settings.enabled) return null
  const computed = computeScore(lead, settings, signals, now)
  const next = { score: computed.score, scoreBand: isBand(lead.scoreBandPin) ? lead.scoreBandPin : computed.scoreBand }
  return lead.score === next.score && lead.scoreBand === next.scoreBand ? null : next
}

// Only the score's own fields differ, i.e. this event is our own write coming back.
const OWN_KEYS = new Set(['score', 'scoreBand', 'scoreAt', 'updatedBy', 'updated'])
export function onlyScoreChanged(before: Row | null, after: Row): boolean {
  if (!before) return false
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const key of keys) if (!OWN_KEYS.has(key) && JSON.stringify(before[key]) !== JSON.stringify(after[key])) return false
  return true
}

// A manager's pin or release, for the lead's history. Null when the pin did not change.
export function pinChange(before: Row | null, after: Row): { from: ScoreBand | null; to: ScoreBand | null; by: string } | null {
  const from = isBand(before?.scoreBandPin) ? before.scoreBandPin : null
  const to = isBand(after.scoreBandPin) ? after.scoreBandPin : null
  if (!before || from === to) return null
  return { from, to, by: typeof after.updatedBy === 'string' && after.updatedBy ? after.updatedBy : 'unknown' }
}
export const pinBody = (change: { from: ScoreBand | null; to: ScoreBand | null }): string =>
  change.to ? `Score band pinned to ${BAND_LABEL[change.to]}${change.from ? ` (was pinned ${BAND_LABEL[change.from]})` : ''}` : 'Score band pin removed; the automatic band applies'

// Sort key for the leads list: band first, then the number; leads without a score sort last.
export const scoreRank = (lead: Row): number => {
  const band = isBand(lead.scoreBand) ? SCORE_BANDS.length - SCORE_BANDS.indexOf(lead.scoreBand) : 0
  return band * 1000 + (typeof lead.score === 'number' ? lead.score : 0)
}

// A call counts as connected unless the log says it was not answered (the MCube entry also carries a zero duration).
export function isConnectedCall(activity: Row): boolean {
  if (activity.kind !== 'call') return false
  const duration = isRecord(activity.meta) ? activity.meta.durationSec : undefined
  return duration !== 0 && !/not answered/i.test(String(activity.body ?? ''))
}
