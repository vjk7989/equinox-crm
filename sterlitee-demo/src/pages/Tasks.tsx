import { useState } from 'react'
import { CheckSquare, Filter, Plus, Search } from 'lucide-react'
import { canCreate, type Role } from '../auth/roles'
import { fmtDT } from '../data/util'
import { useCrmSettings } from '../crm/crmSettings'
import { kindLabel, type ScheduleKind } from '../crm/schedule'
import { Chip, SkeletonRows, TopBar } from '../ui'

type Row = Record<string, any>
type Filter = 'Open' | 'Done' | 'All'
type Item = { id: string; leadId: string; source: 'task' | 'visit'; title: string; kind: ScheduleKind; lead: string; exec: string; start: string; state: 'Open' | 'Done' | 'Cancelled'; calSync: string }
type TasksProps = { loading?: boolean; tasks: Row[]; visits: Row[]; role: Role; actions: { patchTask: (id: string, changes: Row) => void; patchVisit: (id: string, changes: Row) => void; onNew?: () => void } }

const VISIT_STATE: Record<string, Item['state']> = { Scheduled: 'Open', Rescheduled: 'Open', Completed: 'Done', 'No-show': 'Cancelled', Cancelled: 'Cancelled' }

const fromTask = (task: Row): Item => ({ id: task.id, leadId: task.leadId ?? '', source: 'task', title: task.title, kind: task.kind, lead: task.lead ?? '', exec: task.exec, start: task.start, state: task.status, calSync: task.calSync ?? '' })
const fromVisit = (visit: Row): Item => ({ id: visit.id, leadId: visit.leadId ?? '', source: 'visit', title: `Site visit: ${visit.lead}`, kind: 'site_visit', lead: visit.lead, exec: visit.exec, start: visit.when, state: VISIT_STATE[visit.status] ?? 'Open', calSync: visit.calSync ?? '' })

// Open items come first, soonest on top; finished ones follow, newest first.
const byPriority = (a: Item, b: Item) => (a.state === 'Open' ? 0 : 1) - (b.state === 'Open' ? 0 : 1) || (a.state === 'Open' ? a.start.localeCompare(b.start) : b.start.localeCompare(a.start))

function SyncBadge({ item }: { item: Item }) {
  if (item.state === 'Cancelled') return null
  if (item.calSync === 'synced') return <Chip v="Synced" color="green" />
  if (item.calSync === 'error') return null
  return <Chip v="Pending" color="gray" />
}

export function Tasks({ tasks, visits, role, actions, loading = false }: TasksProps) {
  const { scheduling } = useCrmSettings()
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('Open')
  const search = q.trim().toLowerCase()
  const list = [...tasks.map(fromTask), ...visits.map(fromVisit)]
    .filter(item => (filter === 'All' || item.state === filter) && (!search || (item.title + item.lead + item.exec).toLowerCase().includes(search)))
    .sort(byPriority)
  const calendarDown = role.id === 'admin' && [...tasks, ...visits].some(row => row.calSync === 'error')
  const editable = (item: Item) => item.state !== 'Cancelled' && canCreate(role, item.source === 'task' ? 'tasks' : 'visits')
  const toggle = (item: Item) => {
    const done = item.state === 'Done'
    if (item.source === 'task') actions.patchTask(item.id, { status: done ? 'Open' : 'Done' })
    else actions.patchVisit(item.id, { status: done ? 'Scheduled' : 'Completed' })
  }
  return (<>
    <TopBar title="Tasks" icon={<CheckSquare size={16} />}>
      <div className="search"><Search size={14} /><input placeholder="Search…" value={q} onChange={event => setQ(event.target.value)} /></div>
      <label className="sel"><Filter size={14} /><select aria-label="Show" value={filter} onChange={event => setFilter(event.target.value as Filter)}><option>Open</option><option>Done</option><option>All</option></select></label>
      {actions.onNew && canCreate(role, 'tasks') && <button className="btn pri" onClick={actions.onNew}><Plus size={14} />New</button>}
    </TopBar>
    <div className="pad">
      {calendarDown && <div className="note">Google Calendar isn't connected, so tasks aren't added to calendars.</div>}
      <div className="panel tasks">
      {loading && !tasks.length && !visits.length && <SkeletonRows />}
      {list.map(item => (
        <label key={item.source + item.id} className={'task' + (item.state === 'Done' ? ' done' : '')}>
          <input type="checkbox" checked={item.state === 'Done'} disabled={!editable(item)} onChange={() => toggle(item)} />
          <span className="tt">{item.leadId ? <a href={'#/leads/' + encodeURIComponent(item.leadId)}>{item.title}</a> : item.title}</span>
          <Chip v={kindLabel(item.kind, scheduling)} />
          <span className="muted">{item.exec}</span>
          <span className="muted">{item.start ? fmtDT(item.start) : '—'}</span>
          <SyncBadge item={item} />
        </label>
      ))}
      {!list.length && !(loading && !tasks.length && !visits.length) && <div className="empty">Nothing here.</div>}
    </div></div>
  </>)
}
