import { CUSTOM_ID } from '../../functions/src/crm/listsLib'
import { SOURCES } from '../data'
import { inrShort } from '../data/util'
import { DEFAULT_PROJECT_INFO_TEMPLATE_ID, PAYMENT_REMINDER_TEMPLATE_ID, SITE_VISIT_TEMPLATE_ID } from './leadStatuses'
import { createSpec, isRecord } from './spec'

export type TemplateChannel = 'whatsapp' | 'email'
export type ApiLanguage = 'en' | 'hi' | 'mr' | 'kn'
export type ApiCategory = 'Marketing' | 'Utility'
export type TemplateApi = { enabled: boolean; name: string; language: ApiLanguage; category: ApiCategory }
// Lead status and deal stage triggers are not stored here: lead_settings owns them (autoTemplateId, dealStageRules).
export type TemplateTrigger =
  | { id: string; kind: 'new_lead'; source: string }
  | { id: string; kind: 'site_visit'; onScheduled: boolean; reminderHours: number | null }
  | { id: string; kind: 'payment_due'; daysBefore: number | null; onOverdue: boolean }
  | { id: string; kind: 'cp_registration' }
  | { id: string; kind: 'missed_call' }
// A location header carries no text or link; the address comes from the bot's brand centre when the template is sent.
export type TemplateHeader = { type: 'text' | 'image' | 'document' | 'video' | 'location'; text?: string; mediaUrl?: string }
export type TemplateButton = { type: 'quick_reply' | 'url' | 'phone'; label: string; value: string }
export type TemplateExtras = { header?: TemplateHeader; footer?: string; buttons?: TemplateButton[]; samples?: string[] }
export type Template = TemplateExtras & { id: string; name: string; channel: TemplateChannel; subject?: string; body: string; updatedBy: string; updatedAt: number; api?: TemplateApi; triggers?: TemplateTrigger[] }
export type WhatsAppProvider = 'meta' | 'gupshup' | 'interakt' | 'wati'
export type WhatsAppConfig = { provider: WhatsAppProvider; senderPhone: string }
export type TemplatesDoc = { templates: Template[]; whatsapp: WhatsAppConfig }
export type TemplateInput = TemplateExtras & { name: string; channel: TemplateChannel; subject: string; body: string; api: TemplateApi; triggers: TemplateTrigger[] }

export const CHANNEL_LABELS: Record<TemplateChannel, string> = { whatsapp: 'WhatsApp', email: 'Email' }
export const MAX_TEMPLATE_NAME = 60
export const MAX_TEMPLATE_BODY = 1500
export const MAX_TEMPLATE_SUBJECT = 200
export const MAX_HEADER_TEXT = 60
export const MAX_FOOTER = 60
export const MAX_BUTTON_LABEL = 25
export const MAX_QUICK_REPLIES = 3
export const MAX_LINK_BUTTONS = 2
export const MAX_PHONE_BUTTONS = 1
export const MAX_BUTTONS = 10
export const BOT_NODE_ID = /^[a-z0-9_-]{1,40}$/
export const MAX_SAMPLE = 100
export const MAX_API_NAME = 512
export const MAX_TRIGGERS_PER_TEMPLATE = 20
export const MIN_REMINDER_HOURS = 1
export const MAX_REMINDER_HOURS = 72
export const MIN_PAYMENT_DAYS = 0
export const MAX_PAYMENT_DAYS = 30
export const API_LANGUAGE_LABELS: Record<ApiLanguage, string> = { en: 'English (en)', hi: 'Hindi (hi)', mr: 'Marathi (mr)', kn: 'Kannada (kn)' }
export const API_CATEGORIES: ApiCategory[] = ['Marketing', 'Utility']
export const PROVIDER_LABELS: Record<WhatsAppProvider, string> = { meta: 'Meta Cloud API', gupshup: 'Gupshup', interakt: 'Interakt', wati: 'WATI' }
export const DEFAULT_WHATSAPP_CONFIG: WhatsAppConfig = { provider: 'meta', senderPhone: '' }
export const BLANK_API: TemplateApi = { enabled: false, name: '', language: 'en', category: 'Utility' }
const API_NAME_PATTERN = /^[a-z][a-z0-9_]*$/
export const PLACEHOLDERS = ['name', 'first_name', 'project', 'config', 'budget', 'executive', 'phone', 'city', 'site_visit_date', 'unit', 'value', 'villa_area', 'facing', 'built_up', 'total_villa_cost', 'per_sqft', 'gst_legal', 'grand_total'] as const

