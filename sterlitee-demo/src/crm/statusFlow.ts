import { DEFAULT_LISTS, acceptsId, labelOf, type Lists } from '../../functions/src/crm/listsLib'
import { DEAL_STAGES } from '../data'
import { createActivity } from '../auth/leadActivities'
import { resolveStatus, type LeadStatus } from './leadStatuses'
import { lossNote, lossPatch, type LossChoice } from './lossReason'

type Row = Record<string, any>

export type StatusChangeInput = {
  lead: Row
  nextId: string
  note: string
  // Set when the new status asks for a loss reason.
  loss?: LossChoice | null
  lists?: Lists
  statuses: LeadStatus[]
  author: { email: string; name: string }
  patchLead: (id: string, changes: Row) => void
  notify: (message: string) => void
}



export async function applyStatusChange(input: StatusChangeInput): Promise<void> {
  const { lead, nextId, note, loss = null, lists = DEFAULT_LISTS, statuses, author, patchLead, notify } = input
  const before = resolveStatus(lead.status, statuses)
  const next = statuses.find(status => status.id === nextId)
  if (!next || before.id === next.id) return
  // A move between two loss statuses keeps the original lostAt and lossFrom; a new reason only replaces reason and competitor.
  const stillLost = Boolean(lead.lossReason) && next.needsLossReason === true
  const lossFields = stillLost ? (loss ? { lossReason: loss.reason, lossCompetitor: loss.competitor, lostAt: lead.lostAt, lossFrom: lead.lossFrom } : {}) : lossPatch(loss, Boolean(lead.lossReason), new Date().toISOString(), before.id)
  patchLead(lead.id, { status: next.id, ...lossFields })
  const logged = await createActivity({
    leadId: lead.id,
    kind: 'status',
    body: loss ? lossNote(note, loss, lists) : note.trim(),
    authorEmail: author.email,
    authorName: author.name,
    meta: loss ? { from: before.id, to: next.id, lossReason: loss.reason, lossCompetitor: loss.competitor } : { from: before.id, to: next.id },
  })
  if (!logged.ok) notify(`Status saved, but the timeline entry failed: ${logged.error}`)
}

export type StageChangeInput = {
  deal: Row
  nextStage: string
  note: string
  author: { email: string; name: string }
  patchDeal: (id: string, changes: Row) => void
  notify: (message: string) => void
  // Stage names in notes come from the admin's list; the built-in names when it is omitted.
  lists?: Lists
}

export async function applyStageChange(input: StageChangeInput): Promise<void> {
  const { deal, nextStage, note, author, patchDeal, notify, lists = DEFAULT_LISTS } = input
  const before = String(deal.stage)
  const stageName = (id: string) => labelOf(lists.dealStages, id)
  if (before === nextStage || !acceptsId(DEAL_STAGES, nextStage)) return
  patchDeal(deal.id, { stage: nextStage })
  const logged = await createActivity({
    leadId: deal.id,
    kind: 'status',
    body: note.trim() || `Moved from ${stageName(before)} to ${stageName(nextStage)}`,
    authorEmail: author.email,
    authorName: author.name,
    meta: { from: before, to: nextStage },
  })
  if (!logged.ok) notify(`Stage saved, but the timeline entry failed: ${logged.error}`)
}
