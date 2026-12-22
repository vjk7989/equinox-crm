// Marketing rules and figures. Pure and browser-safe: no node or firebase imports. Money is integer paise, months are India months (YYYY-MM).
import { FINANCE_APPROVAL_TYPES, registerApprovalType, type ApprovalBand } from '../crm/approvalsLib'
import { enteredAt } from '../partners/customerLib'

export type Channel = { id: string; label: string; active: boolean; metaSynced: boolean }
export type SourceGroup = { id: string; label: string; channelId: string; sources: string[] }
// budgetPercents: one alert per share of a channel budget reached. cplPaise 0: no cost-per-lead alert.
export type AlertSettings = { budgetPercents: number[]; cplPaise: number; inApp: boolean; email: boolean }
export type MarketingSettings = { channels: Channel[]; sourceGroups: SourceGroup[]; alerts: AlertSettings }

export const MKT_REALLOC_TYPE = 'mkt-reallocation'
export const MKT_REALLOC_CHAIN: ApprovalBand[] = [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }]
// Registered here so that importing this pure file is enough for the browser's approval settings to know the type.
registerApprovalType(MKT_REALLOC_TYPE, MKT_REALLOC_CHAIN)
// Its amount is in paise: the Approvals page and its settings show it in rupees, with no reduce button.
FINANCE_APPROVAL_TYPES.push(MKT_REALLOC_TYPE)
export const UNMAPPED = 'unmapped'

const channel = (id: string, label: string, metaSynced = false): Channel => ({ id, label, active: true, metaSynced })
const group = (id: string, label: string, sources: string[]): SourceGroup => ({ id, label, channelId: id, sources })
export const DEFAULT_MARKETING: MarketingSettings = {
  channels: [channel('meta', 'Meta ads', true), channel('google', 'Google Ads'), channel('website', 'Website'), channel('partner', 'Channel partners'), channel('offline', 'Offline')],
  sourceGroups: [
    group('meta', 'Meta', ['Meta', 'Meta Lead Ad', 'Instagram Lead Ad']), group('google', 'Google', ['Google Ads']), group('website', 'Website', ['Website']),
    group('partner', 'Partners', ['Channel Partner']), group('offline', 'Offline', ['Walk-in', 'IVR']),
  ],
  alerts: { budgetPercents: [90, 100], cplPaise: 0, inApp: true, email: false },
}

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const isObj = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const list = (value: unknown) => (Array.isArray(value) ? value.filter(isObj) : [])
const count = (value: unknown, max: number, fallback: number) => (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= max ? (value as number) : fallback)

// Stored settings (key `marketing`) may be junk: bad entries are dropped and an empty list falls back to the default.
export function sanitizeMarketing(raw: unknown): MarketingSettings {
  const stored = isObj(raw) ? raw : {}
  const seen = new Set<string>([UNMAPPED])
  let synced = false
  const channels: Channel[] = []
  for (const item of list(stored.channels).slice(0, 50)) {
    const id = text(item.id, 40)
    if (!ID.test(id) || seen.has(id)) continue
    seen.add(id)
    // Synced Meta spend is one total, so only one channel may take it.
    const metaSynced: boolean = item.metaSynced === true && !synced
    synced ||= metaSynced
    channels.push({ id, label: text(item.label, 80) || id, active: item.active !== false, metaSynced })
  }
  const finalChannels = channels.length ? channels : structuredClone(DEFAULT_MARKETING.channels)
  const groupsOf = (raw: unknown): SourceGroup[] => {
    const groupIds = new Set<string>()
    const taken = new Set<string>()
    const out: SourceGroup[] = []
    for (const item of list(raw).slice(0, 100)) {
      const id = text(item.id, 40)
      const channelId = text(item.channelId, 40)
      if (!ID.test(id) || groupIds.has(id) || !finalChannels.some(entry => entry.id === channelId)) continue
      groupIds.add(id)
      // A source counts in one group only, the first that names it.
      const sources = (Array.isArray(item.sources) ? item.sources : []).map(source => text(source, 100)).filter(source => source && !taken.has(source.toLowerCase()) && !!taken.add(source.toLowerCase()))
      out.push({ id, label: text(item.label, 80) || id, channelId, sources })
    }
    return out
  }
  // An empty list is the admin's choice; a list with nothing usable in it is junk.
  const own = Array.isArray(stored.sourceGroups) ? groupsOf(stored.sourceGroups) : null
  const sourceGroups = own && (own.length || !(stored.sourceGroups as unknown[]).length) ? own : groupsOf(DEFAULT_MARKETING.sourceGroups)
  const alerts = isObj(stored.alerts) ? stored.alerts : {}
  // An empty list is the admin switching budget alerts off; a list with nothing valid in it is a mistake.
  const given = Array.isArray(alerts.budgetPercents) ? alerts.budgetPercents : null
  const valid = [...new Set((given ?? []).map(value => count(value, 1000, 0)).filter(Boolean))].sort((a, b) => a - b).slice(0, 10)
  const percents = given && (valid.length || !given.length) ? valid : [...DEFAULT_MARKETING.alerts.budgetPercents]
  return {
    channels: finalChannels, sourceGroups,
    alerts: { budgetPercents: percents, cplPaise: count(alerts.cplPaise, Number.MAX_SAFE_INTEGER, 0), inApp: alerts.inApp !== false, email: alerts.email === true },
  }
}