// Merge fields in the text that no template knows; numbered {{1}} variables belong to the provider and are not flagged.
export function unknownPlaceholders(...texts: string[]): string[] {
  const known: readonly string[] = PLACEHOLDERS
  const found = new Set<string>()
  for (const text of texts) for (const match of text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)) if (!/^\d+$/.test(match[1]) && !known.includes(match[1])) found.add(match[1])
  return [...found]
}

export const MAX_TEMPLATES = 200

const DEFAULT_APIS: Record<string, TemplateApi> = {
  [DEFAULT_PROJECT_INFO_TEMPLATE_ID]: { enabled: true, name: 'sterlitee_project_info', language: 'en', category: 'Marketing' },
  [SITE_VISIT_TEMPLATE_ID]: { enabled: true, name: 'sterlitee_site_visit_confirmation', language: 'en', category: 'Utility' },
  'tpl-wa-follow-up': { enabled: true, name: 'sterlitee_follow_up', language: 'en', category: 'Marketing' },
  [PAYMENT_REMINDER_TEMPLATE_ID]: { enabled: true, name: 'sterlitee_payment_reminder', language: 'en', category: 'Utility' },
}

const DEFAULT_TRIGGERS: Record<string, TemplateTrigger[]> = {
  [SITE_VISIT_TEMPLATE_ID]: [{ id: 'trg-seed-site-visit', kind: 'site_visit', onScheduled: true, reminderHours: null }],
}

const preset = (id: string, name: string, channel: TemplateChannel, body: string, subject?: string): Template => ({ id, name, channel, body, ...(subject ? { subject } : {}), updatedBy: 'System', updatedAt: 0, ...(channel === 'whatsapp' ? { api: DEFAULT_APIS[id] ?? BLANK_API, triggers: DEFAULT_TRIGGERS[id] ?? [] } : {}) })

export const COST_SHEET_TEMPLATE_ID = 'tpl-wa-cost-sheet'

export const DEFAULT_TEMPLATES: Template[] = [
  preset(DEFAULT_PROJECT_INFO_TEMPLATE_ID, 'Project info', 'whatsapp', 'Hi {{first_name}}, thank you for your interest in {{project}}. I am {{executive}} from Sterlitee and will share the brochure, pricing and floor plans here. Would you like to visit the site?'),
  preset('tpl-wa-site-visit', 'Site visit confirmation', 'whatsapp', 'Hi {{first_name}}, your site visit to {{project}} is confirmed for {{site_visit_date}}. {{executive}} will receive you at the sales gallery. Call {{executive}} if you need to reschedule.'),
  preset('tpl-wa-follow-up', 'Follow-up after call', 'whatsapp', 'Hi {{first_name}}, it was good speaking with you today about {{project}}. As discussed, I will share the details of the options we discussed. Please let me know a good time to talk again. - {{executive}}'),
  preset('tpl-wa-payment-reminder', 'Payment reminder', 'whatsapp', 'Hi {{first_name}}, this is a gentle reminder that your next payment for {{project}} is due. Please contact {{executive}} if you need the payment details or any help.'),
  preset(COST_SHEET_TEMPLATE_ID, 'Villa cost sheet', 'whatsapp', '{{project}} - Villa {{unit}}\nVilla area: {{villa_area}} sq ft | Facing: {{facing}} | Built-up: {{built_up}} sq ft\nTotal villa cost: {{total_villa_cost}} ({{per_sqft}} per sq ft)\nGST and legal: {{gst_legal}}\nGrand total: {{grand_total}}'),
  preset('tpl-em-brochure', 'Project brochure', 'email', 'Dear {{name}},\n\nThank you for your interest in {{project}}. Please find the project brochure with layouts, amenities and location details.\n\nIf you would like to see the property, I will be happy to arrange a site visit.\n\nRegards,\n{{executive}}\nSterlitee', 'Brochure for {{project}}'),
  preset('tpl-em-site-visit', 'Site visit confirmation', 'email', 'Dear {{name}},\n\nThis is to confirm your site visit to {{project}} on {{site_visit_date}}. {{executive}} will be at the sales gallery to receive you.\n\nPlease reply to this email if you need to change the time.\n\nRegards,\n{{executive}}\nSterlitee', 'Your site visit to {{project}}'),
  preset('tpl-em-cost-sheet', 'Cost sheet', 'email', 'Dear {{name}},\n\nAs discussed, here is the cost sheet for your home at {{project}}. It includes the base price, charges and payment schedule.\n\nPlease call me on your convenience to go through it.\n\nRegards,\n{{executive}}\nSterlitee', 'Cost sheet for {{project}}'),
]

