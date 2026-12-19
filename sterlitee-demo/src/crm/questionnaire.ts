// Client questionnaire: shared types and pure helpers for the admin side (CSV export, bank validation, editor changes).
export type QType = 'single' | 'multi' | 'yesno' | 'text' | 'longtext' | 'number' | 'money' | 'date' | 'list' | 'table' | 'scale'
export const Q_TYPES: QType[] = ['single', 'multi', 'yesno', 'text', 'longtext', 'number', 'money', 'date', 'list', 'table', 'scale']

export type QQuestion = {
  id: string; text: string; help?: string; type: QType
  options?: string[]; other?: boolean; columns?: string[]; rows?: number
  min?: number; max?: number; minLabel?: string; maxLabel?: string
  required?: boolean; upload?: boolean; uploadHint?: string; default?: string; feeds?: string[]; hidden?: boolean
}
export type QSection = { id: string; title: string; questions: QQuestion[] }
export type QModule = { id: string; title: string; who?: string; intro?: string; minutes?: number; sections: QSection[] }
export type QBank = { version?: number; title?: string; intro?: string; modules: QModule[] }
export type QFile = { path: string; name: string; size: number; type?: string }
export type QResponse = {
  id: string; moduleId: string
  respondent?: { name?: string; role?: string; email?: string; phone?: string }
  answers?: Record<string, unknown>; files?: Record<string, QFile[]>
  status?: 'draft' | 'submitted'; created?: unknown; updated?: unknown; submittedAt?: unknown; locked?: boolean
}

export const SITE_URL = 'https://sterlitee-questionnaire.web.app'
export const moduleLink = (moduleId: string) => `${SITE_URL}/?m=${encodeURIComponent(moduleId)}`

export const visibleQuestions = (module: QModule) => module.sections.flatMap(section => section.questions).filter(q => !q.hidden)
export const allQuestions = (bank: QBank) => bank.modules.flatMap(module => module.sections.flatMap(section => section.questions))

// ---------- answers ----------
const isBlank = (value: unknown): boolean => {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return !value.trim()
  if (Array.isArray(value)) return value.every(isBlank)
  if (typeof value === 'object') return Object.values(value as object).every(isBlank)
  return false
}
export const isAnswered = (value: unknown) => !isBlank(value)

export const answeredCount = (module: QModule, response: Pick<QResponse, 'answers'>) => {
  const questions = visibleQuestions(module)
  return { answered: questions.filter(q => isAnswered(response.answers?.[q.id])).length, total: questions.length }
}

// Table answers may be rows of cells or rows keyed by column; both read as rows of cell text.
export function tableRows(question: QQuestion, value: unknown): string[][] {
  if (!Array.isArray(value)) return []
  const columns = question.columns ?? []
  return value
    .map(row => Array.isArray(row) ? row.map(cell => text(cell)) : row && typeof row === 'object' ? (columns.length ? columns.map(column => text((row as Record<string, unknown>)[column])) : Object.values(row).map(cell => text(cell))) : [text(row)])
    .filter(row => row.some(cell => cell.trim()))
}

function text(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join('; ')
  return Object.entries(value as Record<string, unknown>).map(([key, item]) => (text(item) ? `${key}: ${text(item)}` : '')).filter(Boolean).join('; ')
}

// One readable line per answer: multi and list joined with "; ", table rows joined with " | " and cells with ", ".
export function flattenAnswer(question: QQuestion, value: unknown): string {
  if (isBlank(value)) return ''
  if (question.type === 'table') return Array.isArray(value) ? tableRows(question, value).map(row => row.join(', ')).join(' | ') : text(value)
  if (question.type === 'yesno' && typeof value === 'string') return yesNo(value)
  if (question.type === 'money' && typeof value === 'number') return Number.isFinite(value) ? `₹ ${value.toLocaleString('en-IN')}` : ''
  return text(value)
}
const yesNo = (value: string) => (/^yes$/i.test(value.trim()) ? 'Yes' : /^no$/i.test(value.trim()) ? 'No' : value.trim())

