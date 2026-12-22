import { where } from 'firebase/firestore'
import { ownerFilter, useCollection, type Live, type Row } from '../crm/receivablesClient'
import type { Staff } from '../crm/staff'
import { Legal } from './Legal'
import type { Choice } from './legalTypes'

const text = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '')
const first = (row: Row) => ((Array.isArray(row.applicants) ? row.applicants[0] : null) ?? {}) as Row
const lastDigits = (value: unknown) => { const digits = text(value).replace(/\D/g, ''); return digits.length >= 4 ? `phone ending ${digits.slice(-4)}` : '' }
const choices = (rows: Row[], label: (row: Row) => unknown, hint: (row: Row) => string = () => ''): Choice[] =>
  rows.filter(row => row.archived !== true).map(row => ({ id: String(row.id), label: text(label(row)) || `No name (record ${String(row.id).slice(-4)})`, hint: hint(row) })).sort((a, b) => a.label.localeCompare(b.label))

// null tells the picker the list could not be read, which is not the same as having nothing in it.
const from = (list: Live<Row>, label: (row: Row) => unknown, hint?: (row: Row) => string) => (list.failed ? null : choices(list.rows, label, hint))

// What a legal record can be linked to, loaded only here. A list the role may not read is null.
export function LegalPage({ roleId, email, staff, roles }: { roleId: string; email: string; staff: Staff[]; roles: { id: string; label: string }[] }) {
  // An executive reads only their own deals and customers, and must ask for just those.
  const mine = () => ownerFilter(roleId, email)
  const customers = useCollection('crm_customers', roleId, mine)
  const deals = useCollection('crm_deals', roleId, mine)
  const units = useCollection('crm_units', 'all', () => [])
  const partners = useCollection('crm_partners', 'all', () => [])
  const subjects = {
    customer: from(customers, row => first(row).name, row => lastDigits(first(row).phone)),
    deal: from(deals, row => row.customer, row => text(row.unit)),
    unit: from(units, row => row.unit ?? row.no ?? row.id),
    partner: from(partners, row => row.name),
  }
  return <Legal isAdmin={roleId === 'admin'} staff={staff} roles={roles} subjects={subjects} />
}