const EMPTY: TemplatesDoc = { templates: DEFAULT_TEMPLATES, whatsapp: DEFAULT_WHATSAPP_CONFIG }

const clipText = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

function clampInteger(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.min(max, Math.max(min, Math.round(value)))
}

export const isValidApiName = (name: string) => name.length <= MAX_API_NAME && API_NAME_PATTERN.test(name)

const slugify = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')

// Templates saved before the API fields existed keep sending: they get a derived name and stay enabled.
function legacyApi(id: string, name: string): TemplateApi {
  const preset = DEFAULT_APIS[id]
  if (preset) return preset
  const slug = slugify(name)
  const derived = ('sterlitee_' + slug).slice(0, MAX_API_NAME).replace(/_+$/, '')
  return { enabled: Boolean(slug), name: slug ? derived : '', language: 'en', category: 'Utility' }
}

function cleanApi(raw: unknown, id: string, name: string): TemplateApi {
  if (!isRecord(raw)) return legacyApi(id, name)
  const apiName = clipText(raw.name, MAX_API_NAME).toLowerCase()
  const valid = isValidApiName(apiName)
  return {
    enabled: raw.enabled === true && valid,
    name: valid ? apiName : '',
    language: raw.language === 'hi' || raw.language === 'mr' || raw.language === 'kn' ? raw.language : 'en',
    category: raw.category === 'Marketing' ? 'Marketing' : 'Utility',
  }
}

// http(s) with a real host and no spaces; new URL alone accepts some forms Meta refuses.
export function isHttpUrl(value: string): boolean {
  if (/\s/.test(value)) return false
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname !== ''
  } catch { return false }
}

// Meta refuses any { or } that is not part of a {{variable}}.
export const hasStrayBraces = (text: string) => /[{}]/.test(text.replace(/\{\{\s*\w+\s*\}\}/g, ''))

const MEDIA_HEADERS = ['image', 'document', 'video']
const clipLine = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ').trim().slice(0, max) : '')

// Header, footer, buttons and samples only exist on WhatsApp templates; bad entries are dropped, not repaired.
export function cleanExtras(raw: Record<string, unknown>): TemplateExtras {
  const out: TemplateExtras = {}
  if (isRecord(raw.header) && raw.header.type === 'location') out.header = { type: 'location' }
  else if (isRecord(raw.header) && (raw.header.type === 'text' || MEDIA_HEADERS.includes(raw.header.type as string))) {
    const type = raw.header.type as TemplateHeader['type']
    const header: TemplateHeader = { type }
    if (type === 'text') header.text = clipLine(raw.header.text, MAX_HEADER_TEXT)
    else header.mediaUrl = clipLine(raw.header.mediaUrl, 500)
    if (header.text || header.mediaUrl) out.header = header
  }
  const footer = clipLine(raw.footer, MAX_FOOTER)
  if (footer) out.footer = footer
  if (Array.isArray(raw.buttons)) {
    const buttons = raw.buttons.filter(isRecord).flatMap((button): TemplateButton[] => {
      const type = button.type
      const label = clipLine(button.label, MAX_BUTTON_LABEL)
      if (!label || (type !== 'quick_reply' && type !== 'url' && type !== 'phone')) return []
      const value = clipLine(button.value, 500)
      // A quick reply's value is the bot step it opens; anything that is not a step id is dropped.
      return [{ type, label, value: type === 'quick_reply' ? (BOT_NODE_ID.test(value) ? value : '') : value }]
    }).slice(0, MAX_BUTTONS)
    if (buttons.length) out.buttons = buttons
  }
  if (Array.isArray(raw.samples)) {
    const samples = raw.samples.map(sample => clipLine(sample, MAX_SAMPLE)).slice(0, 20)
    if (samples.some(Boolean)) out.samples = samples
  }
  return out
}