// Years 2000 to 2100, so no range can run away.
export const isMonth = (value: unknown): value is string => typeof value === 'string' && /^(20\d{2}|2100)-(0[1-9]|1[0-2])$/.test(value)
export const addMonths = (month: string, by: number): string => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + by, 1)).toISOString().slice(0, 7)
// Months from `from` to `to`, both counted.
export const monthSpan = (from: string, to: string): number => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(from.slice(5)) + 1
export const monthsBetween = (from: string, to: string): string[] => Array.from({ length: Math.max(0, monthSpan(from, to)) }, (_, index) => addMonths(from, index))
export function istMonthOf(value: unknown): string {
  const time = typeof value === 'string' || value instanceof Date ? new Date(value).getTime() : NaN
  return Number.isFinite(time) ? new Date(time + 19_800_000).toISOString().slice(0, 7) : ''
}

// The same rule as finance: a cancelled or rejected bill is not spend.
export const isSpendingBill = (status: unknown): boolean => status !== 'cancelled' && status !== 'rejected'

export type SpendRow = { month: string; channelId: string; projectId: string; agencyId: string; paise: number }
export type MetaSpendSource = 'synced' | 'typed' | 'none'

// One month's counted spend. Rule: when Meta spend has synced for the month, it replaces everything typed or billed on the synced channel.
// Synced spend carries no project, so a report for one project uses the typed rows instead.
export function monthSpend(month: string, rows: SpendRow[], syncedPaise: number | undefined, settings: MarketingSettings, projectId = '') {
  const metaChannel = settings.channels.find(item => item.metaSynced)?.id
  const useSynced = !projectId && metaChannel !== undefined && syncedPaise !== undefined
  const byChannel = new Map<string, number>()
  const byAgency = new Map<string, number>()
  const add = (map: Map<string, number>, key: string, paise: number) => map.set(key, (map.get(key) ?? 0) + paise)
  let totalPaise = 0
  let typedMeta = false
  let typedNotUsedPaise = 0
  let withoutProjectPaise = 0
  for (const row of rows) {
    if (row.month !== month) continue
    if (projectId && row.projectId !== projectId) {
      if (!row.projectId) withoutProjectPaise += row.paise
      continue
    }
    if (row.channelId === metaChannel) {
      if (useSynced) { typedNotUsedPaise += row.paise; continue }
      typedMeta = true
    }
    add(byChannel, row.channelId, row.paise)
    add(byAgency, row.agencyId, row.paise)
    totalPaise += row.paise
  }
  if (useSynced) {
    add(byChannel, metaChannel, syncedPaise)
    add(byAgency, '', syncedPaise)
    totalPaise += syncedPaise
  }
  const metaSpendSource: MetaSpendSource = useSynced ? 'synced' : typedMeta ? 'typed' : 'none'
  return { byChannel, byAgency, totalPaise, metaSpendSource, typedNotUsedPaise, withoutProjectPaise }
}

const COUNTS = ['leads', 'qualified', 'visits', 'customers', 'bookings', 'revenuePaise'] as const
export type Counts = Record<(typeof COUNTS)[number], number>
export type Metrics = Counts & { spendPaise: number; cplPaise: number | null; costPerQualifiedPaise: number | null; costPerVisitPaise: number | null; cacPaise: number | null }
export type Changes = Record<keyof Metrics, number | null>

