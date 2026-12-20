import { SOURCES } from '../data'
import { BLANK_API, BOT_NODE_ID, buttonRuleError, hasStrayBraces, isHttpUrl, MAX_TEMPLATES, MAX_TEMPLATE_NAME, PLACEHOLDERS, upsertTemplate, validateTemplate, type Template, type ApiLanguage, type TemplateExtras, type TemplateInput, type TemplateTrigger, type TemplatesDoc } from './templates'
import { MAX_TEMPLATE_BODY } from './templates'

export type KitChannel = 'whatsapp' | 'email'
export type KitHeaderType = 'none' | 'text' | 'image' | 'video' | 'document' | 'location'
export type KitButton = { type: 'quick_reply' | 'url' | 'phone'; label: string; value: string }
export type KitTrigger = { event: string; value: string }
// Fields an update leaves alone when the kit leaves them blank; the literal (none) clears them instead.
export type KitField = 'header' | 'footer' | 'buttons' | 'samples' | 'triggers'
export type KitTemplate = {
  channel: KitChannel
  name: string
  category: 'marketing' | 'utility'
  language: string
  subject: string
  body: string
  headerType: KitHeaderType
  headerText: string
  headerMediaUrl: string
  footer: string
  buttons: KitButton[]
  samples: string[]
  triggers: KitTrigger[]
  unset: KitField[]
  // Body still has {{1}}-style variables, so triggers cannot fill it.
  numbered: boolean
}
export type KitRow = { row: number; template: KitTemplate }
export type KitResult = { valid: KitRow[]; invalid: { row: number; errors: string[] }[] }

export const KIT_COLUMNS = ['channel', 'name', 'category', 'language', 'subject', 'body', 'samples', 'fields', 'header_type', 'header_text', 'header_media_url', 'footer', 'buttons', 'triggers'] as const
export const KIT_LANGUAGES = ['en', 'hi', 'mr', 'kn']
export const KIT_UPDATE_HELP = 'When a row updates an existing template, a blank cell (or a missing JSON key) keeps the current header, footer, buttons, samples and triggers. Write (none) in the cell to clear it. The fields column lists CRM field names, one per {{1}}, {{2}}…, so triggers can fill the variables.'
export const KIT_TRIGGER_EVENTS = ['new_lead', 'site_visit', 'payment_due', 'cp_registration', 'missed_call', 'status']
export const META_NAME = /^[a-z0-9_]{1,512}$/
export const MAX_KIT_BODY = 1024
export const MAX_KIT_HEADER = 60
export const MAX_KIT_FOOTER = 60
export const MAX_KIT_BUTTON = 25
export const MAX_KIT_SUBJECT = 200

export const SAMPLE_KIT_CSV = [
  KIT_COLUMNS.join(','),
  'whatsapp,welcome_visit,utility,en,,"Hi {{1}}, thank you for your interest in {{2}}. Tap below to book a private site visit.",Rohan|Regal Park,first_name|project,text,Welcome,,Sterlitee Regal Park,Book a visit|Talk to us,new_lead:Website',
  'whatsapp,brochure_hi,marketing,hi,,"नमस्ते {{1}}, रीगल पार्क का ब्रोशर देखें, अपने सपनों का घर पाएं।",Rohan,first_name,none,,,,Brochure=https://heyzine.com/sterliteeregalpark,',
  'email,visit_reminder,utility,en,"Your visit to {{project}} is tomorrow","Hello {{first_name}},\nWe look forward to seeing you at {{project}}.",,,,,,,,site_visit:reminder',
].join('\r\n')

// RFC 4180 reader: quoted fields, doubled quotes, embedded commas and newlines, CRLF or LF, optional BOM.
export function parseCsv(text: string): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++ } else quoted = false
      } else field += ch
    } else if (ch === '"' && field === '') quoted = true
    else if (ch === ',') { row.push(field); field = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(field); field = ''
      rows.push(row); row = []
    } else field += ch
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row) }
  return rows.filter(cells => cells.some(cell => cell.trim() !== ''))
}

