// Pure questionnaire rules, shared by the functions and the public site (no imports, no I/O).
export type QType = 'single' | 'multi' | 'yesno' | 'text' | 'longtext' | 'number' | 'money' | 'date' | 'list' | 'table' | 'scale'
export type Question = {
  id: string; text: string; help?: string; type: QType; options?: string[]; other?: boolean
  columns?: string[]; rows?: number; min?: number; max?: number; minLabel?: string; maxLabel?: string
  required?: boolean; upload?: boolean; uploadHint?: string; default?: string; feeds?: string[]
}
export type Section = { id: string; title: string; questions: Question[] }
export type QModule = { id: string; title: string; who?: string; intro?: string; minutes?: number; sections: Section[] }
export type Bank = { version: number; title: string; intro?: string; modules: QModule[] }
export type FileRef = { path: string; name: string; size: number; type: string }
export type Answer = string | number | string[] | string[][]

export const MAX_TEXT = 5000
export const MAX_ROWS = 200
export const MAX_BODY_BYTES = 1024 * 1024
export const MAX_FILE_BYTES = 25 * 1024 * 1024
export const MAX_FILES = 10

const MIME_BY_EXT: Record<string, string[]> = {
  pdf: ['application/pdf'],
  doc: ['application/msword'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  xls: ['application/vnd.ms-excel'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  csv: ['text/csv', 'application/csv', 'application/vnd.ms-excel', 'text/plain'],
  html: ['text/html'],
  htm: ['text/html'],
  png: ['image/png'],
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
}
export const ACCEPT_EXTENSIONS = Object.keys(MIME_BY_EXT).map(ext => '.' + ext).join(',')

export const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

// Browsers report an empty or generic type for some files (csv, html), so an empty type is accepted when the extension is allowed.
export function checkFile(name: string, size: number, type: string): string | null {
  const allowed = MIME_BY_EXT[extensionOf(name)]
  if (!allowed) return 'This file type is not accepted. Use PDF, Word, Excel, CSV, HTML or an image.'
  if (!Number.isFinite(size) || size <= 0) return 'The file is empty.'
  if (size > MAX_FILE_BYTES) return 'The file is larger than 25 MB.'
  if (type && type !== 'application/octet-stream' && !allowed.includes(type.toLowerCase())) return 'The file type does not match its name.'
  return null
}

export const safeFileName = (name: string): string => {
  const ext = extensionOf(name)
  const base = name.slice(0, name.length - (ext ? ext.length + 1 : 0)).normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60)
  return (base || 'file') + (ext ? '.' + ext : '')
}

export const questionsOf = (mod: QModule): Question[] => mod.sections.flatMap(section => section.questions)

export function findQuestion(bank: Bank, moduleId: string, questionId: string): Question | undefined {
  return bank.modules.find(mod => mod.id === moduleId)?.sections.flatMap(section => section.questions).find(question => question.id === questionId)
}

export const OTHER_PREFIX = 'Other: '

const isStr = (value: unknown): value is string => typeof value === 'string'
// Date.parse accepts 2026-02-30 and rolls it over, so the date must round-trip unchanged.
const isDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value + 'T00:00:00Z')
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

// Empty values (null, '', []) mean "no answer" and validate as ok; callers drop them.
export function isEmptyAnswer(value: unknown): boolean {
  return value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)
}

// "Blank" is wider than empty: spaces-only text and an "Other: " with nothing after it carry no answer.
const isBlankText = (value: unknown): boolean => typeof value === 'string' && (value.trim() === '' || (value.startsWith(OTHER_PREFIX) && value.slice(OTHER_PREFIX.length).trim() === ''))

// Drops blank list items, blank "Other" entries and fully blank table rows; other values pass through untouched.
export function stripBlanks(value: unknown): unknown {
  if (isBlankText(value)) return undefined
  if (!Array.isArray(value)) return value
  const kept = value.filter(item => (Array.isArray(item) ? item.some(cell => !isBlankText(cell)) : !isBlankText(item)))
  return kept.length ? kept : undefined
}

