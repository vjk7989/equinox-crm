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

// Invited users are real staff who have not signed in yet; only Deactivated ones are left out. One entry per email.
export function pickableStaff(users: { email: string; name: string; status: string; roleId?: string }[]): Staff[] {
  const seen = new Set<string>()
  return users.filter(user => user.roleId !== 'gre-desk' && (user.status === 'Active' || user.status === 'Invited'))
    .map(user => ({ email: user.email.trim().toLowerCase(), name: user.name }))
    .filter(person => !seen.has(person.email) && seen.add(person.email))
}
