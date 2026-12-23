import { createHash } from 'node:crypto'

// Pure WhatsApp trigger matching, ported from src/crm/whatsappTriggers.ts and src/crm/templates.ts (structural types, no src import).
export type Row = Record<string, unknown>
export type Trigger =
  | { id: string; kind: 'new_lead'; source?: string }
  | { id: string; kind: 'site_visit'; onScheduled?: boolean; reminderHours?: number | null }
  | { id: string; kind: 'payment_due'; daysBefore?: number | null; onOverdue?: boolean }
  | { id: string; kind: 'cp_registration' }
  | { id: string; kind: 'missed_call' }
export type TemplateLite = {
  id: string
  name: string
  channel: string
  body: string
  subject?: string // email only
  header?: { type: 'text' | 'image' | 'document' | 'video' | 'location'; text?: string; mediaUrl?: string }
  buttons?: { type: 'quick_reply' | 'url' | 'phone'; label: string; value: string }[]
  api?: { enabled?: boolean; name?: string; language?: string; category?: string }
  triggers?: Trigger[]
}
export type TriggerEvent = 'new_lead' | 'lead_status' | 'deal_stage' | 'site_visit_scheduled' | 'cp_registration' | 'site_visit_reminder' | 'payment_due' | 'payment_overdue' | 'missed_call'
export type Context = { name: string; phone: string; project: string; config: string; budget: number; exec: string; city: string; siteVisitDate: string; unit: string; value: number }
export type OutboxItem = { id: string; data: Record<string, unknown> }
export type Candidate = { dedupeKey: string; template: TemplateLite; event: TriggerEvent; leadId: string; context: Context; dues?: string[] }

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
const IST_OFFSET_MS = 5.5 * HOUR_MS
const OVERDUE_WINDOW_DAYS = 30
const PLACEHOLDER_PATTERN = /\{\{\s*(\w+)\s*\}\}/g
const KNOWN = ['name', 'first_name', 'project', 'config', 'budget', 'executive', 'phone', 'city', 'site_visit_date', 'unit', 'value', 'villa_area', 'facing', 'built_up', 'total_villa_cost', 'per_sqft', 'gst_legal', 'grand_total']
const UTILITY_EVENTS: TriggerEvent[] = ['missed_call', 'site_visit_scheduled', 'site_visit_reminder', 'payment_due', 'payment_overdue', 'lead_status', 'deal_stage']

export const CP_SOURCE = 'Channel Partner'

export const dedupeKeyOf = (event: TriggerEvent, recordId: string, templateId: string, qualifier: string) => `${event}:${recordId}:${templateId}:${qualifier}`
export const outboxId = (dedupeKey: string) => createHash('sha1').update(dedupeKey).digest('hex')

const text = (value: unknown) => (value == null || value === 'undefined' || value === 'null' ? '' : String(value))

export type Channel = 'whatsapp' | 'email'

// WhatsApp needs the approved API template switched on; an email template just needs a subject and a body (its triggers are the on switch).
export const isLive = (template: TemplateLite | undefined, channel: Channel = 'whatsapp'): template is TemplateLite => {
  if (!template || template.channel !== channel) return false
  if (channel === 'email') return typeof template.subject === 'string' && template.subject.trim() !== '' && typeof template.body === 'string' && template.body.trim() !== ''
  if (template.api?.enabled !== true || !template.api.name) return false
  // Numbered {{1}} variables cannot be filled from a lead, and a send with no parameters is rejected by Meta, so these are manual-only.
  if (typeof template.body === 'string' && /\{\{\s*\d+\s*\}\}/.test(template.body)) {
    console.warn(`Template ${template.id ?? ''} uses numbered variables and is skipped by triggers`)
    return false
  }
  return true
}

export function matchTemplates(templates: TemplateLite[], event: 'new_lead' | 'site_visit_scheduled' | 'cp_registration' | 'missed_call', source = '', channel: Channel = 'whatsapp'): TemplateLite[] {
  return templates.filter(template => isLive(template, channel) && triggersOf(template).some(trigger => {
    if (event === 'new_lead') return trigger.kind === 'new_lead' && (!trigger.source || trigger.source === source)
    if (event === 'site_visit_scheduled') return trigger.kind === 'site_visit' && trigger.onScheduled === true
    if (event === 'missed_call') return trigger.kind === 'missed_call'
    return trigger.kind === 'cp_registration'
  }))
}

// Admin-edited config can hold nulls or a non-array, so only well-formed triggers are used.
const triggersOf = (template: TemplateLite): Trigger[] => (Array.isArray(template.triggers) ? template.triggers.filter(trigger => typeof trigger === 'object' && trigger !== null) : [])

