// Pure and browser-safe: no node or firebase imports. Shared by the sync job and the marketing page.
export const AD_ACCOUNT_PATTERN = /^act_\d+$/
export const LEAD_ACTIONS = ['lead', 'onsite_conversion.lead_grouped']
export type AdLevel = 'campaign' | 'adset' | 'ad'
export type AdStat = { date: string; campaignId: string; campaignName: string; adsetId: string; adsetName: string; adId: string; adName: string; spend: number; impressions: number; clicks: number; metaLeads: number }
// siteVisits: the lead's done visits. deals: only deals at a stage that counts as a booking.
export type AdLead = { id: string; created: string; attribution?: { campaignId?: string; adsetId?: string; adId?: string }; siteVisits?: number }
export type AdDeal = { leadId?: string }
export type AdRange = { from: string; to: string }
export type AdSummaryRow = { id: string; name: string; spend: number; metaLeads: number; crmLeads: number; cpl: number | null; siteVisits: number; bookings: number; costPerBooking: number | null }

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const amount = (value: unknown): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export const adAccountIdOf = (raw: unknown): string => (typeof raw === 'string' && AD_ACCOUNT_PATTERN.test(raw.trim()) ? raw.trim() : '')

export function mayRunAdSync(role: string, permissions: unknown): boolean {
  if (role === 'admin') return true
  const list = (permissions as { marketingRoles?: unknown } | null | undefined)?.marketingRoles
  return role.trim() !== '' && Array.isArray(list) && list.some(item => typeof item === 'string' && item.trim() !== '' && item === role)
}

// India calendar date (YYYY-MM-DD) of an instant.
export function istDay(when: Date | string): string {
  const time = new Date(when).getTime()
  return Number.isFinite(time) ? new Date(time + 19_800_000).toISOString().slice(0, 10) : ''
}

// Last 7 India days including today.
export function lastSevenDays(now: Date): AdRange {
  return { from: istDay(new Date(now.getTime() - 6 * 86_400_000)), to: istDay(now) }
}

// One Marketing API insights row -> stored stat; null when it has no date or ad.
export function parseInsightRow(row: unknown): AdStat | null {
  const raw = (row ?? {}) as Record<string, unknown>
  const date = text(raw.date_start)
  const adId = text(raw.ad_id)
  if (!date || !adId) return null
  const actions = Array.isArray(raw.actions) ? (raw.actions as { action_type?: unknown; value?: unknown }[]) : []
  // Meta reports the same lead under both action types for some ads, so take the larger rather than adding.
  const metaLeads = Math.max(0, ...actions.filter(action => LEAD_ACTIONS.includes(text(action?.action_type))).map(action => amount(action.value)))
  return {
    date, adId, adName: text(raw.ad_name), adsetId: text(raw.adset_id), adsetName: text(raw.adset_name), campaignId: text(raw.campaign_id), campaignName: text(raw.campaign_name),
    spend: amount(raw.spend), impressions: amount(raw.impressions), clicks: amount(raw.clicks), metaLeads,
  }
}

const KEYS = { campaign: ['campaignId', 'campaignName'], adset: ['adsetId', 'adsetName'], ad: ['adId', 'adName'] } as const
const divide = (top: number, bottom: number): number | null => (bottom > 0 ? top / bottom : null)

// cpl = spend / crmLeads (leads that reached the CRM), costPerBooking = spend / bookings. Zero divisor gives null.
// Leads count when created inside range (India days); bookings and visits follow those leads.
export function summarize(stats: AdStat[], leads: AdLead[], deals: AdDeal[], range: AdRange, level: AdLevel): AdSummaryRow[] {
  const [idKey, nameKey] = KEYS[level]
  const rows = new Map<string, AdSummaryRow>()
  const row = (id: string, name = ''): AdSummaryRow => {
    let found = rows.get(id)
    if (!found) rows.set(id, (found = { id, name, spend: 0, metaLeads: 0, crmLeads: 0, cpl: null, siteVisits: 0, bookings: 0, costPerBooking: null }))
    if (!found.name && name) found.name = name
    return found
  }
  for (const stat of stats) {
    if (stat.date < range.from || stat.date > range.to) continue
    const target = row(stat[idKey], stat[nameKey])
    target.spend += stat.spend
    target.metaLeads += stat.metaLeads
  }
  const bookedLeads = new Set(deals.map(deal => deal.leadId).filter((id): id is string => !!id))
  for (const lead of leads) {
    const id = text(lead.attribution?.[`${level}Id` as const])
    if (!id) continue
    const day = istDay(lead.created)
    if (!day || day < range.from || day > range.to) continue
    const target = row(id)
    target.crmLeads += 1
    target.siteVisits += lead.siteVisits ?? 0
    if (bookedLeads.has(lead.id)) target.bookings += 1
  }
  for (const target of rows.values()) {
    target.cpl = divide(target.spend, target.crmLeads)
    target.costPerBooking = divide(target.spend, target.bookings)
  }
  return [...rows.values()]
}
