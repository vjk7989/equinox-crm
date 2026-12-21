export type SortableRow = Record<string, unknown>
export type SortSpec = { k: string; d: 1 | -1 }

const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
}

// `sortValue` turns a row into the thing to compare (a label, a rank); blanks and 0 on a numeric key always go last.
export function sortRows<T extends SortableRow>(rows: readonly T[], sort: SortSpec, sortValue: (row: T) => unknown = row => row[sort.k], numeric = false): T[] {
  const empty = (value: unknown) => isBlank(value) || (numeric && !(Number(value) > 0))
  return [...rows].sort((a, b) => {
    const left = sortValue(a)
    const right = sortValue(b)
    const leftEmpty = empty(left)
    const rightEmpty = empty(right)
    if (leftEmpty || rightEmpty) return leftEmpty === rightEmpty ? 0 : leftEmpty ? 1 : -1
    const order = numeric || (typeof left === 'number' && typeof right === 'number')
      ? Number(left) - Number(right)
      : natural.compare(String(left), String(right))
    return order * sort.d
  })
}
