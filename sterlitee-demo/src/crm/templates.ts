import { inrShort } from '../data/util'
import { DEFAULT_PROJECT_INFO_TEMPLATE_ID } from './leadStatuses'
import { createSpec, isRecord } from './spec'

export type TemplateChannel = 'whatsapp' | 'email'
export type Template = { id: string; name: string; channel: TemplateChannel; subject?: string; body: string; updatedBy: string; updatedAt: number }
export type TemplatesDoc = { templates: Template[] }
export type TemplateInput = { name: string; channel: TemplateChannel; subject: string; body: string }

export const CHANNEL_LABELS: Record<TemplateChannel, string> = { whatsapp: 'WhatsApp', email: 'Email' }
export const MAX_TEMPLATE_NAME = 60
export const MAX_TEMPLATE_BODY = 1500
export const MAX_TEMPLATE_SUBJECT = 150
export const PLACEHOLDERS = ['name', 'first_name', 'project', 'config', 'budget', 'executive', 'phone', 'city', 'site_visit_date', 'unit', 'value'] as const

const MAX_TEMPLATES = 200

const preset = (id: string, name: string, channel: TemplateChannel, body: string, subject?: string): Template => ({ id, name, channel, body, ...(subject ? { subject } : {}), updatedBy: 'System', updatedAt: 0 })

export const DEFAULT_TEMPLATES: Template[] = [
  preset(DEFAULT_PROJECT_INFO_TEMPLATE_ID, 'Project info', 'whatsapp', 'Hi {{first_name}}, thank you for your interest in {{project}}. We have {{config}} homes that fit a budget of {{budget}}. I am {{executive}} from Sterlitee Realty and will share the brochure, pricing and floor plans here. Would you like to visit the site?'),
  preset('tpl-wa-site-visit', 'Site visit confirmation', 'whatsapp', 'Hi {{first_name}}, your site visit to {{project}} is confirmed for {{site_visit_date}}. {{executive}} will receive you at the sales gallery. Call {{executive}} if you need to reschedule.'),
  preset('tpl-wa-follow-up', 'Follow-up after call', 'whatsapp', 'Hi {{first_name}}, it was good speaking with you today about {{project}}. As discussed, I will share the details for the {{config}} options. Please let me know a good time to talk again. - {{executive}}'),
  preset('tpl-wa-payment-reminder', 'Payment reminder', 'whatsapp', 'Hi {{first_name}}, this is a gentle reminder that your next payment for {{project}} is due. Please contact {{executive}} if you need the payment details or any help.'),
  preset('tpl-em-brochure', 'Project brochure', 'email', 'Dear {{name}},\n\nThank you for your interest in {{project}}. Please find the project brochure with {{config}} layouts, amenities and location details.\n\nIf you would like to see the property, I will be happy to arrange a site visit.\n\nRegards,\n{{executive}}\nSterlitee Realty', 'Brochure for {{project}}'),
  preset('tpl-em-site-visit', 'Site visit confirmation', 'email', 'Dear {{name}},\n\nThis is to confirm your site visit to {{project}} on {{site_visit_date}}. {{executive}} will be at the sales gallery to receive you.\n\nPlease reply to this email if you need to change the time.\n\nRegards,\n{{executive}}\nSterlitee Realty', 'Your site visit to {{project}}'),
  preset('tpl-em-cost-sheet', 'Cost sheet', 'email', 'Dear {{name}},\n\nAs discussed, here is the cost sheet for a {{config}} home at {{project}}, in line with your budget of {{budget}}. It includes the base price, charges and payment schedule.\n\nPlease call me on your convenience to go through it.\n\nRegards,\n{{executive}}\nSterlitee Realty', 'Cost sheet for {{project}}'),
]

const EMPTY: TemplatesDoc = { templates: DEFAULT_TEMPLATES }

function fromRemote(raw: unknown): TemplatesDoc {
  if (!isRecord(raw) || !Array.isArray(raw.templates)) return EMPTY
  const seen = new Set<string>()
  const templates: Template[] = []
  for (const item of raw.templates) {
    if (!isRecord(item) || templates.length >= MAX_TEMPLATES) continue
    const id = typeof item.id === 'string' ? item.id.trim().slice(0, 60) : ''
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, MAX_TEMPLATE_NAME) : ''
    const body = typeof item.body === 'string' ? item.body.slice(0, MAX_TEMPLATE_BODY) : ''
    if (!id || !name || !body || seen.has(id) || (item.channel !== 'whatsapp' && item.channel !== 'email')) continue
    seen.add(id)
    const subject = typeof item.subject === 'string' ? item.subject.trim().slice(0, MAX_TEMPLATE_SUBJECT) : ''
    templates.push({ id, name, channel: item.channel, body, ...(item.channel === 'email' && subject ? { subject } : {}), updatedBy: typeof item.updatedBy === 'string' ? item.updatedBy.slice(0, 100) : '', updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : 0 })
  }
  return { templates }
}

