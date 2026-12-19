// Admin-defined custom fields: definitions, sanitiser and value validation. Pure and import-free so the browser and the functions share it.
// Values live at record.custom.<fieldId>. Interface note: docs/custom-fields.md.
export const FIELD_TYPES = ['text', 'number', 'date', 'select', 'multiselect', 'checkbox', 'file'] as const
export type FieldType = (typeof FIELD_TYPES)[number]
// Open set: any entity id matching ENTITY_ID is accepted, these are the ones the CRM knows today.
export const KNOWN_ENTITIES = ['leads', 'units', 'deals', 'customers', 'vendors', 'employees', 'visits', 'payments', 'tasks'] as const
import type { ConfigItem, Lists as MasterLists } from './listsLib'
export type CustomValue = string | number | boolean | string[] | null

export type FieldDef = {
  id: string
  entity: string
  label: string
  type: FieldType
  listId?: string // select / multiselect: id of an admin master list
  required: boolean
  order: number
  section: string
  viewRoles: string[] // empty = every role
  editRoles: string[] // empty = every role that can edit the record
  showInList: boolean
  filterable: boolean
  active: boolean // false hides the field everywhere but keeps its stored data
  builtIn?: boolean // cannot be deleted (hide only)
}

export const ADMIN_ROLE = 'admin'
export const MAX_FIELDS = 200
export const MAX_CUSTOM_KEYS = 100
export const MAX_TEXT = 500
const MAX_MULTI = 50
const FIELD_ID = /^[a-z][A-Za-z0-9]{0,39}$/
const ENTITY_ID = /^[a-z][a-z0-9_]{1,29}$/
const LIST_ID = /^[A-Za-z][\w-]{0,59}$/
// Names that exist on every object: never valid as field or list ids (they would read from, or write to, the prototype).
const RESERVED = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__'])
const ROLE_ID = /^[\w-]{1,30}$/

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key)
const trimmed = (value: unknown) => (typeof value === 'string' ? value.trim() : '') // no clipping: an over-long id is rejected, not turned into another id
const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const roles = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.filter((role): role is string => typeof role === 'string' && ROLE_ID.test(role)))].slice(0, 20) : [])

const seed = (id: string, label: string, type: FieldType, order: number, listId?: string): FieldDef => ({
  id, entity: 'leads', label, type, ...(listId ? { listId } : {}), required: false, order, section: 'Buying profile', viewRoles: [], editRoles: [], showInList: false, filterable: type === 'select', active: true,
})
// Lead profile fields (quote section 03). Admin can edit or remove them; used only while no fields were ever saved.
export const DEFAULT_FIELD_DEFS: FieldDef[] = [
  seed('fundingSource', 'Funding source', 'select', 10, 'c-fundingsources'),
  seed('purchaseTimeline', 'Purchase timeline', 'select', 20, 'c-purchasetimelines'),
  seed('decisionMakers', 'Decision makers', 'text', 30),
]
export const freshDefaultFieldDefs = (): FieldDef[] => DEFAULT_FIELD_DEFS.map(def => ({ ...def, viewRoles: [], editRoles: [] }))

function sanitizeDef(raw: unknown): FieldDef | null {
  if (!isRecord(raw)) return null
  const id = trimmed(raw.id)
  const entity = trimmed(raw.entity)
  const label = clip(raw.label, 60)
  const type = FIELD_TYPES.find(item => item === raw.type)
  if (RESERVED.has(id) || !FIELD_ID.test(id) || !ENTITY_ID.test(entity) || !label || !type) return null
  const listId = trimmed(raw.listId)
  const isList = type === 'select' || type === 'multiselect'
  if (isList && (RESERVED.has(listId) || !LIST_ID.test(listId))) return null
  const order = Number(raw.order)
  return {
    id, entity, label, type, ...(isList ? { listId } : {}), required: raw.required === true, order: Number.isFinite(order) ? Math.round(order) : 0, section: clip(raw.section, 40),
    viewRoles: roles(raw.viewRoles), editRoles: roles(raw.editRoles), showInList: raw.showInList === true, filterable: raw.filterable === true && type !== 'file', active: raw.active !== false,
    ...(raw.builtIn === true ? { builtIn: true } : {}),
  }
}

