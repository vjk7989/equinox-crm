import { DEFAULT_LISTS, acceptsId, labelOf, type Lists } from '../../functions/src/crm/listsLib'
import { DEAL_STAGES } from '../data'
import { createActivity } from '../auth/leadActivities'
import { resolveStatus, statusName, type DealStageRules, type LeadStatus } from './leadStatuses'
import { dealContext, leadContext, type Template, type TemplateContext } from './templates'
import { sendWhatsAppTemplate } from './whatsappTriggers'

type Row = Record<string, any>

export type StatusChangeInput = {
  lead: Row
  nextId: string
  note: string
  statuses: LeadStatus[]
  templates: Template[]
  visits: Row[]
  author: { email: string; name: string }
  patchLead: (id: string, changes: Row) => void
  notify: (message: string) => void
}

type AutoTemplateInput = {
  recordId: string
  templateId?: string
  context: TemplateContext
  templates: Template[]
  author: { email: string; name: string }
  notify: (message: string) => void
  missingMessage?: string
  event: 'lead_status' | 'deal_stage'
  triggerLabel: string
}

async function sendAutoTemplate(input: AutoTemplateInput): Promise<void> {
  const { recordId, templateId, context, templates, author, notify, missingMessage, event, triggerLabel } = input
  if (!templateId) return
  const template = templates.find(item => item.id === templateId && item.channel === 'whatsapp')
  if (!template) {
    if (missingMessage) notify(missingMessage)
    return
  }
  const sent = await sendWhatsAppTemplate({ template, recordId, context, event, triggerLabel, author })
  notify(sent.ok ? `WhatsApp "${template.name}" sent via API (demo)` : sent.message)
}

export async function applyStatusChange(input: StatusChangeInput): Promise<void> {
  const { lead, nextId, note, statuses, templates, visits, author, patchLead, notify } = input
  const before = resolveStatus(lead.status, statuses)
  const next = statuses.find(status => status.id === nextId)
  if (!next || before.id === next.id) return
  patchLead(lead.id, { status: next.id })
  const logged = await createActivity({
    leadId: lead.id,
    kind: 'status',
    body: note.trim(),
    authorEmail: author.email,
    authorName: author.name,
    meta: { from: before.id, to: next.id },
  })
  if (!logged.ok) notify(`Status saved, but the timeline entry failed: ${logged.error}`)
  await sendAutoTemplate({ recordId: lead.id, templateId: next.autoTemplateId, context: leadContext(lead, visits), templates, author, notify, missingMessage: 'Auto-send template was not found, nothing was sent', event: 'lead_status', triggerLabel: `Lead status: ${statusName(next, statuses)}` })
}

export type StageChangeInput = {
  deal: Row
  nextStage: string
  note: string
  rules: DealStageRules
  templates: Template[]
  author: { email: string; name: string }
  patchDeal: (id: string, changes: Row) => void
  notify: (message: string) => void
  // Stage names in notes come from the admin's list; the built-in names when it is omitted.
  lists?: Lists
}

export async function applyStageChange(input: StageChangeInput): Promise<void> {
  const { deal, nextStage, note, rules, templates, author, patchDeal, notify, lists = DEFAULT_LISTS } = input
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
  await sendAutoTemplate({ recordId: deal.id, templateId: rules[nextStage]?.autoTemplateId, context: dealContext(deal), templates, author, notify, event: 'deal_stage', triggerLabel: `Deal stage: ${stageName(nextStage)}` })
}
