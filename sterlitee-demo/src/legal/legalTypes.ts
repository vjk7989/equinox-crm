import type { Item, SubjectKind } from '../../functions/src/legal/legalLib'

export type Link = { kind: SubjectKind; id: string }
// hint tells records with one name apart: an email for staff, the phone's last digits or the villa for a customer.
export type Choice = { id: string; label: string; hint?: string }
// null: this role may not read that list.
export type Choices = Partial<Record<SubjectKind, Choice[] | null>>
export type Version = { n: number; name: string; size: number; note: string; by: string; at: string }
export type LegalDoc = { id: string; title: string; typeId: string; statusId: string; links: Link[]; restricted: boolean; allowed?: string[]; archived: boolean; rev: number; versions: Version[]; updatedAt: string }
export type DocList = { docs: LegalDoc[]; more: boolean; types: Item[]; statuses: Item[]; canManage: boolean; viewRoles?: string[]; manageRoles?: string[]; version?: number }
type Shared = { id: string; title: string; links: Link[]; owners: string[]; restricted: boolean; allowed?: string[]; archived: boolean; rev: number }
export type Obligation = Shared & { dueDate: string; status: 'open' | 'done'; outcome: string }
export type Hearing = { id: string; date: string; purpose: string; outcome: string; cancelled: boolean }
export type Case = Shared & { caseNumber: string; court: string; status: string; hearings: Hearing[] }
export type Entry = Obligation | Case
export type Register = { items: Entry[]; more: boolean; canManage: boolean; caseStatuses: Item[]; reminderDays: number[]; hearingDays: number[] }

export const KIND_LABELS: Record<SubjectKind, string> = { customer: 'Customer', deal: 'Deal', project: 'Project', unit: 'Unit', partner: 'Partner', company: 'Company' }
export const labelIn = (items: { id: string; label: string }[], id: string) => items.find(item => item.id === id)?.label ?? 'Removed from the list'
export const stepsText = (days: number[]) => (days.length ? `Reminders ${days.join(', ')} days before.` : 'Reminders are off.')
// "90, 30, 7" from the settings boxes; empty means no reminders. null when something is not a day count.
export function parseSteps(text: string): number[] | null {
  const days = text.split(/[\s,]+/).filter(Boolean).map(Number)
  return days.length <= 6 && days.every(day => Number.isInteger(day) && day >= 0 && day <= 365) ? days : null
}

export function named(items: Choice[]): Choice[] {
  const same = (a: Choice, b: Choice) => a.label.trim().toLowerCase() === b.label.trim().toLowerCase()
  return items.map(item => {
    const twins = items.filter(other => same(item, other))
    if (twins.length < 2) return item
    const hintIsEnough = item.hint && twins.filter(other => other.hint === item.hint).length === 1
    return { ...item, label: `${item.label} (${hintIsEnough ? item.hint : [item.hint, `record ${item.id.slice(-4)}`].filter(Boolean).join(', ')})` }
  })
}
export const staffChoices = (staff: { email: string; name: string }[], chosen: string[]) => named([
  ...staff.map(person => ({ id: person.email, label: person.name, hint: person.email })),
  ...chosen.filter(email => !staff.some(person => person.email === email)).map(email => ({ id: email, label: `${email} (left)` })),
])

// A newer stored copy replaces only what was not changed here, so typed text stays.
export function follow<T extends object>(draft: T, before: Partial<T>, after: Partial<T>): T {
  const next = { ...draft }
  for (const key of Object.keys(after) as (keyof T)[]) if (JSON.stringify(draft[key]) === JSON.stringify(before[key])) next[key] = after[key]!
  return next
}