export const TEMPLATES_SPEC = createSpec<TemplatesDoc>({
  storageKey: 'sterlitee.templates',
  empty: EMPTY,
  fromRemote,
  toRemote: doc => ({ version: 1, updatedAt: Date.now(), templates: doc.templates }),
})

export function validateTemplate(input: TemplateInput, templates: Template[], ignoreId?: string): Record<string, string> {
  const errors: Record<string, string> = {}
  const name = input.name.trim()
  if (!name) errors.name = 'Name is required'
  else if (name.length > MAX_TEMPLATE_NAME) errors.name = `Name must be at most ${MAX_TEMPLATE_NAME} characters`
  else if (templates.some(item => item.id !== ignoreId && item.channel === input.channel && item.name.toLowerCase() === name.toLowerCase())) errors.name = 'A template with this name already exists for this channel'
  if (!input.body.trim()) errors.body = 'Body is required'
  else if (input.body.length > MAX_TEMPLATE_BODY) errors.body = `Body must be at most ${MAX_TEMPLATE_BODY} characters`
  if (input.channel === 'email') {
    if (!input.subject.trim()) errors.subject = 'Subject is required for email templates'
    else if (input.subject.trim().length > MAX_TEMPLATE_SUBJECT) errors.subject = `Subject must be at most ${MAX_TEMPLATE_SUBJECT} characters`
  }
  return errors
}

export const newTemplateId = () => 'tpl-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

export function upsertTemplate(doc: TemplatesDoc, id: string, input: TemplateInput, updatedBy: string): TemplatesDoc {
  if (Object.keys(validateTemplate(input, doc.templates, id)).length) return doc
  const entry: Template = { id, name: input.name.trim(), channel: input.channel, body: input.body, ...(input.channel === 'email' ? { subject: input.subject.trim() } : {}), updatedBy: updatedBy.slice(0, 100), updatedAt: Date.now() }
  if (doc.templates.some(item => item.id === id)) return { templates: doc.templates.map(item => (item.id === id ? entry : item)) }
  return doc.templates.length >= MAX_TEMPLATES ? doc : { templates: [...doc.templates, entry] }
}

export const removeTemplate = (doc: TemplatesDoc, id: string): TemplatesDoc => ({ templates: doc.templates.filter(item => item.id !== id) })

export type TemplateContext = { name: string; phone: string; project: string; config: string; budget: number; exec: string; city: string; siteVisitDate: string; unit: string; value: number }

export function leadContext(lead: Record<string, any>, visits: Record<string, any>[]): TemplateContext {
  const upcoming = visits.filter(visit => visit.lead === lead.name && (visit.status === 'Scheduled' || visit.status === 'Rescheduled')).sort((a, b) => String(a.when).localeCompare(String(b.when)))[0]
  return { name: String(lead.name ?? ''), phone: String(lead.phone ?? ''), project: String(lead.project ?? ''), config: String(lead.config ?? ''), budget: Number(lead.budget) || 0, exec: String(lead.exec ?? ''), city: String(lead.city ?? ''), siteVisitDate: upcoming ? formatVisit(String(upcoming.when)) : '', unit: '', value: 0 }
}

export const dealContext = (deal: Record<string, any>): TemplateContext => ({ name: String(deal.customer ?? ''), phone: String(deal.phone ?? ''), project: String(deal.project ?? ''), config: '', budget: 0, exec: String(deal.exec ?? ''), city: '', siteVisitDate: '', unit: String(deal.unit ?? ''), value: Number(deal.value) || 0 })

const formatVisit = (iso: string) => {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })
}

export function renderTemplate(text: string, context: TemplateContext): string {
  const values: Record<string, string> = {
    name: context.name,
    first_name: context.name.trim().split(/\s+/)[0] ?? '',
    project: context.project,
    config: context.config,
    budget: context.budget ? inrShort(context.budget) : '',
    executive: context.exec,
    phone: context.phone,
    city: context.city,
    site_visit_date: context.siteVisitDate,
    unit: context.unit,
    value: context.value ? inrShort(context.value) : '',
  }
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key: string) => (key in values ? values[key] : match))
}

export const SAMPLE_CONTEXT: TemplateContext = { name: 'Rohan Mehta', phone: '+91 98765 43210', project: 'Sterlitee Regal Park', config: '2BHK', budget: 8500000, exec: 'Shruti Phadke', city: 'Pune', siteVisitDate: '28 Nov 2026, 11:00 AM', unit: 'Tower A · 1204 · 3BHK', value: 12500000 }
