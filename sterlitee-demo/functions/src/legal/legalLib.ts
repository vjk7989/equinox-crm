// The legal register: admin settings, who may see a document, and what a file must be. Pure.
import { sanitizeFieldDefs, type FieldDef } from '../crm/customFieldsLib'

export type Item = { id: string; label: string; active: boolean }
export type LegalSettings = {
  types: Item[]; statuses: Item[]; fields: FieldDef[]; viewRoles: string[]; manageRoles: string[]
  caseStatuses: Item[]; reminderDays: number[]; hearingDays: number[]
}
export type Person = { email: string; isAdmin: boolean; role: string }
export type Guarded = { restricted?: boolean; allowed?: string[] }

export const SUBJECT_KINDS = ['customer', 'deal', 'project', 'unit', 'partner', 'company'] as const
export type SubjectKind = (typeof SUBJECT_KINDS)[number]

export const MAX_FILE_BYTES = 25 * 1024 * 1024
export const MAX_VERSIONS = 200
export const MAX_LINKS = 10
export const MAX_STEPS = 6
const MAX_ITEMS = 100

// Extension and first bytes per accepted type: the declared type alone is the client's word.
export const FILE_TYPES: Record<string, { ext: string; magic: number[] }> = {
  'application/pdf': { ext: '.pdf', magic: [0x25, 0x50, 0x44, 0x46] },
  'image/jpeg': { ext: '.jpg', magic: [0xff, 0xd8, 0xff] },
  'image/png': { ext: '.png', magic: [0x89, 0x50, 0x4e, 0x47] },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { ext: '.docx', magic: [0x50, 0x4b, 0x03, 0x04] },
}

const item = (id: string, label: string): Item => ({ id, label, active: true })
const DEFAULT_TYPES = [item('sale-agreement', 'Sale agreement'), item('sale-deed', 'Sale deed'), item('title-deed', 'Title deed'), item('approval-noc', 'Approval or NOC'), item('vendor-contract', 'Vendor contract'), item('other', 'Other')]
const DEFAULT_STATUSES = [item('draft', 'Draft'), item('under-review', 'Under review'), item('approved', 'Approved'), item('signed', 'Signed'), item('expired', 'Expired')]

const DEFAULT_CASE_STATUSES = [item('open', 'Open'), item('stayed', 'Stayed'), item('closed', 'Closed')]

// Days before the date, furthest first. Anything unreadable gives the default; an empty list switches reminders off.
const days = (value: unknown, fallback: number[]) => (Array.isArray(value)
  ? [...new Set(value.filter((day): day is number => Number.isInteger(day) && day >= 0 && day <= 365))].sort((a, b) => b - a).slice(0, MAX_STEPS)
  : fallback)

const isRow = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)

function items(raw: unknown, fallback: Item[]): Item[] {
  if (!Array.isArray(raw)) return fallback.map(row => ({ ...row }))
  const out: Item[] = []
  for (const row of raw.filter(isRow)) {
    const label = text(row.label, 60)
    const id = slug(text(row.id, 40) || label)
    if (label && id && out.length < MAX_ITEMS && !out.some(other => other.id === id)) out.push({ id, label, active: row.active !== false })
  }
  return out
}

const roles = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.map(role => text(role, 40)).filter(Boolean))].slice(0, 20) : [])

export function sanitizeLegalSettings(raw: unknown): LegalSettings {
  const stored = isRow(raw) ? raw : {}
  // File fields are left out: files of a legal document are its versions.
  const fields = Array.isArray(stored.fields) ? stored.fields.filter(isRow).map(field => ({ ...field, entity: 'legal' })) : []
  return {
    types: items(stored.types, DEFAULT_TYPES),
    statuses: items(stored.statuses, DEFAULT_STATUSES),
    fields: sanitizeFieldDefs(fields).filter(def => def.entity === 'legal' && def.type !== 'file'),
    viewRoles: roles(stored.viewRoles),
    manageRoles: roles(stored.manageRoles),
    // 'closed' is what erasing personal details looks for, so it is always there.
    caseStatuses: [...items(stored.caseStatuses, DEFAULT_CASE_STATUSES).filter(row => row.id !== 'closed'), item('closed', 'Closed')],
    reminderDays: days(stored.reminderDays, [90, 30, 7]),
    hearingDays: days(stored.hearingDays, [7, 1]),
  }
}

// An item left out of a save is kept but switched off: documents still name it.
export const keepItems = (next: Item[], previous: Item[]): Item[] =>
  [...next, ...previous.filter(old => !next.some(row => row.id === old.id)).map(old => ({ ...old, active: false }))]

export const mayManage = (person: Person, settings: LegalSettings) => person.isAdmin || settings.manageRoles.includes(person.role)
const mayViewAll = (person: Person, settings: LegalSettings) => mayManage(person, settings) || settings.viewRoles.includes(person.role)

// The Legal page is for admins and the roles the admin ticks. A restricted record is for admins and the people named on it,
// while their role still has the page.
export const canSee = (person: Person, settings: LegalSettings, doc: Guarded) =>
  person.isAdmin || (mayViewAll(person, settings) && (!doc.restricted || (doc.allowed ?? []).includes(person.email)))