// One rule for the editor, the kit and the server: up to 3 quick replies, 2 URL, 1 phone, 10 in all, and the quick replies sit together.
export function buttonRuleError(buttons: TemplateButton[]): string {
  if (buttons.some(button => !button.label.trim() || button.label.length > MAX_BUTTON_LABEL)) return `Button labels must be 1 to ${MAX_BUTTON_LABEL} characters`
  if (buttons.length > MAX_BUTTONS) return `At most ${MAX_BUTTONS} buttons`
  const count = (type: TemplateButton['type']) => buttons.filter(button => button.type === type).length
  if (count('quick_reply') > MAX_QUICK_REPLIES) return `At most ${MAX_QUICK_REPLIES} quick-reply buttons`
  if (count('url') > MAX_LINK_BUTTONS) return `At most ${MAX_LINK_BUTTONS} URL buttons`
  if (count('phone') > MAX_PHONE_BUTTONS) return `At most ${MAX_PHONE_BUTTONS} phone button`
  const kinds = buttons.map(button => button.type === 'quick_reply')
  const first = kinds.indexOf(true)
  if (first >= 0 && kinds.lastIndexOf(true) - first + 1 !== count('quick_reply')) return 'Keep the quick replies together, before or after the URL and phone buttons'
  return ''
}

export function validateExtras(input: TemplateExtras): Record<string, string> {
  const errors: Record<string, string> = {}
  const { header, footer, buttons = [] } = input
  if (header?.type === 'text' && (header.text ?? '').length > MAX_HEADER_TEXT) errors.header = `Header must be at most ${MAX_HEADER_TEXT} characters`
  else if (header?.type === 'text' && /[{}]/.test(header.text ?? '')) errors.header = 'A header cannot contain variables or braces'
  else if (header && header.type !== 'text' && header.type !== 'location' && !(/^https:\/\//i.test(header.mediaUrl ?? '') && isHttpUrl(header.mediaUrl ?? ''))) errors.header = 'A media header needs an https:// link'
  if ((footer ?? '').length > MAX_FOOTER) errors.footer = `Footer must be at most ${MAX_FOOTER} characters`
  const rule = buttonRuleError(buttons)
  if (rule) errors.buttons = rule
  else if (buttons.some(button => button.type === 'url' && !isHttpUrl(button.value))) errors.buttons = 'A URL button needs an http(s) link'
  else if (buttons.some(button => button.type === 'phone' && !/^\+?[0-9 ()-]{7,20}$/.test(button.value))) errors.buttons = 'A phone button needs a phone number'
  else if (buttons.some(button => button.type === 'quick_reply' && button.value && !BOT_NODE_ID.test(button.value))) errors.buttons = 'A quick reply can only open a bot step by its id (lowercase letters, numbers, - and _)'
  return errors
}

function cleanTrigger(raw: unknown): TemplateTrigger | null {
  if (!isRecord(raw)) return null
  const id = clipText(raw.id, 60)
  if (!id) return null
  if (raw.kind === 'new_lead') return { id, kind: 'new_lead', source: (SOURCES as readonly string[]).includes(raw.source as string) || (typeof raw.source === 'string' && CUSTOM_ID.test(raw.source)) ? (raw.source as string) : '' }
  if (raw.kind === 'cp_registration') return { id, kind: 'cp_registration' }
  if (raw.kind === 'missed_call') return { id, kind: 'missed_call' }
  if (raw.kind === 'site_visit') {
    const reminderHours = clampInteger(raw.reminderHours, MIN_REMINDER_HOURS, MAX_REMINDER_HOURS)
    return raw.onScheduled === true || reminderHours !== null ? { id, kind: 'site_visit', onScheduled: raw.onScheduled === true, reminderHours } : null
  }
  if (raw.kind === 'payment_due') {
    const daysBefore = clampInteger(raw.daysBefore, MIN_PAYMENT_DAYS, MAX_PAYMENT_DAYS)
    return daysBefore !== null || raw.onOverdue === true ? { id, kind: 'payment_due', daysBefore, onOverdue: raw.onOverdue === true } : null
  }
  return null
}

function cleanTriggers(raw: unknown, id: string): TemplateTrigger[] {
  if (!Array.isArray(raw)) return DEFAULT_TRIGGERS[id] ?? []
  const seen = new Set<string>()
  const triggers: TemplateTrigger[] = []
  for (const item of raw) {
    const trigger = cleanTrigger(item)
    if (!trigger || seen.has(trigger.id) || triggers.length >= MAX_TRIGGERS_PER_TEMPLATE) continue
    seen.add(trigger.id)
    triggers.push(trigger)
  }
  return triggers
}

const PHONE_DIGITS = 10

export function normalizeIndianPhone(value: string): string {
  const digits = value.replace(/\D/g, '')
  const national = digits.length > PHONE_DIGITS && digits.startsWith('91') ? digits.slice(2) : digits.length > PHONE_DIGITS && digits.startsWith('0') ? digits.slice(1) : digits
  return national.slice(0, PHONE_DIGITS)
}

export const isValidIndianPhone = (value: string) => /^[6-9]\d{9}$/.test(value)
export const formatIndianPhone = (value: string) => (value.length === PHONE_DIGITS ? `+91 ${value.slice(0, 5)} ${value.slice(5)}` : value)

function cleanWhatsAppConfig(raw: unknown): WhatsAppConfig {
  if (!isRecord(raw)) return DEFAULT_WHATSAPP_CONFIG
  const provider = (Object.keys(PROVIDER_LABELS) as WhatsAppProvider[]).find(key => key === raw.provider) ?? DEFAULT_WHATSAPP_CONFIG.provider
  const phone = normalizeIndianPhone(typeof raw.senderPhone === 'string' ? raw.senderPhone : '')
  return { provider, senderPhone: isValidIndianPhone(phone) ? phone : '' }
}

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
    const whatsappFields = item.channel === 'whatsapp' ? { api: cleanApi(item.api, id, name), triggers: cleanTriggers(item.triggers, id), ...cleanExtras(item) } : { triggers: cleanTriggers(item.triggers, id) }
    templates.push({ id, name, channel: item.channel, body, ...(item.channel === 'email' && subject ? { subject } : {}), updatedBy: typeof item.updatedBy === 'string' ? item.updatedBy.slice(0, 100) : '', updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : 0, ...whatsappFields })
  }
  return { templates, whatsapp: cleanWhatsAppConfig(raw.whatsapp) }
}