const isTagField = (def: { id: string; entity: string }) => def.id === TAG_FIELD_ID && def.entity in TAG_LISTS
// A saved tags field keeps the admin's label, order and flags; only what the built-in needs is put right (type, own list, and on again when the type had to be fixed).
function repairTagField(raw: unknown): unknown {
  if (!isRecord(raw) || !isTagField({ id: trimmed(raw.id), entity: trimmed(raw.entity) })) return raw
  const wrongType = raw.type !== 'multiselect'
  return { ...raw, type: 'multiselect', listId: TAG_LISTS[trimmed(raw.entity)], ...(wrongType ? { filterable: true, showInList: true } : {}) }
}

// Built-in tag field per entity, each pointing at its own system list. The admin can relabel, hide and reorder them, never drop them.
export const TAG_FIELD_ID = 'tags'
export const TAG_LISTS: Record<string, string> = { leads: 'leadTags', units: 'unitTags', deals: 'dealTags', customers: 'customerTags' }
const tagDef = (entity: string): FieldDef => ({
  id: TAG_FIELD_ID, entity, label: 'Tags', type: 'multiselect', listId: TAG_LISTS[entity], required: false, order: 900, section: 'Tags', viewRoles: [], editRoles: [], showInList: true, filterable: true, active: true, builtIn: true,
})
function ensureTagFields(defs: FieldDef[]): FieldDef[] {
  const result = defs.map(def => {
    if (!isTagField(def)) return def
    return { ...def, type: 'multiselect' as const, listId: TAG_LISTS[def.entity], builtIn: true }
  })
  for (const entity of Object.keys(TAG_LISTS)) if (!result.some(def => def.entity === entity && def.id === TAG_FIELD_ID)) result.push(tagDef(entity))
  return result
}

// Absent or damaged input gives the defaults; an array (even empty) is the admin's own set. Duplicate entity+id pairs keep the first.
export function sanitizeFieldDefs(raw: unknown): FieldDef[] {
  if (!Array.isArray(raw)) return ensureTagFields(freshDefaultFieldDefs())
  const seen = new Set<string>()
  const defs: FieldDef[] = []
  // The built-in tag fields never count toward the caps, so they can never push out an admin field.
  const counted = (list: FieldDef[]) => list.filter(def => !isTagField(def))
  for (const item of raw) {
    const def = sanitizeDef(repairTagField(item))
    if (!def || seen.has(`${def.entity}/${def.id}`)) continue
    if (!isTagField(def) && counted(defs.filter(other => other.entity === def.entity)).length >= MAX_CUSTOM_KEYS) continue
    seen.add(`${def.entity}/${def.id}`)
    defs.push(def)
    if (counted(defs).length >= MAX_FIELDS) break
  }
  return ensureTagFields(defs)
}

// Admin save path: a message when a definition would be dropped by the sanitiser for exceeding the per-entity cap, else null.
export function fieldDefsError(defs: FieldDef[]): string | null {
  const counts: Record<string, number> = Object.create(null)
  for (const def of defs) if (!isTagField(def)) counts[def.entity] = (counts[def.entity] ?? 0) + 1
  const over = Object.keys(counts).find(entity => counts[entity] > MAX_CUSTOM_KEYS)
  return over ? `At most ${MAX_CUSTOM_KEYS} custom fields per record type (${over} has ${counts[over]})` : null
}

// Save-time guard: built-in fields of `previous` cannot be dropped and keep their identity and type; everything else stays editable.
export function protectBuiltIns(next: FieldDef[], previous: FieldDef[]): FieldDef[] {
  const find = (list: FieldDef[], def: FieldDef) => list.find(item => item.entity === def.entity && item.id === def.id)
  const fix = (def: FieldDef, old?: FieldDef): FieldDef => {
    const { builtIn: _claimed, ...rest } = def // only a field already saved as built-in keeps the flag
    if (!old) return rest
    const { listId: _list, ...bare } = rest
    return { ...bare, type: old.type, ...(old.listId ? { listId: old.listId } : {}), ...(old.builtIn ? { builtIn: true } : {}) }
  }
  const result = next.map(def => fix(def, find(previous, def)))
  for (const old of previous) if (old.builtIn && !find(result, old)) result.push(fix(old, old))
  return result
}

const allowed = (list: string[], role: string | null) => role === null || role === ADMIN_ROLE || list.length === 0 || list.includes(role)
const byOrder = (a: FieldDef, b: FieldDef) => a.order - b.order || a.label.localeCompare(b.label)

// Active fields of one entity the role may see, in admin order. role null = the server (no role filter).
export const visibleDefs = (defs: FieldDef[], entity: string, role: string | null): FieldDef[] =>
  defs.filter(def => def.entity === entity && def.active && allowed(def.viewRoles, role)).sort(byOrder)
