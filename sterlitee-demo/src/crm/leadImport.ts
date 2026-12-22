import { activeListItems, validateValues, type CustomValue, type FieldDef } from '../../functions/src/crm/customFieldsLib'
import { activeItems, type ConfigItem, type Lists } from '../../functions/src/crm/listsLib'
import { validEmail } from '../data/util'
import { isFieldRequired, type FormSettings } from './formSettings'

type Row = Record<string, unknown>

// ---- CSV ----
export const MAX_IMPORT_ROWS = 5000

const DELIMITERS = [',', ';', '\t']
// Counts the delimiters of the first record only outside quotes, so a quoted comma does not decide the delimiter.
export const detectDelimiter = (text: string): string => {
  const source = text.replace(/^\uFEFF/, '')
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 }
  let quoted = false
  for (const char of source) {
    if (char === '"') quoted = !quoted
    else if (!quoted && (char === '\n' || char === '\r')) break
    else if (!quoted && char in counts) counts[char]++
  }
  return DELIMITERS.map(delimiter => ({ delimiter, count: counts[delimiter] })).sort((a, b) => b.count - a.count)[0].delimiter
}

// The file line each parsed row starts on; carried on the array so line numbers in reports stay real.
export type CsvRows = string[][] & { lines?: number[] }

// The last line of a CRM export (functions/src/security/exportPermitLib.ts), so an exported file can be imported again.
const WATERMARK = /^Exported by [\s\S]* \(\S+\) on \d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} IST$/
const isWatermark = (row: string[]) => WATERMARK.test(row[0]) && row.slice(1).every(cell => cell.trim() === '')

// RFC 4180: quoted cells may hold delimiters, quotes ("") and line breaks. Blank lines are dropped.
export function parseCsv(text: string, delimiter = detectDelimiter(text)): CsvRows {
  const rows: string[][] = []
  const lines: number[] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  let line = 1
  let start = 1
  const source = text.replace(/^\uFEFF/, '')
  const endRow = () => {
    row.push(cell); cell = ''
    if (row.some(value => value.trim() !== '') && !isWatermark(row)) { rows.push(row); lines.push(start) }
    row = []
  }
  for (let index = 0; index < source.length; index++) {
    const char = source[index]
    if (quoted) {
      if (char === '"') { if (source[index + 1] === '"') { cell += '"'; index++ } else quoted = false } else { cell += char; if (char === '\n' || (char === '\r' && source[index + 1] !== '\n')) line++ }
    } else if (char === '"' && cell === '') quoted = true
    else if (char === delimiter) { row.push(cell); cell = '' }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index++
      endRow(); line++; start = line
    } else cell += char
  }
  if (cell !== '' || row.length) endRow()
  const result: CsvRows = rows
  Object.defineProperty(result, 'lines', { value: lines, enumerable: false })
  return result
}

// ---- Column mapping ----
export type ImportTarget = { key: string; label: string }
export const CUSTOM_PREFIX = 'custom:'

export const BUILT_IN_TARGETS: ImportTarget[] = [
  { key: 'name', label: 'Name' }, { key: 'phone', label: 'Phone' }, { key: 'altPhone', label: 'Alternate phone' }, { key: 'email', label: 'Email' },
  { key: 'source', label: 'Source' }, { key: 'project', label: 'Project' }, { key: 'config', label: 'Config' }, { key: 'city', label: 'City' },
  { key: 'budgetRange', label: 'Budget' }, { key: 'temperature', label: 'Temperature' }, { key: 'exec', label: 'Assigned to' },
]

export const targetsFor = (customDefs: FieldDef[]): ImportTarget[] => [
  ...BUILT_IN_TARGETS,
  ...customDefs.filter(def => def.entity === 'leads' && def.active && def.type !== 'file').map(def => ({ key: CUSTOM_PREFIX + def.id, label: def.label })),
]

// A mapping goes from a column header (trimmed, lower case) to a target key; '' leaves the column out.
export type ColumnMapping = Record<string, string>
export const headerKey = (header: string) => header.trim().toLowerCase()
const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')