export const TEMPLATES_SPEC = createSpec<TemplatesDoc>({
  storageKey: 'sterlitee.templates',
  empty: EMPTY,
  fromRemote,
  toRemote: doc => ({ version: 2, updatedAt: Date.now(), templates: doc.templates, whatsapp: doc.whatsapp }),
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
  if (input.channel === 'whatsapp') {
    Object.assign(errors, validateApi(input, templates, ignoreId), validateExtras(input))
    if (!errors.body && hasStrayBraces(input.body)) errors.body = 'Body has a stray { or }. Use {{name}} style variables only'
  }
  else {
    const problem = input.triggers.map(triggerProblem).find(Boolean)
    if (problem) errors.triggers = problem
  }
  return errors
}

function validateApi(input: TemplateInput, templates: Template[], ignoreId?: string): Record<string, string> {
  const errors: Record<string, string> = {}
  const { api } = input
  if (api.enabled && !api.name) errors.apiName = 'The provider-approved template name is required to enable API sending'
  else if (api.name && !isValidApiName(api.name)) errors.apiName = 'Use lowercase letters, numbers and underscores, starting with a letter'
  else if (api.name && templates.some(item => item.id !== ignoreId && item.channel === 'whatsapp' && item.api?.name === api.name && item.api.language === api.language)) errors.apiName = 'Another template already uses this API name and language'
  const problem = input.triggers.map(triggerProblem).find(Boolean)
  if (problem) errors.triggers = problem
  return errors
}

export function triggerProblem(trigger: TemplateTrigger): string {
  if (trigger.kind === 'site_visit') {
    if (!trigger.onScheduled && trigger.reminderHours === null) return 'A site visit trigger needs "on scheduling" or a reminder'
    if (trigger.reminderHours !== null && (!Number.isInteger(trigger.reminderHours) || trigger.reminderHours < MIN_REMINDER_HOURS || trigger.reminderHours > MAX_REMINDER_HOURS)) return `Reminder hours must be a whole number from ${MIN_REMINDER_HOURS} to ${MAX_REMINDER_HOURS}`
  }
  if (trigger.kind === 'payment_due') {
    if (trigger.daysBefore === null && !trigger.onOverdue) return 'A payment trigger needs days before the due date or "on overdue"'
    if (trigger.daysBefore !== null && (!Number.isInteger(trigger.daysBefore) || trigger.daysBefore < MIN_PAYMENT_DAYS || trigger.daysBefore > MAX_PAYMENT_DAYS)) return `Days before due must be a whole number from ${MIN_PAYMENT_DAYS} to ${MAX_PAYMENT_DAYS}`
  }
  return ''
}

export const newTemplateId = () => 'tpl-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

export function upsertTemplate(doc: TemplatesDoc, id: string, input: TemplateInput, updatedBy: string): TemplatesDoc {
  if (Object.keys(validateTemplate(input, doc.templates, id)).length) return doc
  const channelFields = input.channel === 'email' ? { subject: input.subject.trim(), triggers: input.triggers.slice(0, MAX_TRIGGERS_PER_TEMPLATE) } : { api: { ...input.api, name: input.api.name.trim() }, triggers: input.triggers.slice(0, MAX_TRIGGERS_PER_TEMPLATE), ...cleanExtras({ header: input.header, footer: input.footer, buttons: input.buttons, samples: input.samples }) }
  const entry: Template = { id, name: input.name.trim(), channel: input.channel, body: input.body, ...channelFields, updatedBy: updatedBy.slice(0, 100), updatedAt: Date.now() }
  if (doc.templates.some(item => item.id === id)) return { ...doc, templates: doc.templates.map(item => (item.id === id ? entry : item)) }
  return doc.templates.length >= MAX_TEMPLATES ? doc : { ...doc, templates: [...doc.templates, entry] }
}

// Triggers live on the template, so removing it removes them. Status and stage mappings are cleared in lead_settings.
export const removeTemplate = (doc: TemplatesDoc, id: string): TemplatesDoc => ({ ...doc, templates: doc.templates.filter(item => item.id !== id) })

export const updateWhatsAppConfig = (doc: TemplatesDoc, changes: Partial<WhatsAppConfig>): TemplatesDoc => ({ ...doc, whatsapp: { ...doc.whatsapp, ...changes } })

export type ApiVariable = { index: number; placeholder: string }

const KNOWN_PLACEHOLDERS: readonly string[] = PLACEHOLDERS
const PLACEHOLDER_PATTERN = /\{\{\s*(\w+)\s*\}\}/g

// Providers number variables by first appearance, and a repeated placeholder reuses its number.
export function apiVariables(body: string): ApiVariable[] {
  const order: string[] = []
  for (const match of body.matchAll(PLACEHOLDER_PATTERN)) if (KNOWN_PLACEHOLDERS.includes(match[1]) && !order.includes(match[1])) order.push(match[1])
  return order.map((placeholder, position) => ({ index: position + 1, placeholder }))
}

export function apiBody(body: string): string {
  const variables = apiVariables(body)
  return body.replace(PLACEHOLDER_PATTERN, (match, key: string) => {
    const found = variables.find(variable => variable.placeholder === key)
    return found ? `{{${found.index}}}` : match
  })
}

export const apiVariableValues = (body: string, context: TemplateContext): string[] => apiVariables(body).map(variable => renderTemplate(`{{${variable.placeholder}}}`, context))

export type TemplateContext = { budgetRange?: string; name: string; phone: string; project: string; config: string; budget: number; exec: string; city: string; siteVisitDate: string; unit: string; value: number; extra?: Record<string, string> }

// Older records may hold the literal text 'undefined' or 'null'; neither is ever shown.
const clean = (value: unknown): string => (value == null || value === 'undefined' || value === 'null' ? '' : String(value))

// A built-in range's id is its label; an admin-added range needs the label map, and without one it is left out rather than shown as an id.
const rangeLabel = (id: string, labels: Record<string, string>) => labels[id] ?? (/^c-[a-z0-9]{4,24}$/.test(id) ? '' : id)

export function leadContext(lead: Record<string, any>, visits: Record<string, any>[], rangeLabels: Record<string, string> = {}): TemplateContext {
  const upcoming = visits.filter(visit => visit.lead === lead.name && (visit.status === 'Scheduled' || visit.status === 'Rescheduled')).sort((a, b) => String(a.when).localeCompare(String(b.when)))[0]
  return { name: String(lead.name ?? ''), phone: String(lead.phone ?? ''), project: String(lead.project ?? ''), config: clean(lead.config), budget: Number(lead.budget) || 0, budgetRange: rangeLabel(clean(lead.budgetRange), rangeLabels), exec: String(lead.exec ?? ''), city: clean(lead.city), siteVisitDate: upcoming ? formatVisit(String(upcoming.when)) : '', unit: '', value: 0 }
}

export const blankContext = (overrides: Partial<TemplateContext>): TemplateContext => ({ name: '', phone: '', project: '', config: '', budget: 0, exec: '', city: '', siteVisitDate: '', unit: '', value: 0, ...overrides })

export const dealContext = (deal: Record<string, any>): TemplateContext => ({ name: String(deal.customer ?? ''), phone: String(deal.phone ?? ''), project: String(deal.project ?? ''), config: '', budget: 0, exec: String(deal.exec ?? ''), city: '', siteVisitDate: '', unit: String(deal.unit ?? ''), value: Number(deal.value) || 0 })

export const formatVisit = (iso: string) => {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })
}

