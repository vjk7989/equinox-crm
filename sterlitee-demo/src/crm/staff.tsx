import { useState } from 'react'
import { reassignOutcome } from './bulkActions'
import type { AssignSettings } from '../../functions/src/crm/assignLib'
export type Staff = { email: string; name: string }
type Row = Record<string, any>

// Assignees are picked by email (stable) and shown by name; records keep both so lists and rules can use either.
export function assigneeValue(record: Row, staff: Staff[]): string {
  const email = String(record.execEmail ?? '').trim().toLowerCase()
  if (staff.some(person => person.email === email)) return email
  return staff.find(person => person.name === record.exec)?.email ?? String(record.exec ?? '')
}

export const assigneePatch = (staff: Staff[], email: string): Row => {
  const wanted = email.trim().toLowerCase()
  const person = staff.find(item => item.email.trim().toLowerCase() === wanted)
  return person ? { exec: person.name, execEmail: person.email } : {}
}

export function AssigneeOptions({ record, staff }: { record: Row; staff: Staff[] }) {
  const current = assigneeValue(record, staff)
  return <>
    {!staff.some(person => person.email === current) && current !== '' && <option value={current}>{String(record.exec ?? current)}</option>}
    {staff.map(person => <option key={person.email} value={person.email.trim().toLowerCase()}>{person.name}</option>)}
  </>
}

// Leads ask for a reason before the owner changes (required when settings say so); Cancel leaves the owner alone. Other records change at once.
export function AssigneeField({ record, staff, askReason, assignment, disabled, onChange }: { record: Row; staff: Staff[]; askReason: boolean; assignment: AssignSettings; disabled?: boolean; onChange: (changes: Row) => void }) {
  const [pending, setPending] = useState<{ email: string; reason: string; error: string } | null>(null)
  const confirm = () => {
    if (!pending) return
    const person = staff.find(item => item.email.trim().toLowerCase() === pending.email.trim().toLowerCase())
    if (!person) return setPending(null)
    const outcome = reassignOutcome(assignment, person, pending.reason)
    if ('error' in outcome) return setPending({ ...pending, error: outcome.error })
    onChange(outcome.changes)
    setPending(null)
  }
  return <label className="in"><span>Assigned to</span><select value={assigneeValue(record, staff)} disabled={disabled} onChange={event => { if (askReason && event.target.value !== assigneeValue(record, staff)) setPending({ email: event.target.value, reason: '', error: '' }); else onChange(assigneePatch(staff, event.target.value)) }}><AssigneeOptions record={record} staff={staff} /></select>{pending && <><input aria-label="Reason for reassignment" placeholder={`Reason for reassignment${assignment.requireReason ? ' (required)' : ''}`} maxLength={300} value={pending.reason} onChange={event => setPending({ ...pending, reason: event.target.value, error: '' })} />{pending.error && <em className="err">{pending.error}</em>}<span className="acts"><button type="button" className="btn pri" onClick={confirm}>Reassign</button><button type="button" className="btn" onClick={() => setPending(null)}>Cancel</button></span></>}</label>
}

// Invited users are real staff who have not signed in yet; only Deactivated ones are left out. One entry per email.
export function pickableStaff(users: { email: string; name: string; status: string; roleId?: string }[]): Staff[] {
  const seen = new Set<string>()
  return users.filter(user => user.roleId !== 'gre-desk' && (user.status === 'Active' || user.status === 'Invited'))
    .map(user => ({ email: user.email.trim().toLowerCase(), name: user.name }))
    .filter(person => !seen.has(person.email) && seen.add(person.email))
}
