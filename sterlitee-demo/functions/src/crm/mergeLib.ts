type Row = Record<string, unknown>
// Never copied from the other lead: identity, ownership, workflow state and bookkeeping.
export const NOT_FILLED = new Set(['id', 'archived', 'mergedInto', 'mergedAt', 'registrations', 'created', 'exec', 'execEmail', 'status', 'updatedBy', 'updated', 'score', 'scoreBand', 'scoreBandPin', 'scoreAt', 'temperature', 'archivedAt', 'archivedBy', 'phoneKey', 'partner', 'erasedAt', 'eraseMark'])

// In movedRecords: the merge began before records were noted, so what moved before this is unknown.
export const EARLIER_UNKNOWN = 'earlier-unknown'

export const isBlank = (value: unknown) => value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

// Pure: which blank primary fields the other lead fills, and the history entries appended to the primary.
export function planMerge(primary: Row, other: Row, otherId: string): { fill: Row; registrations: Row[] } {
  const fill: Row = {}
  for (const [key, value] of Object.entries(other)) if (!NOT_FILLED.has(key) && !isBlank(value) && isBlank(primary[key])) fill[key] = value
  // The lookup key belongs to the phone it was made from.
  if ('phone' in fill && !isBlank(other.phoneKey)) fill.phoneKey = other.phoneKey
  const theirs = Array.isArray(other.registrations) ? (other.registrations as Row[]) : []
  const own: Row = { mergedFrom: otherId, ...(isBlank(other.source) ? {} : { source: other.source }), ...(isBlank(other.created) ? {} : { at: other.created }), ...(isBlank(other.partner) || other.partner === primary.partner ? {} : { partner: other.partner }) }
  return { fill, registrations: [...theirs, own] }
}