export function renderTemplate(text: string, context: TemplateContext): string {
  const values: Record<string, string> = {
    name: context.name,
    first_name: context.name.trim().split(/\s+/)[0] ?? '',
    project: context.project,
    config: context.config,
    budget: context.budgetRange || (context.budget > 0 ? inrShort(context.budget) : ''),
    executive: context.exec,
    phone: context.phone,
    city: context.city,
    site_visit_date: context.siteVisitDate,
    unit: context.unit,
    value: context.value ? inrShort(context.value) : '',
    villa_area: '', facing: '', built_up: '', total_villa_cost: '', per_sqft: '', gst_legal: '', grand_total: '',
    ...context.extra,
  }
  let emptied = false
  const out = text.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, key)) return match
    const value = values[key]
    if (value === '' || value === 'undefined' || value === 'null' || value === 'NaN') { emptied = true; return '' }
    return value
  })
  // A missing value must leave tidy text: no doubled spaces, no space before punctuation.
  return emptied ? out.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+([,.;:!?])/g, '$1').replace(/[ \t]+\n/g, '\n').trim() : out
}

export const SAMPLE_CONTEXT: TemplateContext = { name: 'Rohan Mehta', phone: '+91 98765 43210', project: 'Sterlitee Regal Park', config: '2BHK', budget: 8500000, exec: 'Shruti Phadke', city: 'Pune', siteVisitDate: '28 Nov 2026, 11:00 AM', unit: 'Tower A · 1204 · 3BHK', value: 12500000 }