// The saved mapping wins for headers it knows; the rest are matched by label or key; targets are used once.
export function mapColumns(headers: string[], targets: ImportTarget[], saved: ColumnMapping = {}): ColumnMapping {
  const valid = new Set(targets.map(target => target.key))
  const mapping: ColumnMapping = {}
  const used = new Set<string>()
  for (const header of headers) {
    const key = headerKey(header)
    const keep = saved[key]
    if (keep === '') mapping[key] = '' // a column the admin chose to leave out stays out
    else if (keep && valid.has(keep) && !used.has(keep)) { mapping[key] = keep; used.add(keep) }
  }
  for (const header of headers) {
    const key = headerKey(header)
    if (key in mapping) continue
    const hit = targets.find(target => !used.has(target.key) && [squash(target.label), squash(target.key.replace(CUSTOM_PREFIX, ''))].includes(squash(header)))
    mapping[key] = hit?.key ?? ''
    if (hit) used.add(hit.key)
  }
  return mapping
}

// Only headers present in this file replace the saved entries, so columns from other files are remembered.
export const mergeMapping = (saved: ColumnMapping, current: ColumnMapping): ColumnMapping => ({ ...saved, ...current })

// ---- Dry run ----
export type ImportContext = {
  lists: Lists
  forms: FormSettings
  phoneLength: number
  customDefs: FieldDef[]
  role: string
  staff: { email: string; name: string }[]
  existing: { name?: unknown; phone?: unknown; altPhone?: unknown; email?: unknown }[]
  importer: { email: string; name: string }
  defaultStatus: string
  now: Date
  newId: () => string
}

export type RowResult = { line: number; status: 'new' | 'duplicate' | 'invalid'; reason: string; lead?: Row }
// duplicateColumns (only when present) names headers that appear twice; the first non-empty value is used.
export type ImportReport = { results: RowResult[]; counts: { new: number; duplicate: number; invalid: number }; tooMany: boolean; duplicateColumns?: string[] }

export const phoneKey = (value: unknown) => String(value ?? '').replace(/\D/g, '').slice(-10)
const emailKey = (value: unknown) => String(value ?? '').trim().toLowerCase()

const find = (items: ConfigItem[], text: string) => {
  const wanted = text.trim().toLowerCase()
  return activeItems(items).find(item => item.id.toLowerCase() === wanted || item.label.trim().toLowerCase() === wanted)
}
const first = (items: ConfigItem[]) => activeItems(items)[0]?.id ?? ''

const LIST_TARGETS: Record<string, { items: (lists: Lists) => ConfigItem[]; label: string; fallback: boolean }> = {
  source: { items: lists => lists.sources, label: 'source', fallback: true },
  project: { items: lists => lists.projects, label: 'project', fallback: true },
  config: { items: lists => lists.configs, label: 'config', fallback: true },
  city: { items: lists => lists.cities, label: 'city', fallback: false },
  budgetRange: { items: lists => lists.budgetRanges, label: 'budget', fallback: false },
  temperature: { items: lists => lists.temperatures, label: 'temperature', fallback: false },
}

// Same checks as the New lead form, then a custom-field check; a problem returns text instead of a lead.
function buildLead(raw: Record<string, string>, customRaw: Record<string, string>, context: ImportContext): { lead: Row } | { problem: string } {
  const text = (key: string) => (raw[key] ?? '').trim()
  const need = (key: string, builtIn: boolean) => isFieldRequired(context.forms, 'leads', key, builtIn)
  if (need('name', true) && !text('name')) return { problem: 'Name is required' }
  const clean = (value: string) => { const digits = value.replace(/\D/g, ''); return digits.length > context.phoneLength ? digits.slice(-context.phoneLength) : digits }
  const phone = clean(text('phone'))
  const altPhone = clean(text('altPhone'))
  const email = text('email')
  if (!phone && !email) return { problem: 'Enter a phone number or an email' }
  if (phone && phone.length !== context.phoneLength) return { problem: `Phone must be ${context.phoneLength} digits` }
  if (altPhone && altPhone.length !== context.phoneLength) return { problem: `Alternate phone must be ${context.phoneLength} digits` }
  if (email && !validEmail(email)) return { problem: 'Enter a valid email address' }
  const lead: Row = { name: text('name'), phone, email, status: context.defaultStatus, created: context.now.toISOString() }
  if (altPhone) lead.altPhone = altPhone
  for (const [key, spec] of Object.entries(LIST_TARGETS)) {
    const value = text(key)
    if (value) {
      const item = find(spec.items(context.lists), value)
      if (!item) return { problem: `Unknown ${spec.label}: ${value}` }
      lead[key] = item.id
    } else if (spec.fallback) lead[key] = first(spec.items(context.lists))
    else if (need(key, false)) return { problem: `${spec.label[0].toUpperCase()}${spec.label.slice(1)} is required` }
  }
  const execText = text('exec')
  if (execText) {
    const person = context.staff.find(item => item.email.toLowerCase() === execText.toLowerCase() || item.name.toLowerCase() === execText.toLowerCase())
    if (!person) return { problem: `Unknown salesperson: ${execText}` }
    lead.exec = person.name
    lead.execEmail = person.email
  } else {
    lead.exec = context.importer.name
    lead.execEmail = context.importer.email
  }
  const leadDefs = context.customDefs.filter(def => def.entity === 'leads')
  const checked = validateValues(leadDefs, customRaw, context.role, { lists: activeListItems(context.lists), partial: false })
  if (!checked.ok) return { problem: Object.values(checked.errors)[0] }
  const values = Object.fromEntries(Object.entries(checked.values).filter(([, value]) => value !== null && value !== false)) as Record<string, CustomValue>
  if (Object.keys(values).length) lead.custom = values
  lead.id = context.newId()
  return { lead }
}