const zero = (): Counts => ({ leads: 0, qualified: 0, visits: 0, customers: 0, bookings: 0, revenuePaise: 0 })
const addCounts = (into: Counts, from: Counts) => { for (const key of COUNTS) into[key] += from[key] }
// A zero divisor has no figure; the page shows a dash for null.
const per = (paise: number, by: number): number | null => (by > 0 ? Math.round(paise / by) : null)
export const metricsOf = (counts: Counts, spendPaise: number): Metrics => ({
  ...counts, spendPaise, cplPaise: per(spendPaise, counts.leads), costPerQualifiedPaise: per(spendPaise, counts.qualified), costPerVisitPaise: per(spendPaise, counts.visits), cacPaise: per(spendPaise, counts.customers),
})
export const change = (current: number | null, previous: number | null): number | null => (current === null || !previous ? null : (current - previous) / previous)
const changes = (current: Metrics, previous: Metrics): Changes =>
  Object.fromEntries((Object.keys(current) as (keyof Metrics)[]).map(key => [key, change(current[key], previous[key])])) as Changes

type Row = Record<string, unknown>
export type ReportInput = {
  from: string; to: string; projectId: string
  settings: MarketingSettings
  // Who counts as qualified: the WhatsApp bot's admin rule, as in waBot.ts qualified().
  qualify: { bands: string[]; visitDone: boolean }
  // Visit status ids the admin marked done, as in computeKpis' Site Visit row.
  doneStates: string[]
  // created must be an ISO string.
  leads: Row[]
  visits: Row[]
  // computeKpis(...).bookings: counting stages, without unverified, placeholder or archived deals. created must be an ISO string.
  bookings: Row[]
  cancelledDealIds: Set<string>
  spend: SpendRow[]
  // Synced Meta spend per month, only months that have rows.
  synced: Record<string, number>
  // How many days of each month have synced rows, and today in India, to tell a partly synced month.
  syncedDays?: Record<string, number>
  today?: string
}

// Days of the month already over that have no synced row. Meta returns no row for a day without delivery, so those count too.
function daysMissing(month: string, days: number | undefined, today: string | undefined): number {
  if (days === undefined || !today) return 0
  const over = month < today.slice(0, 7) ? new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate() : month === today.slice(0, 7) ? Number(today.slice(8)) - 1 : 0
  return Math.max(0, over - days)
}

// The earliest dated entry wins: the lead's own first entry or one in registrations[] (repeat enquiries and merged leads).
// Dated as partner attribution does it (enteredAt); an undated entry cannot claim to be first.
export function firstSourceOf(lead: Row): string {
  const own = { at: enteredAt(lead), source: text(lead.firstSource, 100) || text(lead.source, 100) }
  const others = list(lead.registrations).map(entry => ({ at: enteredAt({ created: entry.at }), source: text(entry.source, 100) }))
  return [own, ...others].filter(entry => entry.source).sort((a, b) => (a.at || '~').localeCompare(b.at || '~'))[0]?.source ?? ''
}
const archived = (lead: Row) => lead.archived === true || lead.archived === 1