// Meta approval, as shown next to a WhatsApp template. `meta` is the wa_templates document for the template's API name and language, when it exists.
export type MetaApproval = { label: string; color: 'green' | 'yellow' | 'red' | 'gray'; status: string; reason: string }
type MetaStatusDoc = { status: string; reason: string }

export function metaApproval(meta: MetaStatusDoc | undefined): MetaApproval {
  if (!meta) return { label: 'Not submitted', color: 'gray', status: '', reason: '' }
  const status = meta.status.toUpperCase()
  if (status === 'APPROVED') return { label: 'Approved', color: 'green', status, reason: '' }
  if (status === 'PENDING' || status === 'IN_APPEAL') return { label: 'Pending', color: 'yellow', status, reason: '' }
  if (status === 'REJECTED') return { label: 'Rejected', color: 'red', status, reason: meta.reason }
  if (status === 'PAUSED' || status === 'DISABLED') return { label: status === 'PAUSED' ? 'Paused' : 'Disabled', color: 'gray', status, reason: meta.reason }
  return { label: status ? status.charAt(0) + status.slice(1).toLowerCase() : 'Not submitted', color: 'gray', status, reason: meta.reason }
}

export const WILL_NOT_SEND = 'Will not send until Meta approves it'
export const NEEDS_RESUBMIT = 'This template is approved at Meta. Changing the text means it must be resubmitted for approval, and Meta may pause it until it is approved again.'

// A trigger on a template Meta has not approved never sends.
export const triggerBlocked = (triggerCount: number, approval: MetaApproval) => triggerCount > 0 && approval.status !== 'APPROVED'
export const approvedBodyEdited = (approval: MetaApproval, savedBody: string, editedBody: string) => approval.status === 'APPROVED' && savedBody.trim() !== editedBody.trim()
