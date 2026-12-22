import { useMaskName } from '../crm/mask'
import { useRef, useState } from 'react'
import { CheckSquare, Filter, MapPin, Plus, Search, Repeat } from 'lucide-react'
import { canCreate, type Role } from '../auth/roles'
import { EmptyState } from '../ui/EmptyState'
import { fmtDT } from '../data/util'
import { useCrmSettings } from '../crm/crmSettings'
import { missingVisitFields } from '../crm/formSettings'
import { editedChanges, taskKindLabel, type ScheduleKind } from '../crm/schedule'
import { ScheduleModal } from '../crm/ScheduleModal'
import { Chip, SkeletonRows, TopBar } from '../ui'
import { Dialog, ConfirmDialog } from '../ui/Dialog'
import { Banner } from '../ui/Banner'
import { FilterBar } from '../ui/FilterBar'
import { activeItems, labelOf } from '../../functions/src/crm/listsLib'
import { seesAllRecords } from '../auth/roles'
import { useApprovals } from '../crm/approvalsClient'
import { closeTask } from '../crm/taskClient'
import { shownLabel, TaskDialog } from '../crm/TaskDialog'
import { RecurringTasks } from '../crm/RecurringTasks'
import { Badge } from '../ui/Badge'
import { PendingWork, type PendingFigure } from '../crm/PendingWork'
import { WorkReport } from '../crm/WorkReport'
import { Workflows } from '../crm/Workflows'
import { Tabs } from '../ui/Tabs'
import type { Staff } from '../crm/staff'
import { Button } from '../ui/Button'
import { CustomFieldInputs, customValuesOf, type CustomValues } from '../crm/customFieldInputs'
import { canCheckIn, currentPlace, feedbackCheck, feedbackDefs, isFeedback } from '../crm/visitFeedback'
import { useSubmit } from '../crm/useSubmit'
import { LoadMore, useVisibleRows } from '../ui/useVisibleRows'
import '../styles/tasks.css'

type Row = Record<string, any>
type Item = { id: string; leadId: string; source: 'task' | 'visit'; title: string; kind: ScheduleKind; lead: string; exec: string; start: string; state: 'Open' | 'Done' | 'Cancelled'; calSync: string; notes: string; row: Row }
// leads and patchLead let the feedback dialog ask for the lead fields the admin requires before a visit is done; without them there is no extra step.
// teamTasks: tasks where I am only a team member; archivedTasks: shown under the Archived filter.
type TasksProps = { email?: string; staff?: Staff[]; roles?: { id: string; label: string }[]; teamTasks?: Row[]; archivedTasks?: Row[]; loading?: boolean; tasks: Row[]; visits: Row[]; leads?: Row[]; staffNames?: string[]; role: Role; actions: { patchLead?: (id: string, changes: Row) => void | Promise<void>; patchTask: (id: string, changes: Row) => void | Promise<void>; patchVisit: (id: string, changes: Row) => void; checkIn?: (id: string, place: { lat: number; lng: number } | null) => Promise<void>; onNew?: () => void } }

const VISIT_STATE: Record<string, Item['state']> = { Scheduled: 'Open', Rescheduled: 'Open', Completed: 'Done', 'No-show': 'Cancelled', Cancelled: 'Cancelled' }

const fromTask = (task: Row): Item => ({ id: task.id, leadId: task.leadId ?? '', source: 'task', title: task.title, kind: task.kind, lead: task.lead ?? '', exec: task.exec, start: task.start, state: task.status === 'Done' || task.status === 'Cancelled' ? task.status : 'Open', calSync: task.calSync ?? '', notes: String(task.notes ?? ''), row: task })
const fromVisit = (visit: Row): Item => ({ id: visit.id, leadId: visit.leadId ?? '', source: 'visit', title: `Site visit: ${visit.lead}`, kind: 'site_visit', lead: visit.lead, exec: visit.exec, start: visit.when, state: VISIT_STATE[visit.status] ?? 'Open', calSync: visit.calSync ?? '', notes: '', row: visit })