const str = (value: unknown) => (value == null ? '' : Array.isArray(value) ? value.join('|') : String(value)).trim()
// UTF-16 units, the way Meta and the server count.
const chars = (text: string) => text.length
const NONE = '(none)'
const isNone = (text: string) => text.toLowerCase() === NONE
const toRecords = (text: string, kind: 'csv' | 'json'): Record<string, string>[] | string => {
  if (kind === 'json') {
    let data: unknown
    try { data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) } catch { return 'The file is not valid JSON' }
    const list = Array.isArray(data) ? data : data && typeof data === 'object' && Array.isArray((data as { templates?: unknown }).templates) ? (data as { templates: unknown[] }).templates : null
    if (!list) return 'Expected a JSON array of templates'
    return list.map(item => Object.fromEntries(Object.entries(item && typeof item === 'object' ? item : {}).map(([key, value]) => [key.trim().toLowerCase(), str(value)])))
  }
  const [head, ...rest] = parseCsv(text)
  if (!head) return 'The file is empty'
  const keys = head.map(cell => cell.trim().toLowerCase())
  return rest.map(cells => Object.fromEntries(keys.map((key, index) => [key, str(cells[index])])))
}

// Plain "Label" is a quick reply that opens the menu; "qr:Label=nodeId" opens that bot step; "Label=https://…" is a link and "Label=+91…" a phone button.
function parseButtons(raw: string, errors: string[]): KitButton[] {
  const buttons = raw.split('|').map(part => part.trim()).filter(Boolean).map((part): KitButton => {
    const quick = /^qr:/i.test(part)
    const text = quick ? part.slice(3).trim() : part
    const at = text.indexOf('=')
    if (at < 0) return { type: 'quick_reply', label: text, value: '' }
    const value = text.slice(at + 1).trim()
    const label = text.slice(0, at).trim()
    if (quick) return { type: 'quick_reply', label, value }
    return { type: /^https?:\/\//i.test(value) ? 'url' : 'phone', label, value }
  })
  const rule = buttonRuleError(buttons)
  if (rule) errors.push(rule)
  for (const button of buttons) {
    if (button.type === 'quick_reply' && button.value && !BOT_NODE_ID.test(button.value)) errors.push(`Button "${button.label}" opens a bot step by id: use lowercase letters, numbers, - and _`)
    if (button.type === 'url' && !isHttpUrl(button.value)) errors.push(`Button "${button.label}" needs a valid http(s) URL`)
    if (button.type === 'phone' && !/^\+?[0-9 ()-]{7,20}$/.test(button.value)) errors.push(`Button "${button.label}" needs an http(s) URL or a phone number`)
  }
  return buttons
}

function parseTriggers(raw: string, errors: string[]): KitTrigger[] {
  return raw.split(';').map(part => part.trim()).filter(Boolean).map(part => {
    const at = part.indexOf(':')
    const event = (at < 0 ? part : part.slice(0, at)).trim()
    if (!KIT_TRIGGER_EVENTS.includes(event)) errors.push(`Unknown trigger event "${event}"`)
    return { event, value: at < 0 ? '' : part.slice(at + 1).trim() }
  })
}

function checkVariables(body: string, samples: string[], channel: KitChannel, errors: string[], hasFields: boolean) {
  if (channel === 'whatsapp' && hasStrayBraces(body)) errors.push('Body has a stray { or }. Use {{name}} style variables only')
  const tokens = [...body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)]
  if (!tokens.length) return
  if (channel === 'whatsapp') {
    if (/^\s*\{\{[^}]*\}\}/.test(body) || /\{\{[^}]*\}\}\s*$/.test(body)) errors.push('Body cannot start or end with a variable')
  }
  const numeric = tokens.filter(token => /^\d+$/.test(token[1])).map(token => Number(token[1]))
  if (channel === 'email' || !numeric.length) return
  if (numeric.length !== tokens.length) { errors.push('Do not mix numbered variables with named merge fields'); return }
  const order: number[] = []
  for (const n of numeric) if (!order.includes(n)) order.push(n)
  if (order.some((n, index) => n !== index + 1)) errors.push('Variables must be numbered 1..n in order of first use')
  else if (hasFields) return
  else if (samples.length < order.length || samples.slice(0, order.length).some(sample => !sample)) errors.push(`Every variable needs a sample: ${order.length} needed, ${samples.filter(Boolean).length} given`)
}

