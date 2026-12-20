import { labelOf } from '../../functions/src/crm/listsLib'
import type { Lists } from '../../functions/src/crm/listsLib'
import { resolveStatus, statusName, type LeadStatus } from './leadStatuses'
import { isArchived } from './leadViews'
import { COMPETITORS_LIST, LOSS_REASONS_LIST } from './lossReason'

type Row = Record<string, any>

export type LossPeriod = 30 | 90 | 365 | 'all'
export type Tally = { key: string; label: string; count: number }
export type LossGroup = Tally & { reasons: Tally[]; leadIds: string[] }
export type LossDimension = 'source' | 'executive' | 'stage'
export type LossReport = { total: number; reasons: Tally[]; competitors: Tally[]; groups: Record<LossDimension, LossGroup[]> }

const DAY_MS = 86_400_000
export const NO_REASON = 'none'
export const withoutReasonCount = (report: LossReport): number => report.reasons.find(item => item.key === NO_REASON)?.count ?? 0

const tally = (map: Map<string, number>, label: (key: string) => string): Tally[] =>
  [...map].map(([key, count]) => ({ key, label: label(key), count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))

// Lost leads are those sitting in a status flagged "ask for a loss reason"; archived leads never count.
// The period filters on lostAt, so a lead lost before reasons were recorded only shows under "All time".
export function buildLossReport(input: { leads: Row[]; statuses: LeadStatus[]; lists: Lists; period: LossPeriod; now: number }): LossReport {
  const { leads, statuses, lists, period, now } = input
  const reasonLabel = (key: string) => (key === NO_REASON ? 'No reason recorded' : labelOf(lists.custom[LOSS_REASONS_LIST]?.items ?? [], key))
  const reasons = new Map<string, number>()
  const competitors = new Map<string, number>()
  const buckets: Record<LossDimension, Map<string, { count: number; reasons: Map<string, number>; leadIds: string[] }>> = { source: new Map(), executive: new Map(), stage: new Map() }
  let total = 0
  const stageLabels = new Map<string, string>()
  for (const lead of leads) {
    if (isArchived(lead)) continue
    const status = resolveStatus(lead.status, statuses).status
    if (!status?.needsLossReason) continue
    if (period !== 'all') {
      const lost = new Date(String(lead.lostAt || '')).getTime()
      if (!Number.isFinite(lost) || lost > now || now - lost > period * DAY_MS) continue
    }
    total++
    const reason = String(lead.lossReason ?? '').trim() || NO_REASON
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1)
    if (lead.lossCompetitor) competitors.set(String(lead.lossCompetitor), (competitors.get(String(lead.lossCompetitor)) ?? 0) + 1)
    const from = lead.lossFrom ? resolveStatus(lead.lossFrom, statuses).status : null
    const stage = from ?? status
    stageLabels.set(stage.id, statusName(stage, statuses))
    const keys: Record<LossDimension, string> = { source: String(lead.source || 'Unknown'), executive: String(lead.exec || 'Unassigned'), stage: stage.id }
    for (const dimension of Object.keys(keys) as LossDimension[]) {
      const bucket = buckets[dimension].get(keys[dimension]) ?? { count: 0, reasons: new Map<string, number>(), leadIds: [] }
      bucket.count++
      bucket.reasons.set(reason, (bucket.reasons.get(reason) ?? 0) + 1)
      bucket.leadIds.push(String(lead.id))
      buckets[dimension].set(keys[dimension], bucket)
    }
  }
  const groups = (dimension: LossDimension): LossGroup[] => [...buckets[dimension]]
    .map(([key, bucket]) => ({ key, label: dimension === 'stage' ? stageLabels.get(key) ?? key : key, count: bucket.count, reasons: tally(bucket.reasons, reasonLabel), leadIds: bucket.leadIds }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
  return {
    total,
    reasons: tally(reasons, reasonLabel),
    competitors: tally(competitors, key => labelOf(lists.custom[COMPETITORS_LIST]?.items ?? [], key)).slice(0, 5),
    groups: { source: groups('source'), executive: groups('executive'), stage: groups('stage') },
  }
}