// Never writes: returns what an import would do. Duplicates (phone last 10 digits or email) against existing leads and earlier rows are skipped.
export function dryRun(rows: string[][], mapping: ColumnMapping, context: ImportContext): ImportReport {
  const [headers = [], ...body] = rows
  const columns = headers.map(header => mapping[headerKey(header)] ?? '')
  const phones = new Map<string, string>()
  const emails = new Map<string, string>()
  for (const lead of context.existing) {
    const label = `existing lead ${String(lead.name ?? '').trim() || '(no name)'}`
    for (const number of [lead.phone, lead.altPhone]) if (phoneKey(number)) phones.set(phoneKey(number), label)
    if (emailKey(lead.email)) emails.set(emailKey(lead.email), label)
  }
  const tooMany = body.length > MAX_IMPORT_ROWS
  const results: RowResult[] = []
  body.slice(0, MAX_IMPORT_ROWS).forEach((cells, index) => {
    const line = (rows as CsvRows).lines?.[index + 1] ?? index + 2
    const raw: Record<string, string> = {}
    const customRaw: Record<string, string> = {}
    columns.forEach((target, column) => {
      const value = cells[column] ?? ''
      if (target.startsWith(CUSTOM_PREFIX)) { const id = target.slice(CUSTOM_PREFIX.length); if (!(customRaw[id] ?? '').trim()) customRaw[id] = value }
      else if (target && !(raw[target] ?? '').trim()) raw[target] = value // a repeated column keeps the first non-empty value
    })
    const built = buildLead(raw, customRaw, context)
    if ('problem' in built) return void results.push({ line, status: 'invalid', reason: built.problem })
    const { lead } = built
    const numbers = [lead.phone, lead.altPhone].map(phoneKey).filter(Boolean)
    const match = numbers.map(key => phones.get(key)).find(Boolean) || (emailKey(lead.email) && emails.get(emailKey(lead.email))) || ''
    if (match) return void results.push({ line, status: 'duplicate', reason: `Same phone or email as ${match}` })
    const label = `line ${line}`
    for (const key of numbers) phones.set(key, label)
    if (emailKey(lead.email)) emails.set(emailKey(lead.email), label)
    results.push({ line, status: 'new', reason: '', lead })
  })
  const count = (status: RowResult['status']) => results.filter(item => item.status === status).length
  const seen = new Set<string>()
  const repeated = [...new Set(headers.map(headerKey).filter(key => key && (seen.has(key) || !seen.add(key))))]
  return { results, counts: { new: count('new'), duplicate: count('duplicate'), invalid: count('invalid') }, tooMany, ...(repeated.length ? { duplicateColumns: repeated } : {}) }
}

export const leadsToImport = (report: ImportReport): Row[] => report.results.flatMap(item => (item.status === 'new' && item.lead ? [item.lead] : []))

// A CSV of the rows that were skipped, so the admin can fix and retry them.
export const skippedCsv = (report: ImportReport): string => ['line,result,reason', ...report.results.filter(item => item.status !== 'new').map(item => [item.line, item.status, `"${item.reason.replace(/"/g, '""')}"`].join(','))].join('\r\n')