export const templateById = (templates: TemplateLite[], id: unknown, channel: Channel = 'whatsapp'): TemplateLite | undefined => {
  const found = templates.find(template => template?.id === id)
  return isLive(found, channel) ? found : undefined
}

// The admin's explicit category wins; otherwise reminders, payments and status/stage/visit messages are utility and the new-lead follow-up is marketing.
export function categoryOf(template: TemplateLite, event: TriggerEvent): 'marketing' | 'utility' {
  const explicit = String(template.api?.category ?? '').toLowerCase()
  if (explicit === 'marketing' || explicit === 'utility') return explicit
  return UTILITY_EVENTS.includes(event) ? 'utility' : 'marketing'
}

export const blankContext = (overrides: Partial<Context> = {}): Context => ({ name: '', phone: '', project: '', config: '', budget: 0, exec: '', city: '', siteVisitDate: '', unit: '', value: 0, ...overrides })

export const formatVisit = (iso: unknown) => {
  const date = new Date(String(iso ?? ''))
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })
}

export const leadContext = (lead: Row, siteVisitDate = ''): Context => blankContext({ name: text(lead.name), phone: text(lead.phone), project: text(lead.project), config: text(lead.config), budget: Number(lead.budget) || 0, exec: text(lead.exec), city: text(lead.city), siteVisitDate })

export const dealContext = (deal: Row): Context => blankContext({ name: text(deal.customer), phone: text(deal.phone), project: text(deal.project), exec: text(deal.exec), unit: text(deal.unit), value: Number(deal.value) || 0 })

const inrShort = (amount: number) => {
  if (amount >= 1e7) return `₹${(amount / 1e7).toFixed(2).replace(/\.?0+$/, '')} Cr`
  if (amount >= 1e5) return `₹${(amount / 1e5).toFixed(amount % 1e5 === 0 ? 0 : 1).replace(/\.0$/, '')} L`
  return `₹${amount.toLocaleString('en-IN')}`
}

function placeholderValues(context: Context): Record<string, string> {
  return {
    name: context.name, first_name: context.name.trim().split(/\s+/)[0] ?? '', project: context.project, config: context.config,
    budget: context.budget > 0 ? inrShort(context.budget) : '', executive: context.exec, phone: context.phone, city: context.city,
    site_visit_date: context.siteVisitDate, unit: context.unit, value: context.value ? inrShort(context.value) : '',
    villa_area: '', facing: '', built_up: '', total_villa_cost: '', per_sqft: '', gst_legal: '', grand_total: '',
  }
}

export function renderBody(body: string, context: Context): string {
  const values = placeholderValues(context)
  let emptied = false
  const out = body.replace(PLACEHOLDER_PATTERN, (match, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, key)) return match
    if (values[key] === '' || values[key] === 'NaN') { emptied = true; return '' }
    return values[key]
  })
  return emptied ? out.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+([,.;:!?])/g, '$1').replace(/[ \t]+\n/g, '\n').trim() : out
}

// Meta numbers variables by first appearance (a repeat reuses its number) and rejects empty parameters, so a missing value becomes '-'.
export function templateParams(body: string, context: Context): string[] {
  const values = placeholderValues(context)
  const order: string[] = []
  for (const match of body.matchAll(PLACEHOLDER_PATTERN)) if (KNOWN.includes(match[1]) && !order.includes(match[1])) order.push(match[1])
  return order.map(key => {
    // Meta error 132018: no newline, tab or more than 3 consecutive spaces in a parameter.
    const value = values[key].replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim()
    return value && value !== 'NaN' ? value : '-'
  })
}

// The payment editor stores `due` as an ISO instant, seeded rows as YYYY-MM-DD; both mean an IST calendar day.
export function dueDay(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return Number.isNaN(Date.parse(`${raw}T00:00:00Z`)) ? null : raw
  const at = Date.parse(raw)
  return Number.isNaN(at) ? null : new Date(at + IST_OFFSET_MS).toISOString().slice(0, 10)
}

// The sales centre a location header points at (crm_settings.doc.waBot.brand.centre).
export type Brand = { centre?: { name?: string; address?: string; latitude?: number | string; longitude?: number | string } }

