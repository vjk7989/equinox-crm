import { seesAllRecords, type Role } from '../auth/roles'
import { cleanReason, reasonError, type AssignSettings } from '../../functions/src/crm/assignLib'
import { handSelectableStatuses, type LeadStatus } from './leadStatuses'

type Row = Record<string, any>
export type BulkKind = 'assign' | 'status' | 'pin' | 'export' | 'tag'

export const toggleId = (selected: ReadonlySet<string>, id: string): Set<string> => {
  const next = new Set(selected)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}

// Select-all acts on the rows currently shown (after search and filters), and clears when they are all selected already.
export const toggleAll = (selected: ReadonlySet<string>, shownIds: string[]): Set<string> => (shownIds.length > 0 && shownIds.every(id => selected.has(id)) ? new Set() : new Set(shownIds))

// Only ids that still exist among the shown rows count, so a filter change cannot act on hidden rows.
export const selectedRows = (rows: Row[], selected: ReadonlySet<string>): Row[] => rows.filter(row => selected.has(String(row.id)))

// The reason rides on the lead; the lead trigger writes it to the history and clears it.
export const assignChanges = (person: { email: string; name: string }, reason = ''): Row => ({ exec: person.name, execEmail: person.email, ...(cleanReason(reason) ? { reassignReason: Array.from(cleanReason(reason)).slice(0, 300).join('') } : {}) })
// Single-lead reassignment: the same reason rule and the same written fields as the bulk Assign dialog.
export const reassignOutcome = (settings: AssignSettings, person: { email: string; name: string }, reason: string): { error: string } | { changes: Row } => {
  const error = reasonError(settings, reason)
  return error ? { error } : { changes: assignChanges(person, reason) }
}

// '' removes a pin; the trigger then puts the automatic band back.
export const pinChanges = (band: 'hot' | 'warm' | 'cold' | ''): Row => ({ scoreBandPin: band })

// A single mutation for the whole batch: one write, not one per lead.
export const patchMany = (rows: Row[], ids: string[], changes: Row): Row[] => {
  const targets = new Set(ids)
  return rows.map(row => (targets.has(String(row.id)) ? { ...row, ...changes } : row))
}

export const MAX_TAGS = 50

// Existing tags are never dropped; new ids beyond MAX_TAGS are skipped (and reported by tagsSkipped).
function tagsAfter(row: Row, add: string[], remove: string[]): { current: string[]; next: string[]; skipped: string[] } {
  const custom: Row = typeof row.custom === 'object' && row.custom !== null && !Array.isArray(row.custom) ? row.custom : {}
  const current: string[] = Array.isArray(custom.tags) ? custom.tags.filter((tag: unknown): tag is string => typeof tag === 'string') : []
  const next = current.filter(tag => !remove.includes(tag))
  const skipped: string[] = []
  for (const tag of new Set(add)) {
    if (remove.includes(tag) || next.includes(tag)) continue
    if (next.length >= MAX_TAGS) skipped.push(tag)
    else next.push(tag)
  }
  return { current, next, skipped }
}

// Adds and removes tag ids on each row; the change carries only custom.tags (the store merges it into the row's custom map). Unchanged rows are skipped.
export const tagChanges = (rows: Row[], add: string[], remove: string[]): { id: string; changes: Row }[] =>
  rows.flatMap(row => {
    const { current, next } = tagsAfter(row, add, remove)
    return next.length === current.length && next.every((tag, index) => tag === current[index]) ? [] : [{ id: String(row.id), changes: { custom: { tags: next } } }]
  })

// How many rows could not take at least one of the new tags (for the "skipped on N records" note).
export const tagRowsSkipped = (rows: Row[], add: string[], remove: string[]): number => rows.filter(row => tagsAfter(row, add, remove).skipped.length > 0).length

// Tag ids that did not fit on at least one row (max MAX_TAGS), so the screen can say "max 50 tags".
export const tagsSkipped = (rows: Row[], add: string[], remove: string[]): string[] => [...new Set(rows.flatMap(row => tagsAfter(row, add, remove).skipped))]

export const confirmText = (kind: BulkKind, count: number, detail: string, record = 'lead'): string => {
  const noun = count === 1 ? record : record + 's'
  if (kind === 'tag') return `${detail} on ${count} ${noun}?`
  if (kind === 'assign') return `Assign ${count} ${noun} to ${detail}?`
  if (kind === 'pin') return `Pin the score band of ${count} ${noun} to ${detail}?`
  if (kind === 'status') return `Change the status of ${count} ${noun} to ${detail}?`
  return `Export ${count} ${noun} to a CSV file?`
}

// What the audit log records: counts only, no names or numbers.
export const auditDetail = (kind: BulkKind, count: number): { event: 'bulk_update' | 'export'; detail: string } =>
  kind === 'export' ? { event: 'export', detail: `leads ${count} rows` } : { event: 'bulk_update', detail: `${kind} ${count}` }

// Deal-driven statuses (Negotiation, Sold) come from deals, never from a bulk pick.
// Statuses that ask for a loss reason go through the single-lead modal, so a bulk change cannot skip the reason.
export const bulkStatusOptions = (statuses: LeadStatus[]): LeadStatus[] => handSelectableStatuses(statuses).filter(status => !status.needsLossReason)

// Reassigning is for people who see everyone's leads; an own-records role has no one to hand leads to.
export const canBulkAssign = (role: Role): boolean => seesAllRecords(role, 'leads')
