// Pure spend-alert rules for Meta campaigns. No I/O; metaSpendWatch feeds it and acts on the result.
export type AlertSettings = {
  enabled: boolean
  dailySpendCap: number
  cplJumpPct: number
  cplBaselineDays: number
  minLeadsForCpl: number
  autoPauseOnCap: boolean
  autoPauseOnCplJump: boolean
}
export type TodayRow = { campaignId: string; campaignName: string; spend: unknown; leads: unknown; status: string }
export type Baseline = { spend: number; leads: number }
export type MetaAlert = { id: string; kind: 'spend-cap' | 'cpl-jump'; campaignId?: string; value: number; threshold: number; text: string }

// NaN, negative, infinite or non-numeric values count as 0.
const clean = (value: unknown): number => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : 0
  return Number.isFinite(n) && n > 0 ? n : 0
}
const inr = (n: number): string => '₹' + Math.round(n).toLocaleString('en-IN')
const isActive = (status: unknown) => String(status ?? '').trim().toUpperCase() === 'ACTIVE'

// One row per campaign: spend and leads add up, the first non-empty name and status win.
function mergeRows(rows: TodayRow[]): TodayRow[] {
  const out = new Map<string, TodayRow>()
  for (const row of rows) {
    const found = out.get(row.campaignId)
    if (!found) {
      out.set(row.campaignId, { ...row, spend: clean(row.spend), leads: clean(row.leads) })
      continue
    }
    found.spend = clean(found.spend) + clean(row.spend)
    found.leads = clean(found.leads) + clean(row.leads)
    if (!found.campaignName) found.campaignName = row.campaignName
    if (!String(found.status ?? '').trim()) found.status = row.status
  }
  return [...out.values()]
}

export function evaluateAlerts(input: {
  today: TodayRow[]
  baseline: Map<string, Baseline>
  settings: AlertSettings
  alreadySent: Set<string>
  istDay: string
}): { alerts: MetaAlert[]; toPause: string[] } {
  const { settings, alreadySent, istDay } = input
  const none = { alerts: [] as MetaAlert[], toPause: [] as string[] }
  if (!settings.enabled) return none
  const today = mergeRows(Array.isArray(input.today) ? input.today.filter(row => row && typeof row === 'object') : [])
  const alerts: MetaAlert[] = []
  const pause = new Set<string>()
  const activeIds = today.filter(row => isActive(row.status)).map(row => row.campaignId)

  const cap = clean(settings.dailySpendCap)
  const total = today.reduce((sum, row) => sum + clean(row.spend), 0)
  const capId = `${istDay}_spend-cap_account`
  if (cap > 0 && total >= cap && !alreadySent.has(capId)) {
    alerts.push({ id: capId, kind: 'spend-cap', value: total, threshold: cap, text: `Today's Meta spend ${inr(total)} passed your ${inr(cap)} limit.` })
    if (settings.autoPauseOnCap) activeIds.forEach(id => pause.add(id))
  }

  const jump = clean(settings.cplJumpPct)
  const minLeads = clean(settings.minLeadsForCpl)
  for (const row of today) {
    const id = `${istDay}_cpl-jump_${row.campaignId}`
    if (alreadySent.has(id)) continue
    const base = input.baseline.get(row.campaignId)
    const baseLeads = clean(base?.leads)
    if (!base || baseLeads <= 0) continue
    const baseCpl = clean(base.spend) / baseLeads
    if (baseCpl <= 0) continue
    const spend = clean(row.spend)
    const leads = clean(row.leads)
    const name = row.campaignName || row.campaignId
    let alert: MetaAlert | undefined
    if (leads > 0 && leads >= minLeads) {
      const cpl = spend / leads
      const limit = baseCpl * (1 + jump / 100)
      if (cpl > limit) alert = { id, kind: 'cpl-jump', campaignId: row.campaignId, value: cpl, threshold: limit, text: `${name}: cost per lead is ${inr(cpl)} today, up from a usual ${inr(baseCpl)} (more than ${jump}% higher).` }
    } else if (leads === 0 && spend >= 2 * baseCpl) {
      alert = { id, kind: 'cpl-jump', campaignId: row.campaignId, value: spend, threshold: 2 * baseCpl, text: `${name}: ${inr(spend)} spent today with no leads. A lead usually costs ${inr(baseCpl)}.` }
    }
    if (!alert) continue
    alerts.push(alert)
    if (settings.autoPauseOnCplJump && isActive(row.status)) pause.add(row.campaignId)
  }
  return { alerts, toPause: [...pause] }
}

// Sums the `days` most recent distinct dates present in the docs. A doc without campaignId is mapped through its adId.
export function baselineFromStats(
  statDocs: { date?: unknown; campaignId?: unknown; adId?: unknown; spend?: unknown; metaLeads?: unknown }[],
  campaignOfAd: Map<string, string>,
  days: number,
): Map<string, Baseline> {
  const docs = (Array.isArray(statDocs) ? statDocs : []).filter(doc => doc && typeof doc.date === 'string')
  const keep = new Set([...new Set(docs.map(doc => doc.date as string))].sort().reverse().slice(0, Math.max(0, Math.floor(clean(days)))))
  const out = new Map<string, Baseline>()
  for (const doc of docs) {
    if (!keep.has(doc.date as string)) continue
    const campaignId = (typeof doc.campaignId === 'string' && doc.campaignId) || campaignOfAd.get(String(doc.adId ?? '')) || ''
    if (!campaignId) continue
    const found = out.get(campaignId) ?? { spend: 0, leads: 0 }
    found.spend += clean(doc.spend)
    found.leads += clean(doc.metaLeads)
    out.set(campaignId, found)
  }
  return out
}
