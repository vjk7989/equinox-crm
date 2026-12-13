import { createActivity, listAutomaticSends } from '../auth/leadActivities'
import { statusName, type DealStageRules, type LeadStatus } from './leadStatuses'
import { apiVariableValues, blankContext, dealContext, formatVisit, leadContext, renderTemplate, type Template, type TemplateContext, type TemplateTrigger } from './templates'

type Row = Record<string, any>
type Author = { email: string; name: string }

export type WhatsAppTriggerEvent = 'lead_status' | 'deal_stage' | 'new_lead' | 'site_visit_scheduled' | 'site_visit_reminder' | 'payment_due' | 'payment_overdue' | 'cp_registration'
export type FireableEvent = Extract<WhatsAppTriggerEvent, 'new_lead' | 'site_visit_scheduled' | 'cp_registration'>
export type SendFailureReason = 'template_missing' | 'api_disabled' | 'no_phone' | 'log_failed'
export type SendResult = { ok: true; template: Template } | { ok: false; reason: SendFailureReason; message: string }

export const SENT_STATUS = 'Sent (demo)'
export const LOGGED_ONLY_STATUS = 'Logged only (no matching lead)'
export const TRIGGER_LOG_LIMIT = 200

const MAX_REMINDERS_PER_RUN = 10
const OVERDUE_WINDOW_DAYS = 30
const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

const attemptedReminders = new Set<string>()

export function describeTrigger(trigger: TemplateTrigger): string {
  if (trigger.kind === 'new_lead') return trigger.source ? `New lead from ${trigger.source}` : 'New lead created'
  if (trigger.kind === 'cp_registration') return 'Channel partner lead registered'
  if (trigger.kind === 'site_visit') return [trigger.onScheduled ? 'Site visit scheduled' : '', trigger.reminderHours !== null ? `Site visit reminder ${trigger.reminderHours}h before` : ''].filter(Boolean).join(' + ')
  return [trigger.daysBefore !== null ? `Payment due ${trigger.daysBefore === 0 ? 'today' : `${trigger.daysBefore}d before`}` : '', trigger.onOverdue ? 'Payment overdue' : ''].filter(Boolean).join(' + ')
}

// Status and stage mappings come from lead_settings, the single source of truth for them.
export function templateTriggerLabels(template: Template, statuses: LeadStatus[], rules: DealStageRules): string[] {
  const fromStatuses = statuses.filter(status => status.autoTemplateId === template.id).map(status => `Status becomes ${statusName(status, statuses)}`)
  const fromStages = Object.entries(rules).filter(([, rule]) => rule.autoTemplateId === template.id).map(([stage]) => `Stage becomes ${stage}`)
  return [...fromStatuses, ...fromStages, ...(template.triggers ?? []).map(describeTrigger)]
}

export type SendInput = {
  template: Template | undefined
  recordId: string
  context: TemplateContext
  event: WhatsAppTriggerEvent
  triggerLabel: string
  author: Author
  dedupeKey?: string
  unmatched?: boolean
}

const failure = (reason: SendFailureReason, message: string): SendResult => ({ ok: false, reason, message })

// Sends are simulated: nothing leaves the browser, the timeline entry is the record of the send.
export async function sendWhatsAppTemplate(input: SendInput): Promise<SendResult> {
  const { template, recordId, context, event, triggerLabel, author, dedupeKey, unmatched } = input
  if (!template || template.channel !== 'whatsapp') return failure('template_missing', 'Auto-send template was not found, nothing was sent')
  const api = template.api
  if (!api?.enabled || !api.name) return failure('api_disabled', `"${template.name}" is not enabled for API sending, nothing was sent`)
  if (!unmatched && !context.phone.trim()) return failure('no_phone', 'No phone number, WhatsApp not sent')
  const meta = {
    template: template.name,
    via: 'API (demo)',
    automatic: true,
    apiTemplate: api.name,
    language: api.language,
    category: api.category,
    variables: apiVariableValues(template.body, context),
    trigger: triggerLabel,
    triggerKind: event,
    recipient: context.name,
    status: unmatched ? LOGGED_ONLY_STATUS : SENT_STATUS,
    ...(dedupeKey ? { dedupeKey } : {}),
  }
  const logged = await createActivity({ leadId: recordId, kind: 'whatsapp', body: renderTemplate(template.body, context), authorEmail: author.email, authorName: author.name, meta })
  return logged.ok ? { ok: true, template } : failure('log_failed', `Couldn't log the WhatsApp message: ${logged.error}`)
}