// Turns {{1}}, {{2}} into the named CRM fields listed in `fields`, so a trigger can fill each variable.
function applyFields(body: string, fieldsRaw: string, errors: string[]): string {
  const names = fieldsRaw.split('|').map(name => name.trim())
  const numbers = [...body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map(match => Number(match[1]))
  const count = numbers.length ? Math.max(...numbers) : 0
  if (!count) { errors.push('The fields column needs numbered variables in the body'); return body }
  if (names.length !== count) { errors.push(`The fields column needs ${count} names, one per variable; ${names.length} given`); return body }
  const known: readonly string[] = PLACEHOLDERS
  const unknown = names.filter(name => !known.includes(name))
  if (unknown.length) { errors.push(`Unknown CRM field ${unknown.map(name => `"${name}"`).join(', ')}`); return body }
  return body.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, n: string) => `{{${names[Number(n) - 1]}}}`)
}

export function parseKit(text: string, kind: 'csv' | 'json'): KitResult {
  const result: KitResult = { valid: [], invalid: [] }
  const records = toRecords(text, kind)
  if (typeof records === 'string') return { valid: [], invalid: [{ row: 0, errors: [records] }] }
  const seen = new Set<string>()
  records.forEach((record, index) => {
    const row = index + 1
    const errors: string[] = []
    const channel = str(record.channel).toLowerCase()
    if (channel !== 'whatsapp' && channel !== 'email') errors.push('Channel must be whatsapp or email')
    const name = str(record.name)
    if (!META_NAME.test(name)) errors.push('Name must be lowercase letters, numbers and underscores (1 to 512)')
    const category = (str(record.category).toLowerCase() || 'utility')
    if (category !== 'marketing' && category !== 'utility') errors.push('Category must be marketing or utility')
    const language = str(record.language).toLowerCase() || 'en'
    if (!KIT_LANGUAGES.includes(language)) errors.push(`Language must be one of ${KIT_LANGUAGES.join(', ')}`)
    const subject = str(record.subject)
    let body = String(record.body ?? '').replace(/\r\n/g, '\n').trim()
    const unset: KitField[] = []
    // Blank means "leave as is" on an update; (none) means "clear it".
    const cell = (value: unknown, field: KitField) => {
      const text = str(value)
      if (!text) { unset.push(field); return '' }
      return isNone(text) ? '' : text
    }
    const samples = cell(record.samples, 'samples').split('|').map(sample => sample.trim())
    const fieldsRaw = str(record.fields)
    const isWa = channel === 'whatsapp'
    if (!body) errors.push('Body is required')
    else if (isWa && chars(body) > MAX_KIT_BODY) errors.push(`Body must be at most ${MAX_KIT_BODY} characters`)
    else if (chars(body) > MAX_TEMPLATE_BODY) errors.push(`Body must be at most ${MAX_TEMPLATE_BODY} characters`)
    if (channel === 'email') {
      if (!subject) errors.push('Subject is required for email')
      else if (chars(subject) > MAX_KIT_SUBJECT) errors.push(`Subject must be at most ${MAX_KIT_SUBJECT} characters`)
    }
    checkVariables(body, samples, channel as KitChannel, errors, Boolean(fieldsRaw))
    if (fieldsRaw && isWa && !errors.length) body = applyFields(body, fieldsRaw, errors)
    const headerCell = str(record.header_type).toLowerCase()
    if (!headerCell) unset.push('header')
    let headerType = (isNone(headerCell) || !headerCell ? 'none' : headerCell) as KitHeaderType
    const headerText = str(record.header_text)
    const headerMediaUrl = str(record.header_media_url)
    const footer = cell(record.footer, 'footer')
    let buttons: KitButton[] = []
    if (isWa) {
      if (!['none', 'text', 'image', 'video', 'document', 'location'].includes(headerType)) { errors.push('Header type must be none, text, image, video, document or location'); headerType = 'none' }
      if (headerType === 'text' && (!headerText || chars(headerText) > MAX_KIT_HEADER)) errors.push(`Header text must be 1 to ${MAX_KIT_HEADER} characters`)
      if (headerType === 'text' && /[{}]/.test(headerText)) errors.push('Header text cannot contain variables or braces')
      if (['image', 'video', 'document'].includes(headerType) && !isHttpUrl(headerMediaUrl)) errors.push('Header media needs a valid http(s) URL')
      if (chars(footer) > MAX_KIT_FOOTER) errors.push(`Footer must be at most ${MAX_KIT_FOOTER} characters`)
      buttons = parseButtons(cell(record.buttons, 'buttons'), errors)
    }
    const triggers = parseTriggers(cell(record.triggers, 'triggers'), errors)
    const key = `${channel}:${name}:${language}`
    if (seen.has(key)) errors.push('Duplicate channel, name and language in this file')
    seen.add(key)
    if (errors.length) { result.invalid.push({ row, errors }); return }
    result.valid.push({ row, template: { channel: channel as KitChannel, name, category, language, subject, body, headerType: isWa ? headerType : 'none', headerText: isWa ? headerText : '', headerMediaUrl: isWa ? headerMediaUrl : '', footer: isWa ? footer : '', buttons, samples: samples.filter(Boolean), triggers, unset, numbered: /\{\{\s*\d+\s*\}\}/.test(body) } as KitTemplate })
  })
  return result
}