const FORMULA = /^[\t\r ]*[=+\-@]/
const csvCell = (value: string) => {
  const safe = FORMULA.test(value) ? `'${value}` : value
  return /[",\r\n\t]/.test(safe) || safe !== value ? `"${safe.replace(/"/g, '""')}"` : safe
}
export const toDate = (value: unknown): Date | null => {
  if (!value) return null
  if (value instanceof Date) return value
  const stamp = value as { toDate?: () => Date; seconds?: number }
  if (typeof stamp.toDate === 'function') return stamp.toDate()
  if (typeof stamp.seconds === 'number') return new Date(stamp.seconds * 1000)
  const date = new Date(value as string | number)
  return Number.isNaN(date.getTime()) ? null : date
}
const iso = (value: unknown) => toDate(value)?.toISOString() ?? ''

// One row per response, one column per question id (every id in the bank, hidden ones too, so old answers stay exportable).
export function responsesToCsv(bank: QBank, responses: QResponse[]): string {
  const questions = allQuestions(bank)
  const header = ['response_id', 'module', 'status', 'locked', 'respondent_name', 'respondent_role', 'respondent_email', 'respondent_phone', 'created', 'updated', 'submitted', ...questions.map(q => q.id), 'files']
  const titles = new Map(bank.modules.map(module => [module.id, module.title]))
  const rows = responses.map(response => [
    response.id, titles.get(response.moduleId) ?? response.moduleId, response.status ?? '', response.locked ? 'yes' : '',
    response.respondent?.name ?? '', response.respondent?.role ?? '', response.respondent?.email ?? '', response.respondent?.phone ?? '',
    iso(response.created), iso(response.updated), iso(response.submittedAt),
    ...questions.map(q => flattenAnswer(q, response.answers?.[q.id])),
    Object.entries(response.files ?? {}).flatMap(([id, list]) => (list ?? []).map(file => `${id}: ${file.name}`)).join('; '),
  ])
  return [header, ...rows].map(row => row.map(cell => csvCell(String(cell))).join(',')).join('\r\n')
}

// ---------- bank validation and editing ----------
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/
// module.question: exactly one dot, so a PDF field name can never nest.
const ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*\.[a-z0-9]+(-[a-z0-9]+)*$/

// Problems that must be fixed before saving. answeredIds: ids that have answers; they may be hidden but never removed.
export function validateBank(bank: QBank, answeredIds: Iterable<string> = []): string[] {
  const errors: string[] = []
  const seen = new Set<string>()
  const moduleIds = new Set<string>()
  for (const module of bank.modules ?? []) {
    if (!module.id?.trim()) errors.push('A module has no id')
    else if (!KEBAB.test(module.id)) errors.push(`Module id ${module.id} must be lowercase kebab-case`)
    else if (moduleIds.has(module.id)) errors.push(`Module id ${module.id} is used twice`)
    moduleIds.add(module.id)
    if (!module.title?.trim()) errors.push(`Module ${module.id} needs a title`)
    for (const section of module.sections ?? []) {
      if (!section.title?.trim()) errors.push(`A section in ${module.id} needs a title`)
      for (const q of section.questions ?? []) {
        if (!q.id) { errors.push(`A question in ${module.id} has no id`); continue }
        if (seen.has(q.id)) errors.push(`Question id ${q.id} is used twice`)
        seen.add(q.id)
        if (!q.id.startsWith(module.id + '.') || !ID_PATTERN.test(q.id)) errors.push(`${q.id} must be lowercase kebab-case starting with "${module.id}."`)
        if (!q.text?.trim()) errors.push(`${q.id} needs question text`)
        if (!Q_TYPES.includes(q.type)) errors.push(`${q.id} has an unknown type`)
        if (q.type === 'single' || q.type === 'multi') {
          const count = (q.options ?? []).filter(option => option.trim()).length
          if (count === 0) errors.push(`${q.id} needs at least one option`)
          else if (count < 2) errors.push(`${q.id} needs at least two options`)
        }
        if (q.type === 'table' && !(q.columns ?? []).some(column => column.trim())) errors.push(`${q.id} needs table columns`)
        if (q.type === 'scale' && !(Number(q.max) > Number(q.min ?? 1))) errors.push(`${q.id} needs a scale maximum above the minimum`)
      }
    }
  }
  for (const id of new Set(answeredIds)) if (!seen.has(id)) errors.push(`${id} has answers and cannot be deleted; hide it instead`)
  return errors
}

export type Location = { module: number; section: number; question: number }
const copy = (bank: QBank): QBank => JSON.parse(JSON.stringify(bank)) as QBank

export function updateQuestion(bank: QBank, at: Location, change: Partial<QQuestion>): QBank {
  const next = copy(bank)
  const list = next.modules[at.module].sections[at.section].questions
  const merged = { ...list[at.question], ...change } as Record<string, unknown>
  for (const key of Object.keys(merged)) if (merged[key] === undefined || (merged[key] === false && key === 'hidden')) delete merged[key]
  list[at.question] = merged as unknown as QQuestion
  return next
}

// Moves within the section only; ids never change.
export function moveQuestion(bank: QBank, at: Location, delta: -1 | 1): QBank {
  const to = at.question + delta
  const list = bank.modules[at.module].sections[at.section].questions
  if (to < 0 || to >= list.length) return bank
  const next = copy(bank)
  const target = next.modules[at.module].sections[at.section].questions
  ;[target[at.question], target[to]] = [target[to], target[at.question]]
  return next
}

export function nextQuestionId(module: QModule, slug: string, taken: Iterable<string> = []): string {
  const base = slug.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'new-question'
  const used = new Set([...taken, ...module.sections.flatMap(s => s.questions.map(q => q.id))])
  let id = `${module.id}.${base}`
  for (let n = 2; used.has(id); n++) id = `${module.id}.${base}-${n}`
  return id
}

export function addQuestion(bank: QBank, at: { module: number; section: number }, textValue: string): QBank {
  const next = copy(bank)
  const module = next.modules[at.module]
  const id = nextQuestionId(module, textValue.trim().split(/\s+/).slice(0, 5).join(' '), allQuestions(bank).map(q => q.id))
  module.sections[at.section].questions.push({ id, text: textValue.trim(), type: 'text' })
  return next
}

// What the editor writes to shared_documents/questionnaire; null when something must be fixed first.
export function buildSave(bank: QBank, answeredIds: Iterable<string>, updatedBy: string, now: number): { errors: string[]; payload: { doc: QBank; updated: number; updatedBy: string } | null } {
  const errors = validateBank(bank, answeredIds)
  return { errors, payload: errors.length ? null : { doc: bank, updated: now, updatedBy } }
}

export const answeredIdsOf = (responses: QResponse[]) => {
  const ids = new Set<string>()
  for (const response of responses) for (const [id, value] of Object.entries(response.answers ?? {})) if (isAnswered(value)) ids.add(id)
  for (const response of responses) for (const [id, list] of Object.entries(response.files ?? {})) if (list?.length) ids.add(id)
  return ids
}