// Open items come first, soonest on top; finished ones follow, newest first.
const byDate = (a: Item, b: Item) => (a.state === 'Open' ? 0 : 1) - (b.state === 'Open' ? 0 : 1) || (a.state === 'Open' ? Number(!a.start) - Number(!b.start) || a.start.localeCompare(b.start) : b.start.localeCompare(a.start))

// "Pending" only while a calendar sync is really waiting; finished items and a calendar that was never connected show nothing.
export const syncLabel = (state: Item['state'], calSync: string): 'Synced' | 'Pending' | null =>
  state !== 'Open' ? null : calSync === 'synced' ? 'Synced' : calSync === 'pending' ? 'Pending' : null

function SyncBadge({ item }: { item: Item }) {
  if (item.state === 'Cancelled') return null
  const label = syncLabel(item.state, item.calSync)
  if (label === 'Synced') return <Chip v="Synced" color="green" />
  return label === 'Pending' ? <Chip v="Pending" color="gray" /> : null
}

const REQUIRED_LEAD_LISTS = { config: { label: 'Config', list: 'configs' }, budgetRange: { label: 'Budget', list: 'budgetRanges' } } as const

// A task with approval or dependencies can only be closed by the server.
const needsServer = (row: Row) => row.approvalRequired === 1 || Boolean(row.dependsOn?.length)