// ---- Import: from parsed rows to saved templates ----

export type KitPlanRow = { row: number; action: 'new' | 'update' | 'invalid'; template: KitTemplate; id: string; input: TemplateInput; notes: string[]; errors: string[] }

const kitExtras = (template: KitTemplate): TemplateExtras => ({
  ...(template.headerType === 'text' ? { header: { type: 'text' as const, text: template.headerText } } : template.headerType === 'location' ? { header: { type: 'location' as const } } : template.headerType !== 'none' ? { header: { type: template.headerType, mediaUrl: template.headerMediaUrl } } : {}),
  ...(template.footer ? { footer: template.footer } : {}),
  ...(template.buttons.length ? { buttons: template.buttons } : {}),
  ...(template.samples.length ? { samples: template.samples } : {}),
})

const wholeNumber = (text: string) => (/^\d+$/.test(text) ? Number(text) : null)

// status:<x> triggers live in the lead status settings, so a kit cannot set them; they are skipped with a note.
export function kitTriggers(triggers: KitTrigger[], notes: string[], errors: string[]): TemplateTrigger[] {
  const out: TemplateTrigger[] = []
  triggers.forEach((trigger, index) => {
    const id = `trg-kit-${index + 1}`
    const value = trigger.value.trim()
    if (trigger.event === 'new_lead') {
      if (value && !(SOURCES as readonly string[]).includes(value)) errors.push(`Unknown lead source "${value}"`)
      else out.push({ id, kind: 'new_lead', source: value })
    } else if (trigger.event === 'cp_registration') out.push({ id, kind: 'cp_registration' })
    else if (trigger.event === 'missed_call') out.push({ id, kind: 'missed_call' })
    else if (trigger.event === 'site_visit') {
      const hours = value === 'scheduled' ? null : wholeNumber(value.replace(/^reminder:/, ''))
      if (value !== 'scheduled' && hours === null) errors.push('site_visit needs "scheduled" or a number of reminder hours')
      else out.push({ id, kind: 'site_visit', onScheduled: value === 'scheduled', reminderHours: hours })
    } else if (trigger.event === 'payment_due') {
      const days = value === 'overdue' ? null : wholeNumber(value)
      if (value !== 'overdue' && days === null) errors.push('payment_due needs "overdue" or a number of days')
      else out.push({ id, kind: 'payment_due', daysBefore: days, onOverdue: value === 'overdue' })
    } else notes.push('Status triggers are not imported; set them in the template')
  })
  return out
}

const shortHash = (text: string) => {
  let hash = 5381
  for (const ch of text) hash = ((hash * 33) ^ ch.charCodeAt(0)) >>> 0
  return hash.toString(36).padStart(7, '0').slice(-7)
}

// Same channel, name and language always gives the same id, and long names stay unique through the hash.
const kitId = (channel: KitChannel, name: string, language: string) => `tpl-kit-${channel === 'whatsapp' ? 'wa' : 'em'}-${language}-${name.slice(0, 30)}-${shortHash(`${channel}:${name}:${language}`)}`