export const editableDefs = (defs: FieldDef[], entity: string, role: string | null): FieldDef[] => visibleDefs(defs, entity, role).filter(def => allowed(def.editRoles, role))

export type Lists = Record<string, string[]> // list id -> active item ids
// Active item ids of every master list (built-in by name, admin-created by their c-… id): the `lists` option of validateValues.
export function activeListItems(lists: MasterLists): Lists {
  const out: Lists = Object.create(null)
  for (const [name, value] of Object.entries(lists)) if (Array.isArray(value) && !RESERVED.has(name)) out[name] = (value as ConfigItem[]).filter(item => item.active).map(item => item.id)
  for (const [id, list] of Object.entries(lists.custom ?? {})) if (!RESERVED.has(id)) out[id] = list.items.filter(item => item.active).map(item => item.id)
  return out
}

export type ValidateOptions = { lists?: Lists; partial?: boolean } // partial: only keys present are checked (updates)
export type ValidationResult = { ok: boolean; values: Record<string, CustomValue>; errors: Record<string, string> }

const isEmpty = (value: unknown) => value === undefined || value === null || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0)
const DATE = /^\d{4}-\d{2}-\d{2}$/
function validDate(value: string) {
  if (!DATE.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

// Returns the coerced value or an error text. Value is never empty here.
function coerce(def: FieldDef, value: unknown, lists: Lists): { value: CustomValue } | { error: string } {
  const found = def.listId && own(lists, def.listId) ? lists[def.listId] : undefined
  const items = Array.isArray(found) ? found : undefined
  switch (def.type) {
    case 'text': {
      if (typeof value !== 'string') return { error: 'Must be text' }
      return value.trim().length > MAX_TEXT ? { error: `At most ${MAX_TEXT} characters` } : { value: value.trim() }
    }
    case 'number': {
      const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
      return Number.isFinite(number) ? { value: number } : { error: 'Must be a number' }
    }
    case 'date':
      return typeof value === 'string' && validDate(value.trim()) ? { value: value.trim() } : { error: 'Must be a date (YYYY-MM-DD)' }
    case 'checkbox': {
      if (typeof value === 'boolean') return { value }
      return value === 'true' || value === 'false' ? { value: value === 'true' } : { error: 'Must be yes or no' }
    }
    case 'select':
      if (typeof value !== 'string') return { error: 'Must be one of the list items' }
      return items?.includes(value) ? { value } : { error: 'Not an item of the list' }
    case 'multiselect': {
      if (!Array.isArray(value) || value.length > MAX_MULTI || value.some(item => typeof item !== 'string')) return { error: 'Must be a list of items' }
      const picked = [...new Set(value as string[])]
      return picked.every(item => items?.includes(item)) ? { value: picked } : { error: 'Not an item of the list' }
    }
    case 'file':
      return typeof value === 'string' && value.length <= 300 && value.startsWith('custom/') && !value.includes('..') ? { value } : { error: 'Not a valid file' }
  }
}

// defs: the definitions of ONE entity (use visibleDefs/editableDefs). Output holds only fields the role may edit; merge it into record.custom.
// A key sent empty clears the stored value (null). Inactive fields and unknown keys are ignored.
export function validateValues(defs: FieldDef[], values: unknown, role: string | null, options: ValidateOptions = {}): ValidationResult {
  const input = isRecord(values) ? values : {}
  const lists = options.lists ?? {}
  const result: ValidationResult = { ok: true, values: {}, errors: {} }
  for (const def of defs.slice(0, MAX_CUSTOM_KEYS)) {
    if (def.id === '__proto__') continue
    if (!def.active || !allowed(def.viewRoles, role) || !allowed(def.editRoles, role)) continue
    const sent = own(input, def.id)
    if (!sent && options.partial) continue
    const value = sent ? input[def.id] : undefined
    const empty = isEmpty(value) || (def.type === 'checkbox' && value === false && !def.required)
    if (def.type === 'checkbox' && def.required && value !== true && value !== 'true') result.errors[def.id] = `${def.label} is required`
    else if (isEmpty(value) && def.required) result.errors[def.id] = `${def.label} is required`
    else if (empty) {
      if (sent) result.values[def.id] = def.type === 'checkbox' ? false : null
    } else {
      const coerced = coerce(def, value, lists)
      if ('error' in coerced) result.errors[def.id] = `${def.label}: ${coerced.error}`
      else result.values[def.id] = coerced.value
    }
  }
  result.ok = Object.keys(result.errors).length === 0
  return result
}