export function Tasks({ tasks, visits, leads = [], staffNames = [], role, actions, loading = false, email = '', staff = [], teamTasks = [], archivedTasks = [], roles = [] }: TasksProps) {
  const { scheduling, fields, lists, forms, security, tasks: taskSettings } = useCrmSettings()
  const [feedback, setFeedback] = useState<Item | null>(null)
  const [entered, setEntered] = useState<CustomValues>({})
  const [leadEntered, setLeadEntered] = useState<Row>({})
  const [feedbackErrors, setFeedbackErrors] = useState<Record<string, string>>({})
  // Titles can quote a phone number ("Call back: +91..."); shown masked, stored as they are.
  const name = useMaskName()
  const checkInSave = useSubmit()
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState<Item | null>(null)
  const [filter, setFilter] = useState('Open')
  const [picked, setPicked] = useState({ kind: '', priority: '', person: '', department: '', project: '' })
  const [sort, setSort] = useState<'date' | 'priority'>('date')
  const [openId, setOpenId] = useState('')
  // Tasks being closed by the server; the ref stops a second tick before the screen redraws.
  const inFlight = useRef(new Set<string>())
  const [closing, setClosing] = useState<string[]>([])
  const [closeError, setCloseError] = useState<{ id: string; text: string } | null>(null)
  const approvals = useApprovals(email, role.id)
  const waiting = new Set(approvals.rows.filter(row => String(row.type) === 'task-close' && row.status === 'pending').map(row => row.subjectId))
  // closePending is the server's mark for people who cannot read the approval itself.
  const isWaiting = (row: Row) => row.status !== 'Done' && (row.closePending === 1 || waiting.has(String(row.id)))
  const [recurring, setRecurring] = useState(false)
  const [tab, setTab] = useState<'tasks' | 'pending' | 'report' | 'workflows'>('tasks')
  // The tasks behind a figure on the Pending tab; the list shows exactly those.
  const [drill, setDrill] = useState<PendingFigure | null>(null)
  // The server checks this again, including a team-only manager's scope.
  const manages = role.id === 'admin' || taskSettings.manageRoles.includes(role.id)
  const search = q.trim().toLowerCase()
  const ownIds = new Set(tasks.map(task => String(task.id)))
  const shared = teamTasks.filter(task => !ownIds.has(String(task.id)))
  const allTasks = [...tasks, ...shared]
  const sharedOnly = new Set(seesAllRecords(role, 'tasks') ? [] : shared.map(task => String(task.id)))
  const source = filter === 'Archived' ? archivedTasks.map(fromTask) : [...allTasks.map(fromTask), ...visits.map(fromVisit)]
  const matches = (item: Item) =>
    (!drill || (item.source === 'task' && drill.ids.includes(item.id))) &&
    (filter === 'All' || filter === 'Archived' || item.state === filter || (item.source === 'task' && item.row.status === filter)) &&
    (!picked.kind || item.kind === picked.kind) && (!picked.priority || item.row.priority === picked.priority) && (!picked.person || item.exec === picked.person) &&
    (!picked.department || item.row.departmentId === picked.department) && (!picked.project || (item.source === 'task' ? item.row.projectId : item.row.project) === picked.project)
  // The admin's list order is the rank: the last priority comes first, no priority last.
  const rank = (item: Item) => lists.taskPriorities.findIndex(entry => entry.id === item.row.priority)
  const list = source
    .filter(item => matches(item) && (!search || (item.title + item.lead + item.exec + item.notes).toLowerCase().includes(search)))
    .sort(sort === 'priority' ? (a, b) => Number(a.state !== 'Open') - Number(b.state !== 'Open') || rank(b) - rank(a) || byDate(a, b) : byDate)
  const paged = useVisibleRows(loading ? [] : list)
  // Leaving the daily report with unsaved text asks first.
  const reportUnsaved = useRef(false)
  const [leaveTo, setLeaveTo] = useState<typeof tab | null>(null)
  const goTab = (next: typeof tab) => { reportUnsaved.current = false; setLeaveTo(null); setTab(next); setDrill(null) }
  const personName = (who: string) => staff.find(person => person.email === who)?.name ?? who
  // By place in the list, so priorities the admin adds are toned too: the last is the most urgent.
  const priorityTone = (id: string) => {
    const fromTop = lists.taskPriorities.length - 1 - lists.taskPriorities.findIndex(item => item.id === id)
    return fromTop === 0 ? 'bad' : fromTop === 1 ? 'warn' : undefined
  }
  const openFigure = (figure: PendingFigure) => { setDrill(figure); setFilter('All'); setPicked({ kind: '', priority: '', person: '', department: '', project: '' }); setQ(''); setTab('tasks') }
  const calendarDown = role.id === 'admin' && [...tasks, ...visits].some(row => row.calSync === 'error')
  // Mirrors the rules: a team-only role changes only the tasks its team covers, not ones it is merely a member of.
  const teamOnly = role.id !== 'admin' && security.teamOnlyRoles.includes(role.id) && seesAllRecords(role, 'tasks')
  const outsideTeam = (item: Item) => teamOnly && item.source === 'task' && Boolean(item.row.visibleTo) && !item.row.visibleTo.includes(email.toLowerCase())
  const mayWrite = (item: Item) => canCreate(role, item.source === 'task' ? 'tasks' : 'visits') && !sharedOnly.has(item.id) && !outsideTeam(item)
  const editable = (item: Item) => item.state !== 'Cancelled' && item.row.archived !== 1 && mayWrite(item)
  const close = (row: Row) => {
    const id = String(row.id)
    if (inFlight.current.has(id)) return
    inFlight.current.add(id)
    setClosing([...inFlight.current])
    setCloseError(null)
    void closeTask(id).catch((error: Error) => setCloseError({ id, text: error.message })).finally(() => { inFlight.current.delete(id); setClosing([...inFlight.current]) })
  }
  const openTask = (id: string) => { setCloseError(current => (current?.id === id ? current : null)); setOpenId(id) }
  // Every status change of a task goes through here, so a guarded task is never marked Done from the browser.
  const changeTask = (row: Row, changes: Row): void | Promise<void> => {
    const { status, ...rest } = changes
    const viaServer = status === 'Done' && row.status !== 'Done' && needsServer(row)
    const patch = viaServer ? rest : changes
    const saving = Object.keys(patch).length ? actions.patchTask(String(row.id), patch) : undefined
    if (viaServer) close(row)
    else return saving
  }
  const opened = [...allTasks, ...archivedTasks].find(task => String(task.id) === openId)
  // A required list field with no active options is not asked for, so a visit never gets stuck.
  const askable = (key: string) => { const known = REQUIRED_LEAD_LISTS[key as keyof typeof REQUIRED_LEAD_LISTS]; return !known || lists[known.list].some(option => option.active) }
  const missingFor = (item: Item) => (actions.patchLead && item.leadId ? missingVisitFields(forms.visitDoneRequires, leads.find(lead => lead.id === item.leadId)).filter(askable) : [])
  const toggle = (item: Item) => {
    const done = item.state === 'Done'
    if (item.source === 'task') changeTask(item.row, { status: done ? 'Open' : 'Done' })
    else if (done) actions.patchVisit(item.id, { status: 'Scheduled' })
    else if (feedbackDefs(fields, role.id).length || missingFor(item).length) { setEntered({}); setLeadEntered({}); setFeedbackErrors({}); setFeedback(item) }
    else actions.patchVisit(item.id, { status: 'Completed' })
  }
  const complete = async () => {
    if (!feedback) return
    const existing = customValuesOf(feedback.row)
    const checked = feedbackCheck(fields, role.id, lists, existing, entered)
    const missing = missingFor(feedback).filter(key => !String(leadEntered[key] ?? '').trim())
    setFeedbackErrors({ ...checked.errors, ...Object.fromEntries(missing.map(key => [key, 'Required before the visit is done'])) })
    if (!checked.ok || missing.length) return
    const leadChanges = Object.fromEntries(missingFor(feedback).map(key => [key, String(leadEntered[key]).trim()]))
    if (Object.keys(leadChanges).length) {
      try { await actions.patchLead!(feedback.leadId, leadChanges) } catch (error) { setFeedbackErrors({ save: error instanceof Error ? error.message : 'Could not save the lead details' }); return }
    }
    actions.patchVisit(feedback.id, { status: 'Completed', custom: { ...existing, ...checked.values } as unknown as string })
    setFeedback(null)
  }
  const checkIn = (item: Item) => {
    if (!actions.checkIn) return
    void checkInSave.submit(async () => { await actions.checkIn!(item.id, await currentPlace()) })
  }
  const today = new Date()
  return (<>
    <TopBar title="Tasks" icon={<CheckSquare size={16} />}>
      {tab === 'tasks' && <>
      <div className="search"><Search size={14} /><input placeholder="Search…" value={q} onChange={event => setQ(event.target.value)} /></div>
      <label className="sel"><Filter size={14} /><select aria-label="Show" value={filter} onChange={event => setFilter(event.target.value)}><option>Open</option><option>Done</option><option>All</option>{lists.taskStatuses.filter(item => item.id !== 'Open' && item.id !== 'Done').map(item => <option key={item.id} value={item.id}>{item.label}</option>)}<option>Archived</option></select></label>
      {manages && <button type="button" className="btn tsk-recurring" onClick={() => setRecurring(true)}><Repeat size={14} />Recurring</button>}
      {actions.onNew && canCreate(role, 'tasks') && <button className="btn pri" onClick={actions.onNew}><Plus size={14} />New</button>}
      </>}
    </TopBar>
    <div className="pad tasks-page">
      <Tabs label="Task views" active={tab} onChange={next => { if (tab === 'report' && next !== 'report' && reportUnsaved.current) setLeaveTo(next); else goTab(next) }} tabs={[{ id: 'tasks', label: 'Tasks' }, { id: 'pending', label: 'Open work' }, { id: 'report', label: 'Daily report' }, { id: 'workflows', label: 'Workflows' }]} />
      {tab === 'pending' && (loading ? <SkeletonRows /> : <PendingWork tasks={allTasks} staff={staff} onOpen={openFigure} />)}
      {tab === 'report' && <WorkReport email={email} staff={staff} onUnsaved={value => { reportUnsaved.current = value }} />}
      {leaveTo && <ConfirmDialog title="Discard unsaved report?" body="What you typed in the daily report is not saved." confirmLabel="Discard" cancelLabel="Keep editing" destructive onConfirm={() => goTab(leaveTo)} onCancel={() => setLeaveTo(null)} />}
      {tab === 'workflows' && <Workflows email={email} isAdmin={role.id === 'admin'} roleId={role.id} roles={roles} staff={staff} />}
      {tab === 'tasks' && <>
      {drill && <Banner tone="info" action={{ label: 'Show all tasks', onClick: () => { setDrill(null); setFilter('Open') } }}>Showing {drill.label}</Banner>}
      <FilterBar label="Task filters">
        {([
          ['kind', 'Type', [...activeItems(lists.taskKinds).map(item => item.id), 'site_visit'].map(id => ({ id, label: taskKindLabel(id, scheduling, lists.taskKinds) }))],
          ['priority', 'Priority', activeItems(lists.taskPriorities).map(item => ({ id: item.id, label: shownLabel(lists.taskPriorities, item.id) }))],
          ['person', 'Person', [...new Set([...staffNames, ...source.map(item => item.exec)])].filter(Boolean).map(id => ({ id, label: personName(id) }))],
          ['department', 'Department', activeItems(lists.departments)],
          ['project', 'Project', activeItems(lists.projects)],
        ] as const).map(([key, label, items]) => <label className="sel" key={key}><select aria-label={label} value={picked[key]} onChange={event => setPicked(current => ({ ...current, [key]: event.target.value }))}><option value="">{label}: all</option>{items.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>)}
        <label className="sel"><select aria-label="Sort" value={sort} onChange={event => setSort(event.target.value as 'date' | 'priority')}><option value="date">Sort: date</option><option value="priority">Sort: priority</option></select></label>
      </FilterBar>
      {!openId && closeError && <Banner tone="bad">{name(String(allTasks.find(task => String(task.id) === closeError.id)?.title ?? 'Task'))}: {closeError.text}</Banner>}
      {calendarDown && <div className="note">Google Calendar isn't connected, so tasks aren't added to calendars.</div>}
      <div className="panel tasks">
      {loading && <SkeletonRows />}
      {paged.visible.map(stored => {
        // The row shows a masked copy; edits start from item.row and item.id, which are untouched.
        const item = { ...stored, title: name(stored.title), lead: name(stored.lead), notes: name(stored.notes) }
        return (
        <div key={item.source + item.id} className={'task' + (item.state === 'Done' ? ' done' : '') + (item.source === 'task' ? ' openable' : '')} onClick={event => { if (item.source === 'task' && !(event.target as HTMLElement).closest('a,button,input')) openTask(item.id) }}>
          <input type="checkbox" aria-label={`Mark ${item.title} done`} checked={item.state === 'Done'} disabled={!editable(item) || (item.source === 'task' && isWaiting(item.row)) || closing.includes(item.id)} onChange={() => toggle(item)} />
          <span className="tt">{item.leadId ? <a href={'#/leads/' + encodeURIComponent(item.leadId)}>{item.title}</a> : item.title}{item.notes && <small className="tnote muted" title={item.notes}>{item.notes.length > 120 ? item.notes.slice(0, 120) + '…' : item.notes}</small>}</span>
          <Chip v={taskKindLabel(item.kind, scheduling, lists.taskKinds)} />
          {item.row.priority && <Badge tone={priorityTone(item.row.priority)} color="gray">{shownLabel(lists.taskPriorities, item.row.priority)}</Badge>}
          {item.source === 'task' && !['Open', 'Done'].includes(item.row.status) && <Chip v={labelOf(lists.taskStatuses, item.row.status)} />}
          {item.source === 'task' && item.state === 'Open' && isWaiting(item.row) && <Chip v="Waiting for approval" color="orange" />}
          <span className="muted">{personName(item.row.execEmail ?? item.exec)}</span>
          <span className="muted">{item.start ? fmtDT(item.start) : 'No date'}</span>
          <SyncBadge item={item} />
          {item.source === 'task' && editable(item) && seesAllRecords(role, 'tasks') && <button type="button" className="btn" aria-label={`Reassign ${item.title}`} onClick={() => openTask(item.id)}>Reassign</button>}
          {item.source === 'task' && <button type="button" className="btn" aria-label={`Comments and files for ${item.title}`} onClick={() => openTask(item.id)}>Details</button>}
          {item.source === 'task' && editable(item) && <button type="button" className="btn" aria-label={`Edit ${item.title}`} onClick={() => setEditing(item)}>Edit</button>}
          {item.source === 'visit' && item.row.checkedInAt && <span className="muted" title={item.row.checkInLat ? 'Location recorded' : undefined}><MapPin size={12} /> Checked in {fmtDT(String(item.row.checkedInAt))}</span>}
          {item.source === 'visit' && actions.checkIn && editable(item) && canCheckIn({ when: item.start, status: String(item.row.status), checkedInAt: item.row.checkedInAt ? String(item.row.checkedInAt) : undefined }, today) && <button type="button" className="btn" disabled={checkInSave.busy} onClick={event => { event.preventDefault(); checkIn(item) }}>Check in</button>}
        </div>
      )})}
      <LoadMore {...paged} />
      {checkInSave.error && <div className="note">{checkInSave.error}</div>}
      {!list.length && !loading && <EmptyState message="Nothing here." />}
    </div>
      </>}
    </div>
    {feedback && <Dialog title={`Visit feedback: ${feedback.lead}`} onClose={() => setFeedback(null)} dirty={Object.keys(entered).length > 0 || Object.keys(leadEntered).length > 0}
      footer={requestClose => <><Button onClick={requestClose}>Cancel</Button><Button variant="primary" onClick={complete}>Complete visit</Button></>}>
      {feedbackErrors.save && <Banner tone="bad">{feedbackErrors.save}</Banner>}
      {missingFor(feedback).map(key => {
        const known = REQUIRED_LEAD_LISTS[key as keyof typeof REQUIRED_LEAD_LISTS]
        const items = known ? lists[known.list].filter(item => item.active) : []
        return <label key={key} className="fld">{known?.label ?? key} (lead)
          {known ? <select aria-label={known.label} value={String(leadEntered[key] ?? '')} onChange={event => setLeadEntered(current => ({ ...current, [key]: event.target.value }))}><option value="">Select…</option>{items.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
            : <input aria-label={key} value={String(leadEntered[key] ?? '')} onChange={event => setLeadEntered(current => ({ ...current, [key]: event.target.value }))} />}
          {feedbackErrors[key] && <small className="ds-error" role="alert">{feedbackErrors[key]}</small>}</label>
      })}
      <CustomFieldInputs entity="visits" recordId={feedback.id} values={{ ...customValuesOf(feedback.row), ...entered }} errors={feedbackErrors} only={isFeedback} onChange={(id, value) => setEntered(current => ({ ...current, [id]: value }))} />
    </Dialog>}
    {editing && <ScheduleModal task={editing.row} statusLocked={isWaiting(allTasks.find(task => String(task.id) === editing.id) ?? editing.row)} staffNames={staffNames} onClose={() => setEditing(null)} onSave={(input, initial) => {
      const result = editedChanges(input, initial, scheduling)
      if ('error' in result) throw new Error(result.error)
      // The task as it is now, not as it was when the form opened: it may have gained approval or dependencies.
      changeTask(allTasks.find(task => String(task.id) === editing.id) ?? editing.row, result.changes)
      setEditing(null)
    }} />}
    {recurring && <RecurringTasks staff={staff} leads={leads} onClose={() => setRecurring(false)} />}
    {opened && !editing && <TaskDialog key={openId} task={opened} staff={staff} email={email} canEdit={mayWrite(fromTask(opened))} canReassign={seesAllRecords(role, 'tasks')} waiting={isWaiting(opened)} canGuard={manages} others={allTasks}
      canCompleteStep={role.id === 'admin' || [opened.execEmail, ...(opened.teamEmails ?? [])].includes(email.toLowerCase())} closeError={closeError?.id === openId ? closeError.text : ''}
      onPatch={changes => actions.patchTask(openId, changes)} onStatus={status => changeTask(opened, { status })} onEdit={() => setEditing(fromTask(opened))} onClose={() => { setOpenId(''); setCloseError(null) }} />}
  </>)
}