// Cohort figures: a lead belongs to the month it was created, and its visit, bookings and revenue follow it (as the Meta ads page does).
export function buildReport(input: ReportInput) {
  const { from, to, projectId, settings } = input
  const months = monthsBetween(from, to)
  // Twelve earlier months feed the month-on-month and year-on-year changes.
  const all = monthsBetween(addMonths(from, -12), to)
  const channelOfSource = new Map(settings.sourceGroups.flatMap(item => item.sources.map(source => [source.toLowerCase(), item.channelId] as const)))
  const visited = new Set(input.visits.filter(visit => input.doneStates.includes(String(visit.status))).map(visit => String(visit.leadId ?? '')))
  const leadById = new Map(input.leads.map(lead => [String(lead.id), lead]))
  const excluded = { archivedLeads: 0, cancelledBookings: 0, bookingsWithoutLead: 0, revenueWithoutLeadPaise: 0 }
  const paiseOf = (deal: Row) => (typeof deal.value === 'number' && Number.isFinite(deal.value) ? Math.round(deal.value * 100) : 0)
  const inRange = (month: string) => month >= from && month <= to

  const booked = new Map<string, Row[]>()
  for (const deal of input.bookings) {
    const leadId = String(deal.leadId ?? '')
    const lead = leadById.get(leadId)
    const leadMonth = istMonthOf(lead?.created)
    const month = leadMonth || istMonthOf(deal.created)
    const mine = !projectId || (lead ?? deal).project === projectId
    if (input.cancelledDealIds.has(String(deal.id))) {
      if (mine && inRange(month)) excluded.cancelledBookings += 1
    } else if (lead && !archived(lead) && leadMonth) booked.set(leadId, [...(booked.get(leadId) ?? []), deal])
    else if (mine && inRange(month)) {
      excluded.bookingsWithoutLead += 1
      excluded.revenueWithoutLeadPaise += paiseOf(deal)
    }
  }

  const byMonth = new Map(all.map(month => [month, zero()]))
  const byChannel = new Map<string, Counts>()
  const bySource = new Map<string, Counts>()
  const bucket = (map: Map<string, Counts>, key: string) => map.get(key) ?? map.set(key, zero()).get(key)!
  for (const lead of input.leads) {
    if (projectId && lead.project !== projectId) continue
    const month = istMonthOf(lead.created)
    const total = byMonth.get(month)
    if (!total) continue
    if (archived(lead)) {
      if (inRange(month)) excluded.archivedLeads += 1
      continue
    }
    const id = String(lead.id)
    const deals = booked.get(id) ?? []
    const done = visited.has(id)
    const counts: Counts = {
      leads: 1,
      qualified: input.qualify.bands.includes(String(lead.scoreBand)) || (input.qualify.visitDone && done) ? 1 : 0,
      visits: done ? 1 : 0,
      customers: deals.length ? 1 : 0,
      bookings: deals.length,
      revenuePaise: deals.reduce((sum, deal) => sum + paiseOf(deal), 0),
    }
    addCounts(total, counts)
    if (!inRange(month)) continue
    const source = firstSourceOf(lead)
    addCounts(bucket(bySource, source), counts)
    addCounts(bucket(byChannel, channelOfSource.get(source.toLowerCase()) ?? UNMAPPED), counts)
  }

  const spent = new Map(all.map(month => [month, monthSpend(month, input.spend, input.synced[month], settings, projectId)]))
  const monthly = new Map(all.map(month => [month, metricsOf(byMonth.get(month)!, spent.get(month)!.totalPaise)]))
  const totals = zero()
  const channelSpend = new Map<string, number>()
  const agencySpend = new Map<string, number>()
  const sum = (into: Map<string, number>, from: Map<string, number>) => { for (const [key, paise] of from) into.set(key, (into.get(key) ?? 0) + paise) }
  let spendPaise = 0
  let typedNotUsedPaise = 0
  let spendWithoutProjectPaise = 0
  for (const month of months) {
    const part = spent.get(month)!
    addCounts(totals, byMonth.get(month)!)
    sum(channelSpend, part.byChannel)
    sum(agencySpend, part.byAgency)
    spendPaise += part.totalPaise
    typedNotUsedPaise += part.typedNotUsedPaise
    spendWithoutProjectPaise += part.withoutProjectPaise
  }
  const label = new Map(settings.channels.map(item => [item.id, item.label]))
  const channelIds = [...new Set([...settings.channels.map(item => item.id), ...channelSpend.keys(), ...byChannel.keys()])]
  return {
    totals: metricsOf(totals, spendPaise),
    months: months.map(month => ({
      month, ...monthly.get(month)!, metaSpendSource: spent.get(month)!.metaSpendSource, typedNotUsedPaise: spent.get(month)!.typedNotUsedPaise,
      metaDaysMissing: spent.get(month)!.metaSpendSource === 'synced' ? daysMissing(month, input.syncedDays?.[month], input.today) : 0,
      // Null when the earlier month is before the data loaded or had nothing to compare with.
      mom: changes(monthly.get(month)!, monthly.get(addMonths(month, -1))!),
      yoy: changes(monthly.get(month)!, monthly.get(addMonths(month, -12))!),
    })),
    channels: channelIds.map(id => ({ channelId: id, label: label.get(id) ?? (id === UNMAPPED ? 'Unmapped sources' : id), ...metricsOf(byChannel.get(id) ?? zero(), channelSpend.get(id) ?? 0) })),
    sources: [...bySource].map(([source, counts]) => ({ source, label: source || 'Unknown source', ...counts })).sort((a, b) => b.revenuePaise - a.revenuePaise || b.leads - a.leads || a.label.localeCompare(b.label)),
    agencies: [...agencySpend].map(([agencyId, paise]) => ({ agencyId, spendPaise: paise })),
    excluded: { ...excluded, typedNotUsedPaise, spendWithoutProjectPaise },
  }
}