export type FireInput = {
  templates: Template[]
  recordId: string
  context: TemplateContext
  author: Author
  notify?: (message: string) => void
  // Lead source, used by the new-lead trigger's optional source filter.
  source?: string
  unmatched?: boolean
}

const matchesEvent = (event: FireableEvent, trigger: TemplateTrigger, source: string): boolean => {
  if (event === 'new_lead') return trigger.kind === 'new_lead' && (!trigger.source || trigger.source === source)
  if (event === 'site_visit_scheduled') return trigger.kind === 'site_visit' && trigger.onScheduled
  return trigger.kind === 'cp_registration'
}

const EVENT_LABELS: Record<FireableEvent, string> = { new_lead: 'New lead created', site_visit_scheduled: 'Site visit scheduled', cp_registration: 'Channel partner lead registered' }

// Entry point for code outside this module, e.g. channel partner registration: fireWhatsAppTrigger('cp_registration', { templates, recordId: lead.id, context: leadContext(lead, []), author, notify })
export async function fireWhatsAppTrigger(event: FireableEvent, input: FireInput): Promise<SendResult[]> {
  const { templates, recordId, context, author, notify, source = '', unmatched } = input
  const matching = templates.filter(template => template.channel === 'whatsapp' && template.triggers?.some(trigger => matchesEvent(event, trigger, source)))
  const results: SendResult[] = []
  for (const template of matching) {
    const label = event === 'new_lead' && source ? `${EVENT_LABELS[event]} (${source})` : EVENT_LABELS[event]
    results.push(await sendWhatsAppTemplate({ template, recordId, context, event, triggerLabel: label, author, unmatched }))
  }
  if (notify && results.length) {
    const sent = results.filter((result): result is Extract<SendResult, { ok: true }> => result.ok)
    const failed = results.find(result => !result.ok)
    if (sent.length) notify(`WhatsApp sent via API (demo): ${sent.map(result => result.template.name).join(', ')}`)
    else if (failed && !failed.ok) notify(failed.message)
  }
  return results
}

const sameName = (left: unknown, right: unknown) => String(left ?? '').trim().toLowerCase() === String(right ?? '').trim().toLowerCase() && String(left ?? '').trim() !== ''

export const findLeadByName = (leads: Row[], name: unknown): Row | undefined => leads.find(lead => sameName(lead.name, name))

type AnnounceScope = { templates: Template[]; leads: Row[]; visits: Row[]; author: Author; notify: (message: string) => void }

export async function announceRecordAdded(table: string, row: Row, scope: AnnounceScope): Promise<void> {
  const { templates, leads, visits, author, notify } = scope
  if (table === 'leads') {
    await fireWhatsAppTrigger('new_lead', { templates, recordId: String(row.id), context: leadContext(row, visits), source: String(row.source ?? ''), author, notify })
    return
  }
  if (table === 'visits' && row.status === 'Scheduled') {
    const lead = findLeadByName(leads, row.lead)
    const context = visitContext(row, lead, [...visits, row])
    await fireWhatsAppTrigger('site_visit_scheduled', { templates, recordId: lead ? String(lead.id) : String(row.id), context, author, notify, unmatched: !lead })
  }
}

function visitContext(visit: Row, lead: Row | undefined, visits: Row[]): TemplateContext {
  const siteVisitDate = formatVisit(String(visit.when ?? ''))
  if (lead) return { ...leadContext(lead, visits), siteVisitDate, project: String(visit.project ?? lead.project ?? '') }
  return blankContext({ name: String(visit.lead ?? ''), project: String(visit.project ?? ''), exec: String(visit.exec ?? ''), siteVisitDate })
}

type Candidate = { key: string; template: Template; event: WhatsAppTriggerEvent; label: string; recordId: string; context: TemplateContext; unmatched: boolean }

export type ReminderInput = { templates: Template[]; leads: Row[]; deals: Row[]; visits: Row[]; payments: Row[]; author: Author; now?: Date }

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()

