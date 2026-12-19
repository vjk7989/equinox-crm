import { seesAllRecords, type Role } from '../auth/roles'
import { handSelectableStatuses, type LeadStatus } from './leadStatuses'

type Row = Record<string, any>
export type BulkKind = 'assign' | 'status' | 'pin' | 'export'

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
export const assignChanges = (person: { email: string; name: string }, reason = ''): Row => ({ exec: person.name, execEmail: person.email, ...(reason.trim() ? { reassignReason: reason.trim().slice(0, 300) } : {}) })

// '' removes a pin; the trigger then puts the automatic band back.
export const pinChanges = (band: 'hot' | 'warm' | 'cold' | ''): Row => ({ scoreBandPin: band })

// A single mutation for the whole batch: one write, not one per lead.
export const patchMany = (rows: Row[], ids: string[], changes: Row): Row[] => {
  const targets = new Set(ids)
  return rows.map(row => (targets.has(String(row.id)) ? { ...row, ...changes } : row))
}

export const confirmText = (kind: BulkKind, count: number, detail: string): string => {
  const noun = count === 1 ? 'lead' : 'leads'
  if (kind === 'assign') return `Assign ${count} ${noun} to ${detail}?`
  if (kind === 'pin') return `Pin the score band of ${count} ${noun} to ${detail}?`
  if (kind === 'status') return `Change the status of ${count} ${noun} to ${detail}?`
  return `Export ${count} ${noun} to a CSV file?`
}

// What the audit log records: counts only, no names or numbers.
export const auditDetail = (kind: BulkKind, count: number): { event: 'bulk_update' | 'export'; detail: string } =>
  kind === 'export' ? { event: 'export', detail: `leads ${count} rows` } : { event: 'bulk_update', detail: `${kind} ${count}` }

// Deal-driven statuses (Negotiation, Sold) come from deals, never from a bulk pick.
export const bulkStatusOptions = (statuses: LeadStatus[]): LeadStatus[] => handSelectableStatuses(statuses)

// Reassigning is for people who see everyone's leads; an own-records role has no one to hand leads to.
export const canBulkAssign = (role: Role): boolean => seesAllRecords(role, 'leads')