// A template matches by Meta name and language, or by display name; a non-English row gets "(xx)" on its display name so two languages never share one.
function findExisting(templates: Template[], channel: KitChannel, name: string, language: string, display: string): Template | undefined {
  const same = templates.filter(item => item.channel === channel)
  if (channel === 'email') return same.find(item => item.name.toLowerCase() === display.toLowerCase())
  return same.find(item => item.api?.name === name && (item.api.language ?? 'en') === language) ?? same.find(item => item.name.toLowerCase() === display.toLowerCase() && (item.api?.language ?? 'en') === language)
}

export function planKit(rows: KitRow[], templates: Template[]): KitPlanRow[] {
  const usedIds = new Map<string, number>()
  let room = MAX_TEMPLATES - templates.length
  return rows.map(({ row, template }) => {
    const notes: string[] = []
    const errors: string[] = []
    // Meta template names must start with a letter.
    const prefixed = template.channel === 'whatsapp' && /^\d/.test(template.name)
    const name = prefixed ? `t_${template.name}` : template.name
    if (prefixed) notes.push(`Name starts with a digit, so it is imported as "${name}"`)
    const display = (template.language === 'en' || template.channel === 'email' ? name : `${name} (${template.language})`).slice(0, MAX_TEMPLATE_NAME)
    const existing = findExisting(templates, template.channel, name, template.language, display)
    const triggers = kitTriggers(template.triggers, notes, errors)
    const keeps = (field: KitField) => Boolean(existing) && template.unset.includes(field)
    if (template.channel === 'whatsapp' && template.headerType === 'video') notes.push(`${template.headerType.charAt(0).toUpperCase()}${template.headerType.slice(1)} headers: upload in WhatsApp Manager for now (this template will not submit)`)
    if (template.channel === 'whatsapp' && template.numbered) notes.push('Manual send only: no fields column, so triggers will not use this template')
    const merged = kitExtras(template)
    const kept: TemplateExtras = existing ? { header: existing.header, footer: existing.footer, buttons: existing.buttons, samples: existing.samples } : {}
    const extras: TemplateExtras = {
      ...(keeps('header') ? (kept.header ? { header: kept.header } : {}) : merged.header ? { header: merged.header } : {}),
      ...(keeps('footer') ? (kept.footer ? { footer: kept.footer } : {}) : merged.footer ? { footer: merged.footer } : {}),
      ...(keeps('buttons') ? (kept.buttons ? { buttons: kept.buttons } : {}) : merged.buttons ? { buttons: merged.buttons } : {}),
      ...(keeps('samples') ? (kept.samples ? { samples: kept.samples } : {}) : merged.samples ? { samples: merged.samples } : {}),
    }
    const input: TemplateInput = {
      name: existing?.name ?? display,
      channel: template.channel,
      subject: template.subject,
      body: template.body,
      api: template.channel === 'whatsapp' ? { enabled: existing?.api?.enabled ?? false, name, language: template.language as ApiLanguage, category: template.category === 'marketing' ? 'Marketing' : 'Utility' } : BLANK_API,
      triggers: keeps('triggers') ? existing?.triggers ?? [] : triggers,
      ...(template.channel === 'whatsapp' ? extras : {}),
    }
    const id = existing?.id ?? kitId(template.channel, name, template.language)
    const earlier = usedIds.get(id)
    if (earlier !== undefined) errors.push(`Row ${earlier} already imports this template (same name and language)`)
    else usedIds.set(id, row)
    if (!existing && !errors.length && room <= 0) errors.push(`Template limit reached (${MAX_TEMPLATES})`)
    errors.push(...Object.values(validateTemplate(input, templates, existing?.id)))
    const action: KitPlanRow['action'] = errors.length ? 'invalid' : existing ? 'update' : 'new'
    if (action === 'new') room -= 1
    return { row, action, template, id, input, notes, errors }
  })
}

// One state change for the whole kit; rows that fail validation never reach it.
export function applyKit(doc: TemplatesDoc, plan: KitPlanRow[], updatedBy: string): TemplatesDoc {
  return plan.filter(item => item.action !== 'invalid').reduce((next, item) => upsertTemplate(next, item.id, item.input, updatedBy), doc)
}

// Meta already has these; sending them again would fail or reset their review.
export const SKIP_SUBMIT_STATUSES = ['APPROVED', 'PENDING', 'IN_APPEAL', 'PAUSED', 'DISABLED']
export const skipSubmit = (status: string) => SKIP_SUBMIT_STATUSES.includes(status.toUpperCase())
