import { DEAL_STAGES } from '../data'
import { createActivity } from '../auth/leadActivities'
import { resolveStatus, statusName, type DealStageRules, type LeadStatus } from './leadStatuses'
import { dealContext, leadContext, renderTemplate, type Template, type TemplateContext } from './templates'

type Row = Record<string, any>

export type StatusChangeInput = {
  lead: Row
  nextId: string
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
  phone?: string
}

async function sendAutoTemplate(input: AutoTemplateInput): Promise<void> {
  const { recordId, templateId, context, templates, author, notify, missingMessage, phone } = input
  if (!templateId) return
  const template = templates.find(item => item.id === templateId && item.channel === 'whatsapp')
  if (!template) {
    if (missingMessage) notify(missingMessage)
    return
  }
  if (phone !== undefined && !phone.trim()) {
    notify('No phone number, WhatsApp not sent')
    return
  }
  const text = renderTemplate(template.body, context)
  const sent = await createActivity({ leadId: recordId, kind: 'whatsapp', body: text, authorEmail: author.email, authorName: author.name, meta: { template: template.name, via: 'API (demo)' } })
  notify(sent.ok ? 'WhatsApp info sent via API (demo)' : `Couldn't log the WhatsApp message: ${sent.error}`)
}

export async function applyStatusChange(input: StatusChangeInput): Promise<void> {
  const { lead, nextId, statuses, templates, visits, author, patchLead, notify } = input
  const before = resolveStatus(lead.status, statuses)
  const next = statuses.find(status => status.id === nextId)
  if (!next || before.id === next.id) return
  patchLead(lead.id, { status: next.id })
  const logged = await createActivity({
    leadId: lead.id,
    kind: 'status',
    body: `Status changed from ${statusName(before.status, statuses)} to ${statusName(next, statuses)}`,
    authorEmail: author.email,
    authorName: author.name,
    meta: { from: before.id, to: next.id },
  })
  if (!logged.ok) notify(`Status saved, but the timeline entry failed: ${logged.error}`)
  await sendAutoTemplate({ recordId: lead.id, templateId: next.autoTemplateId, context: leadContext(lead, visits), templates, author, notify, missingMessage: 'Auto-send template was not found, nothing was sent' })
}

export type StageChangeInput = {
  deal: Row
  nextStage: string
  rules: DealStageRules
  templates: Template[]
  author: { email: string; name: string }
  patchDeal: (id: string, changes: Row) => void
  notify: (message: string) => void
}

export async function applyStageChange(input: StageChangeInput): Promise<void> {
  const { deal, nextStage, rules, templates, author, patchDeal, notify } = input
  const before = String(deal.stage)
  if (before === nextStage || !(DEAL_STAGES as readonly string[]).includes(nextStage)) return
  patchDeal(deal.id, { stage: nextStage })
  const logged = await createActivity({
    leadId: deal.id,
    kind: 'status',
    body: `Stage changed from ${before} to ${nextStage}`,
    authorEmail: author.email,
    authorName: author.name,
    meta: { from: before, to: nextStage },
  })
  if (!logged.ok) notify(`Stage saved, but the timeline entry failed: ${logged.error}`)
  await sendAutoTemplate({ recordId: deal.id, templateId: rules[nextStage]?.autoTemplateId, context: dealContext(deal), templates, author, notify, phone: String(deal.phone ?? '') })
}
