import { labelOf, type ConfigItem } from '../../functions/src/crm/listsLib'
import { useCrmSettings } from './crmSettings'
import { followUpDay } from './followUp'
import { Button } from '../ui/Button'
import '../styles/hr.css'
import '../styles/tasks.css'

type Row = Record<string, any>
export type PendingFigure = { label: string; ids: string[] }
export type PendingGroup = { title: string; figures: PendingFigure[] }

const AGES = ['No date', 'Not due yet', 'Due today', '1 to 7 days late', '8 to 30 days late', 'Over 30 days late']
const DAY_MS = 86_400_000

// Counted in India days, against the date the task is due.
export function ageOf(start: unknown, today: string): string {
  const due = Date.parse(String(start ?? ''))
  if (!(due > 0)) return AGES[0]
  const late = (Date.parse(today) - Date.parse(followUpDay(0, new Date(due)))) / DAY_MS
  return AGES[late < 0 ? 1 : late === 0 ? 2 : late <= 7 ? 3 : late <= 30 ? 4 : 5]
}

// By email, so two people with one name stay apart; a shared task counts for each of its people.
const peopleOf = (task: Row): string[] => {
  const emails = [...new Set<string>([task.execEmail, ...(task.teamEmails ?? [])].filter(Boolean))]
  return emails.length ? emails : [String(task.exec ?? '')]
}

function personFigures(open: Row[], staff: { email: string; name: string }[]): PendingFigure[] {
  const found = new Map<string, string[]>()
  for (const task of open) for (const who of peopleOf(task)) found.set(who, [...(found.get(who) ?? []), String(task.id)])
  const nameOf = (who: string) => staff.find(person => person.email === who)?.name ?? String(open.find(task => task.execEmail === who && task.exec)?.exec ?? (who || 'Not assigned'))
  // Sorted on the bare name, so two people who share one keep their order.
  const people = [...found].map(([who, ids]) => ({ who, name: nameOf(who), ids })).sort((a, b) => b.ids.length - a.ids.length || a.name.localeCompare(b.name))
  return people.map(({ who, name, ids }) => ({ label: people.filter(other => other.name === name).length > 1 ? `${name} (${who})` : name, ids }))
}

export function pendingGroups(tasks: Row[], today: string, lists: { departments: ConfigItem[]; projects: ConfigItem[] }, staff: { email: string; name: string }[] = []): PendingGroup[] {
  const open = tasks.filter(task => task.status !== 'Done' && task.status !== 'Cancelled')
  const group = (title: string, keyOf: (task: Row) => string): PendingGroup => {
    const found = new Map<string, string[]>()
    for (const task of open) found.set(keyOf(task), [...(found.get(keyOf(task)) ?? []), String(task.id)])
    return { title, figures: [...found].map(([label, ids]) => ({ label, ids })).sort((a, b) => b.ids.length - a.ids.length || a.label.localeCompare(b.label)) }
  }
  const named = (items: ConfigItem[], id: unknown) => (id ? labelOf(items, String(id)) : 'Not set')
  const age = group('By age', task => ageOf(task.start, today))
  return [
    { title: 'By person', figures: personFigures(open, staff) },
    group('By department', task => named(lists.departments, task.departmentId)),
    group('By project', task => named(lists.projects, task.projectId)),
    { ...age, figures: age.figures.sort((a, b) => AGES.indexOf(a.label) - AGES.indexOf(b.label)) },
  ]
}

export function PendingWork({ tasks, staff, onOpen }: { tasks: Row[]; staff: { email: string; name: string }[]; onOpen: (figure: PendingFigure) => void }) {
  const { lists } = useCrmSettings()
  const groups = pendingGroups(tasks, followUpDay(0), lists, staff)
  if (!groups[0].figures.length) return <p className="muted">No open tasks.</p>
  return <>{groups.map(group => <div className="panel" key={group.title}>
    <h4>{group.title}</h4>
    {group.title === 'By person' && <p className="muted">A task shared by several people counts once for each.</p>}
    <div className="hr-actions">{group.figures.map(figure => <Button key={figure.label} onClick={() => onOpen({ label: `${group.title.replace('By ', '')}: ${figure.label}`, ids: figure.ids })}>{figure.label}: {figure.ids.length}</Button>)}</div>
  </div>)}</>
}
