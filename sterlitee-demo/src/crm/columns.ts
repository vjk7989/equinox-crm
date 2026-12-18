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