export const isBlankAnswer = (value: unknown): boolean => isEmptyAnswer(stripBlanks(value))

export function validateAnswer(question: Question, value: unknown): string | null {
  if (isEmptyAnswer(value)) return null
  const bad = 'Answer does not fit the question type'
  const textOk = (text: unknown) => isStr(text) && text.length <= MAX_TEXT
  const optionOk = (text: unknown) => textOk(text) && ((question.options ?? []).includes(text as string) || (!!question.other && (text as string).startsWith(OTHER_PREFIX) && !isBlankText(text)))
  switch (question.type) {
    case 'single': return optionOk(value) ? null : bad
    case 'multi': return Array.isArray(value) && value.length <= (question.options?.length ?? 0) + 1 && value.every(optionOk) ? null : bad
    case 'yesno': return value === 'yes' || value === 'no' ? null : bad
    case 'text':
    case 'longtext': return textOk(value) ? null : bad
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? null : bad
    case 'money': return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? null : bad
    case 'date': return isStr(value) && isDate(value) ? null : bad
    case 'list': return Array.isArray(value) && value.length <= MAX_ROWS && value.every(textOk) ? null : bad
    case 'table': {
      const width = question.columns?.length ?? 0
      return Array.isArray(value) && value.length <= MAX_ROWS && value.every(row => Array.isArray(row) && row.length === width && row.every(textOk)) ? null : bad
    }
    case 'scale': return typeof value === 'number' && Number.isInteger(value) && value >= (question.min ?? 1) && value <= (question.max ?? 5) ? null : bad
    default: return bad
  }
}

export type Respondent = { name: string; role: string; email: string; phone: string }

export function parseRespondent(value: unknown): Respondent | { error: string } {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const field = (key: string) => (isStr(raw[key]) ? (raw[key] as string).trim() : '')
  const respondent = { name: field('name'), role: field('role'), email: field('email'), phone: field('phone') }
  if (!respondent.name) return { error: 'Name is required' }
  if (Object.values(respondent).some(text => text.length > 200)) return { error: 'A detail is too long' }
  return respondent
}

// Validates a whole answers map against one module; returns clean answers (empty ones dropped) or an error.
export function cleanAnswers(bank: Bank, moduleId: string, raw: unknown): { answers: Record<string, Answer> } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'answers must be an object' }
  const answers: Record<string, Answer> = {}
  for (const [id, value] of Object.entries(raw)) {
    const question = findQuestion(bank, moduleId, id)
    if (!question) return { error: `Unknown question ${id.slice(0, 80)}` }
    const stripped = stripBlanks(value)
    const problem = validateAnswer(question, stripped)
    if (problem) return { error: `${id}: ${problem}` }
    if (!isEmptyAnswer(stripped)) answers[id] = stripped as Answer
  }
  return { answers }
}

export function missingRequired(bank: Bank, moduleId: string, answers: Record<string, unknown>): string[] {
  const mod = bank.modules.find(item => item.id === moduleId)
  return mod ? questionsOf(mod).filter(question => question.required && isBlankAnswer(answers[question.id])).map(question => question.id) : []
}

// Fixed-window counter per key (per function instance; a soft guard, not a quota).
export const RATE_LIMIT = 60
export function rateAllowed(hits: Map<string, { start: number; count: number }>, key: string, now: number, limit = RATE_LIMIT, windowMs = 60_000): boolean {
  if (hits.size > 5000) for (const [stale, hit] of hits) if (now - hit.start >= windowMs) hits.delete(stale)
  const hit = hits.get(key)
  if (!hit || now - hit.start >= windowMs) { hits.set(key, { start: now, count: 1 }); return true }
  hit.count += 1
  return hit.count <= limit
}
