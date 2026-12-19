import { visibleDefs, type FieldDef } from '../../functions/src/crm/customFieldsLib'
import type { Lists } from '../../functions/src/crm/listsLib'
type Row = Record<string, any>
type ColumnLike = { key: string; kind?: string; hasValue?: (row: Row) => boolean }

const isEmpty = (value: unknown, kind?: string) => value == null || value === '' || value === 'undefined' || value === 'null' || (kind === 'money' && !Number(value))

// A column with nothing in any loaded row is noise. The title column always stays so rows remain identifiable.
export const emptyColumnKeys = (columns: ColumnLike[], rows: Row[], keep: string[]): string[] =>
  rows.length === 0 ? [] : columns.filter(column => !keep.includes(column.key) && rows.every(row => (column.hasValue ? !column.hasValue(row) : isEmpty(row[column.key], column.kind)))).map(column => column.key)

// The user's choices (true shown, false hidden) win over the automatic hiding.
export type ColumnChoices = Record<string, boolean>

export function visibleColumns<TColumn extends ColumnLike>(columns: TColumn[], rows: Row[], choices: ColumnChoices, keep: string[]): TColumn[] {
  const empty = new Set(emptyColumnKeys(columns, rows, keep))
  return columns.filter(column => keep.includes(column.key) || (column.key in choices ? choices[column.key] : !empty.has(column.key)))
}

const storageKey = (email: string, module: string) => `sterlitee.columns.${email.toLowerCase()}.${module}`

export function loadChoices(email: string, module: string, storage?: Pick<Storage, 'getItem'>): ColumnChoices {
  try {
    storage ??= localStorage
    const raw: unknown = JSON.parse(storage.getItem(storageKey(email, module)) ?? '{}')
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? Object.fromEntries(Object.entries(raw).filter(([, value]) => typeof value === 'boolean')) : {}
  } catch {
    return {}
  }
}

export function saveChoices(email: string, module: string, choices: ColumnChoices, storage?: Pick<Storage, 'setItem'>): void {
  try {
    storage ??= localStorage
    storage.setItem(storageKey(email, module), JSON.stringify(choices))
  } catch {
    // Private mode or a full disk: the choice just lasts for this visit.
  }
}

// Custom fields (OA1.9). Row values live at row.custom[id]; list cells use a flat `cf_<id>` key so sorting and searching work unchanged.
export const CUSTOM_COLUMN_PREFIX = 'cf_'
type ListItem = { id: string; label: string; active: boolean }

// Items of the list a dropdown field points at: a built-in list by name or an admin list by id.
export const itemsOfList = (lists: Lists, listId: string | undefined): ListItem[] => {
  const named = listId ? (lists as unknown as Record<string, unknown>)[listId] : undefined
  return Array.isArray(named) ? (named as ListItem[]) : (listId ? lists.custom[listId]?.items : undefined) ?? []
}

const customMap = (row: Row): Row => (typeof row.custom === 'object' && row.custom !== null && !Array.isArray(row.custom) ? row.custom : {})

// The text a value shows as in a list cell or a CSV: list labels, Yes/No, file name.
export function customDisplay(def: FieldDef, value: unknown, lists: Lists): string {
  if (value === null || value === undefined || value === '') return ''
  const label = (id: unknown) => itemsOfList(lists, def.listId).find(item => item.id === id)?.label ?? String(id)
  if (def.type === 'select') return label(value)
  if (def.type === 'multiselect') return Array.isArray(value) ? value.map(label).join('; ') : ''
  if (def.type === 'checkbox') return value === true ? 'Yes' : 'No'
  if (def.type === 'file') return String(value).split('/').pop() ?? ''
  return String(value)
}

export const customListColumns = (fields: FieldDef[], entity: string, role: string, lists: Lists) =>
  visibleDefs(fields, entity, role).filter(def => def.showInList).map(def => ({ key: CUSTOM_COLUMN_PREFIX + def.id, label: def.label, w: 140, def, lists }))

export const withCustomColumns = (rows: Row[], columns: ReturnType<typeof customListColumns>): Row[] =>
  columns.length ? rows.map(row => ({ ...row, ...Object.fromEntries(columns.map(column => [column.key, customDisplay(column.def, customMap(row)[column.def.id], column.lists)])) })) : rows

// Select, multiselect and date fields marked filterable that the role may see.
export const customFilterDefs = (fields: FieldDef[], entity: string, role: string): FieldDef[] =>
  visibleDefs(fields, entity, role).filter(def => def.filterable && (def.type === 'select' || def.type === 'multiselect' || def.type === 'date'))

// filters: select -> `<id>` is the item id; multiselect -> `<id>` is item ids joined by `|`, a row matches when it has any of them; date -> `<id>:from` / `<id>:to` (YYYY-MM-DD). Empty entries are ignored.
export const MULTI_FILTER_SEPARATOR = '|'
export function matchesCustomFilters(row: Row, defs: FieldDef[], filters: Record<string, string>): boolean {
  const values = customMap(row)
  return defs.every(def => {
    if (def.type === 'select') return !filters[def.id] || values[def.id] === filters[def.id]
    if (def.type === 'multiselect') {
      const wanted = (filters[def.id] ?? '').split(MULTI_FILTER_SEPARATOR).filter(Boolean)
      const have = values[def.id]
      return wanted.length === 0 || (Array.isArray(have) && wanted.some(id => have.includes(id)))
    }
    const from = filters[def.id + ':from']
    const to = filters[def.id + ':to']
    const value = typeof values[def.id] === 'string' ? String(values[def.id]) : ''
    return (!from && !to) || (value !== '' && (!from || value >= from) && (!to || value <= to))
  })
}

// Original-source columns are hidden until the user turns them on.
export const SOURCE_COLUMNS = [
  { key: 'firstSource', label: 'Original source', w: 130 },
  { key: 'medium', label: 'Original medium', w: 120 },
  { key: 'campaign', label: 'Original campaign', w: 150 },
  { key: 'landingPage', label: 'Landing page', w: 200 },
]
export const SOURCE_COLUMNS_HIDDEN: ColumnChoices = Object.fromEntries(SOURCE_COLUMNS.map(column => [column.key, false]))