// A stray % in admin input must not throw; a Storage-style %2F path keeps only the part after the last slash.
const lastSegment = (url: string) => {
  const raw = (url.split(/[?#]/)[0].split('/').pop() ?? '').trim()
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    // keep the raw segment
  }
  return decoded.split('/').pop() ?? decoded
}
const blank = (value: unknown) => value == null || (typeof value === 'string' && value.trim() === '')

// Header and quick-reply values are only known when the template is saved, so they are resolved here, at send time.
function headerOf(template: TemplateLite, brand?: Brand): { header?: Record<string, unknown>; missing?: 'no_centre' | 'no_media' } {
  const header = template.header
  if (header?.type === 'location') {
    const centre = brand?.centre
    const latitude = Number(centre?.latitude)
    const longitude = Number(centre?.longitude)
    if (!centre || blank(centre.latitude) || blank(centre.longitude) || !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return { missing: 'no_centre' }
    return { header: { type: 'location', latitude, longitude, name: centre.name ?? '', address: centre.address ?? '' } }
  }
  const link = header?.mediaUrl?.trim()
  if (!link) return header?.type === 'document' || header?.type === 'image' ? { missing: 'no_media' } : {}
  if (header?.type === 'document') return { header: { type: 'document', link, filename: lastSegment(link) } }
  if (header?.type === 'image') return { header: { type: 'image', link } }
  return {}
}

export function buildOutbox(candidate: Candidate, now: number, brand?: Brand): OutboxItem {
  const { template, event, leadId, context, dedupeKey, dues } = candidate
  const { header, missing } = headerOf(template, brand)
  const buttons = (Array.isArray(template.buttons) ? template.buttons : []).flatMap((button, index) => (button?.type === 'quick_reply' && typeof button.value === 'string' && button.value.trim() ? [{ index, payload: `n:${button.value.trim()}` }] : []))
  return {
    id: outboxId(dedupeKey),
    data: {
      leadId, category: categoryOf(template, event), ...(dues ? { dues } : {}),
      template: { name: String(template.api?.name), language: template.api?.language || 'en', params: templateParams(template.body, context), ...(header ? { header } : {}), ...(buttons.length ? { buttons } : {}) },
      body: renderBody(template.body, context), dedupeKey, status: missing ? 'held' : 'queued', ...(missing ? { reason: missing } : {}), sendAfter: 0, createdAt: now,
    },
  }
}

// Email ids carry a 'mail:' prefix so the same trigger can queue one item per channel. Subject and body are merged at send time, with the unsubscribe link.
export const mailOutboxId = (dedupeKey: string) => createHash('sha1').update(`mail:${dedupeKey}`).digest('hex')

export function buildMailOutbox(candidate: Candidate, now: number): OutboxItem {
  const { template, event, leadId, context, dedupeKey, dues } = candidate
  return { id: mailOutboxId(dedupeKey), data: { ...(dues ? { dues } : {}), leadId, category: categoryOf(template, event), subject: template.subject ?? '', body: template.body, context, dedupeKey, status: 'queued', sendAfter: 0, createdAt: now } }
}

export type VisitInput = { visit: Row; lead: Row | null }
export type PaymentInput = { payment: Row; payer: { leadId: string; context: Context } | null }
export type ReminderInput = { templates: TemplateLite[]; visits: VisitInput[]; payments: PaymentInput[]; now: number }

const istDay = (ms: number) => Math.floor((ms + IST_OFFSET_MS) / DAY_MS)

export function reminderCandidates(input: ReminderInput): Candidate[] {
  const { visits, payments, now } = input
  const candidates: Candidate[] = []
  for (const template of input.templates.filter(candidate => isLive(candidate, 'whatsapp') || isLive(candidate, 'email'))) {
    for (const trigger of triggersOf(template)) {
      if (trigger.kind === 'site_visit' && typeof trigger.reminderHours === 'number') {
        const window = trigger.reminderHours * HOUR_MS
        for (const { visit, lead } of visits) {
          const at = new Date(String(visit.when)).getTime()
          if ((visit.status !== 'Scheduled' && visit.status !== 'Rescheduled') || Number.isNaN(at) || at <= now || at - now > window || !lead) continue
          const event = 'site_visit_reminder'
          candidates.push({ dedupeKey: dedupeKeyOf(event, text(visit.id), template.id, `${text(visit.when)}:${trigger.id}`), template, event, leadId: text(lead.id), context: leadContext(lead, formatVisit(visit.when)) })
        }
      }
      if (trigger.kind === 'payment_due') {
        for (const { payment, payer } of payments) {
          if (payment.status === 'Paid' || !payer) continue
          const day = dueDay(payment.due)
          if (!day) continue
          const days = Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS) - istDay(now)
          const dueSoon = typeof trigger.daysBefore === 'number' && days >= 0 && days <= trigger.daysBefore
          const overdue = trigger.onOverdue === true && days < 0 && days >= -OVERDUE_WINDOW_DAYS
          if (!dueSoon && !overdue) continue
          const event: TriggerEvent = overdue && !dueSoon ? 'payment_overdue' : 'payment_due'
          candidates.push({ dedupeKey: dedupeKeyOf(event, text(payment.id), template.id, `${day}:${trigger.id}`), template, event, leadId: payer.leadId, context: payer.context, dues: [text(payment.id)] })
        }
      }
    }
  }
  return candidates
}
