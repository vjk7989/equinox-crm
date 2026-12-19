import { istDay, LEAD_ACTIONS, lastSevenDays, type AdRange } from './metaAdsLib'

export type TreeRange = 'today' | '7d' | '30d'
export type Row = Record<string, unknown>
export type AdStatLite = { adId: string; spend: number; leads: number }
export type TreeNode = { id: string; name: string; status: string; effectiveStatus: string; dailyBudget: number | null; lifetimeBudget: number | null; spend: number; leads: number; cpl: number | null }
export type TreeAd = TreeNode
export type TreeAdset = TreeNode & { ads: TreeAd[] }
export type TreeCampaign = TreeNode & { objective: string; startTime: string; stopTime: string; adsets: TreeAdset[] }

export const CAMPAIGN_FIELDS =
  'id,name,status,effective_status,objective,daily_budget,lifetime_budget,start_time,stop_time,' +
  'adsets.limit(100){id,name,status,effective_status,daily_budget,lifetime_budget,ads.limit(100){id,name,status,effective_status}}'
export const HEALTH_FIELDS = 'account_status,currency,timezone_name,funding_source_details,disable_reason,spend_cap,amount_spent'

const str = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '')
const num = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  return Number.isFinite(parsed) ? parsed : 0
}
const list = (value: unknown): Row[] => (Array.isArray(value) ? (value as Row[]) : [])
const round2 = (value: number): number => Math.round(value * 100) / 100

// Graph returns budgets as minor-unit strings; absent or 0 means "not set at this level".
export const budgetRupees = (value: unknown): number | null => {
  const minor = num(value)
  return minor > 0 ? minor / 100 : null
}

export function rangeOf(range: TreeRange, now: Date): AdRange {
  if (range === '30d') return { from: istDay(new Date(now.getTime() - 29 * 86_400_000)), to: istDay(now) }
  if (range === '7d') return lastSevenDays(now)
  return { from: istDay(now), to: istDay(now) }
}

// Meta reports a lead under both action types for some ads, so take the larger instead of adding.
export function leadsOfActions(actions: unknown): number {
  return Math.max(0, ...list(actions).filter(action => LEAD_ACTIONS.includes(str(action.action_type))).map(action => num(action.value)))
}

export function statsByAd(rows: AdStatLite[]): Map<string, { spend: number; leads: number }> {
  const out = new Map<string, { spend: number; leads: number }>()
  for (const row of rows) {
    const sum = out.get(row.adId) ?? { spend: 0, leads: 0 }
    sum.spend += row.spend
    sum.leads += row.leads
    out.set(row.adId, sum)
  }
  return out
}

const finish = (spend: number, leads: number) => ({ spend: round2(spend), leads, cpl: leads > 0 ? round2(spend / leads) : null })
const base = (raw: Row) => ({
  id: str(raw.id), name: str(raw.name), status: str(raw.status), effectiveStatus: str(raw.effective_status),
  dailyBudget: budgetRupees(raw.daily_budget), lifetimeBudget: budgetRupees(raw.lifetime_budget),
})
const sum = (nodes: { spend: number; leads: number }[]) => finish(nodes.reduce((total, node) => total + node.spend, 0), nodes.reduce((total, node) => total + node.leads, 0))

export function buildTree(campaigns: Row[], stats: Map<string, { spend: number; leads: number }>): TreeCampaign[] {
  return campaigns.map(campaign => {
    const adsets = list((campaign.adsets as Row | undefined)?.data).map(adset => {
      const ads = list((adset.ads as Row | undefined)?.data).map(ad => ({ ...base(ad), ...finish(stats.get(str(ad.id))?.spend ?? 0, stats.get(str(ad.id))?.leads ?? 0) }))
      return { ...base(adset), ...sum(ads), ads }
    })
    return { ...base(campaign), objective: str(campaign.objective), startTime: str(campaign.start_time), stopTime: str(campaign.stop_time), ...sum(adsets), adsets }
  })
}

export function healthOf(raw: Row, tosAccepted: boolean | null) {
  const status = num(raw.account_status)
  const cap = num(raw.spend_cap)
  const funding = raw.funding_source_details
  return {
    accountStatus: status,
    active: status === 1,
    currency: str(raw.currency),
    timezone: str(raw.timezone_name),
    hasFunding: !!funding && typeof funding === 'object' && Object.keys(funding).length > 0,
    // Reads come back in minor units (the amount_spent convention); 0 means no cap.
    spendCap: cap > 0 ? cap / 100 : null,
    amountSpent: num(raw.amount_spent) / 100,
    tosAccepted,
    disableReason: num(raw.disable_reason),
  }
}

export const rupeeText = (amount: number): string => `₹${amount.toLocaleString('en-IN')}`