function collectCandidates(input: ReminderInput, now: Date): Candidate[] {
  const { templates, leads, deals, visits, payments } = input
  const candidates: Candidate[] = []
  const live = templates.filter(template => template.channel === 'whatsapp' && template.api?.enabled && template.triggers?.length)
  for (const template of live) {
    for (const trigger of template.triggers ?? []) {
      if (trigger.kind === 'site_visit' && trigger.reminderHours !== null) {
        const window = trigger.reminderHours * HOUR_MS
        for (const visit of visits) {
          const at = new Date(String(visit.when)).getTime()
          if ((visit.status !== 'Scheduled' && visit.status !== 'Rescheduled') || Number.isNaN(at) || at <= now.getTime() || at - now.getTime() > window) continue
          const lead = findLeadByName(leads, visit.lead)
          candidates.push({ key: `visit-reminder:${visit.id}:${visit.when}:${template.id}:${trigger.id}`, template, event: 'site_visit_reminder', label: `Site visit reminder (${trigger.reminderHours}h before)`, recordId: lead ? String(lead.id) : String(visit.id), context: visitContext(visit, lead, visits), unmatched: !lead })
        }
      }
      if (trigger.kind === 'payment_due') {
        for (const payment of payments) {
          if (payment.status === 'Paid') continue
          const due = new Date(String(payment.due))
          if (Number.isNaN(due.getTime())) continue
          const days = Math.round((startOfDay(due) - startOfDay(now)) / DAY_MS)
          const dueSoon = trigger.daysBefore !== null && days >= 0 && days <= trigger.daysBefore
          const overdue = trigger.onOverdue && days < 0 && days >= -OVERDUE_WINDOW_DAYS
          if (!dueSoon && !overdue) continue
          const person = resolvePayer(payment.customer, leads, deals, visits)
          const event: WhatsAppTriggerEvent = overdue && !dueSoon ? 'payment_overdue' : 'payment_due'
          candidates.push({ key: `${event}:${payment.id}:${payment.due}:${template.id}:${trigger.id}`, template, event, label: event === 'payment_overdue' ? 'Payment overdue' : `Payment due reminder (${trigger.daysBefore}d before)`, recordId: person?.recordId ?? String(payment.id), context: person?.context ?? blankContext({ name: String(payment.customer ?? '') }), unmatched: !person })
        }
      }
    }
  }
  return candidates
}

function resolvePayer(customer: unknown, leads: Row[], deals: Row[], visits: Row[]): { recordId: string; context: TemplateContext } | null {
  const lead = findLeadByName(leads, customer)
  if (lead) return { recordId: String(lead.id), context: leadContext(lead, visits) }
  const deal = deals.find(item => sameName(item.customer, customer))
  return deal ? { recordId: String(deal.id), context: dealContext(deal) } : null
}

// Reminders are derived from data on load, so the timeline entry's dedupeKey is what keeps a reminder from being sent twice.
export async function runScheduledReminders(input: ReminderInput): Promise<number> {
  const fresh = collectCandidates(input, input.now ?? new Date()).filter(candidate => !attemptedReminders.has(candidate.key)).sort((left, right) => left.key.localeCompare(right.key)).slice(0, MAX_REMINDERS_PER_RUN)
  if (!fresh.length) return 0
  fresh.forEach(candidate => attemptedReminders.add(candidate.key))
  const existing = await listAutomaticSends(500)
  if (!existing.ok) {
    fresh.forEach(candidate => attemptedReminders.delete(candidate.key))
    return 0
  }
  const sentKeys = new Set(existing.data.map(entry => entry.meta?.dedupeKey).filter((key): key is string => typeof key === 'string'))
  let sent = 0
  for (const candidate of fresh) {
    if (sentKeys.has(candidate.key)) continue
    const result = await sendWhatsAppTemplate({ template: candidate.template, recordId: candidate.recordId, context: candidate.context, event: candidate.event, triggerLabel: candidate.label, author: input.author, dedupeKey: candidate.key, unmatched: candidate.unmatched })
    if (result.ok) sent += 1
    else if (result.reason === 'log_failed') attemptedReminders.delete(candidate.key)
  }
  return sent
}
