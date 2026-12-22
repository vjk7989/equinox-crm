import { useMaskName } from '../crm/mask'
import { useState } from 'react'
import { CheckSquare, Filter, MapPin, Plus, Search } from 'lucide-react'
import { canCreate, type Role } from '../auth/roles'
import { EmptyState } from '../ui/EmptyState'
import { fmtDT } from '../data/util'
import { useCrmSettings } from '../crm/crmSettings'
import { missingVisitFields } from '../crm/formSettings'
import { kindLabel, taskChanges, type ScheduleKind } from '../crm/schedule'
import { ScheduleModal } from '../crm/ScheduleModal'
import { Chip, SkeletonRows, TopBar } from '../ui'
import { Dialog } from '../ui/Dialog'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { CustomFieldInputs, customValuesOf, type CustomValues } from '../crm/customFieldInputs'
import { canCheckIn, currentPlace, feedbackCheck, feedbackDefs, isFeedback } from '../crm/visitFeedback'
import { useSubmit } from '../crm/useSubmit'
import { LoadMore, useVisibleRows } from '../ui/useVisibleRows'

type Row = Record<string, any>
type Filter = 'Open' | 'Done' | 'All'
type Item = { id: string; leadId: string; source: 'task' | 'visit'; title: string; kind: ScheduleKind; lead: string; exec: string; start: string; state: 'Open' | 'Done' | 'Cancelled'; calSync: string; notes: string; row: Row }
// leads and patchLead let the feedback dialog ask for the lead fields the admin requires before a visit is done; without them there is no extra step.
type TasksProps = { loading?: boolean; tasks: Row[]; visits: Row[]; leads?: Row[]; staffNames?: string[]; role: Role; actions: { patchLead?: (id: string, changes: Row) => void | Promise<void>; patchTask: (id: string, changes: Row) => void; patchVisit: (id: string, changes: Row) => void; checkIn?: (id: string, place: { lat: number; lng: number } | null) => Promise<void>; onNew?: () => void } }

const VISIT_STATE: Record<string, Item['state']> = { Scheduled: 'Open', Rescheduled: 'Open', Completed: 'Done', 'No-show': 'Cancelled', Cancelled: 'Cancelled' }

const fromTask = (task: Row): Item => ({ id: task.id, leadId: task.leadId ?? '', source: 'task', title: task.title, kind: task.kind, lead: task.lead ?? '', exec: task.exec, start: task.start, state: task.status, calSync: task.calSync ?? '', notes: String(task.notes ?? ''), row: task })
const fromVisit = (visit: Row): Item => ({ id: visit.id, leadId: visit.leadId ?? '', source: 'visit', title: `Site visit: ${visit.lead}`, kind: 'site_visit', lead: visit.lead, exec: visit.exec, start: visit.when, state: VISIT_STATE[visit.status] ?? 'Open', calSync: visit.calSync ?? '', notes: '', row: visit })

// Open items come first, soonest on top; finished ones follow, newest first.
const byPriority = (a: Item, b: Item) => (a.state === 'Open' ? 0 : 1) - (b.state === 'Open' ? 0 : 1) || (a.state === 'Open' ? a.start.localeCompare(b.start) : b.start.localeCompare(a.start))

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

export function Tasks({ tasks, visits, leads = [], staffNames = [], role, actions, loading = false }: TasksProps) {
  const { scheduling, fields, lists, forms } = useCrmSettings()
  const [feedback, setFeedback] = useState<Item | null>(null)
  const [entered, setEntered] = useState<CustomValues>({})
  const [leadEntered, setLeadEntered] = useState<Row>({})
  const [feedbackErrors, setFeedbackErrors] = useState<Record<string, string>>({})
  // Titles can quote a phone number ("Call back: +91..."); shown masked, stored as they are.
  const name = useMaskName()
  const checkInSave = useSubmit()
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState<Item | null>(null)
  const [filter, setFilter] = useState<Filter>('Open')
  const search = q.trim().toLowerCase()
  const list = [...tasks.map(fromTask), ...visits.map(fromVisit)]
    .filter(item => (filter === 'All' || item.state === filter) && (!search || (item.title + item.lead + item.exec + item.notes).toLowerCase().includes(search)))
    .sort(byPriority)
  const paged = useVisibleRows(loading ? [] : list)
  const calendarDown = role.id === 'admin' && [...tasks, ...visits].some(row => row.calSync === 'error')
  const editable = (item: Item) => item.state !== 'Cancelled' && canCreate(role, item.source === 'task' ? 'tasks' : 'visits')
  // A required list field with no active options is not asked for, so a visit never gets stuck.
  const askable = (key: string) => { const known = REQUIRED_LEAD_LISTS[key as keyof typeof REQUIRED_LEAD_LISTS]; return !known || lists[known.list].some(option => option.active) }
  const missingFor = (item: Item) => (actions.patchLead && item.leadId ? missingVisitFields(forms.visitDoneRequires, leads.find(lead => lead.id === item.leadId)).filter(askable) : [])
  const toggle = (item: Item) => {
    const done = item.state === 'Done'
    if (item.source === 'task') actions.patchTask(item.id, { status: done ? 'Open' : 'Done' })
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
      <div className="search"><Search size={14} /><input placeholder="Search…" value={q} onChange={event => setQ(event.target.value)} /></div>
      <label className="sel"><Filter size={14} /><select aria-label="Show" value={filter} onChange={event => setFilter(event.target.value as Filter)}><option>Open</option><option>Done</option><option>All</option></select></label>
      {actions.onNew && canCreate(role, 'tasks') && <button className="btn pri" onClick={actions.onNew}><Plus size={14} />New</button>}
    </TopBar>
    <div className="pad">
      {calendarDown && <div className="note">Google Calendar isn't connected, so tasks aren't added to calendars.</div>}
      <div className="panel tasks">
      {loading && <SkeletonRows />}
      {paged.visible.map(stored => {
        // The row shows a masked copy; edits start from item.row and item.id, which are untouched.
        const item = { ...stored, title: name(stored.title), lead: name(stored.lead), notes: name(stored.notes) }
        return (
        <div key={item.source + item.id} className={'task' + (item.state === 'Done' ? ' done' : '') + (item.source === 'task' && editable(item) ? ' openable' : '')} onClick={event => { if (item.source === 'task' && editable(item) && !(event.target as HTMLElement).closest('a,button,input')) setEditing(item) }}>
          <input type="checkbox" aria-label={`Mark ${item.title} done`} checked={item.state === 'Done'} disabled={!editable(item)} onChange={() => toggle(item)} />
          <span className="tt">{item.leadId ? <a href={'#/leads/' + encodeURIComponent(item.leadId)}>{item.title}</a> : item.title}{item.notes && <small className="tnote muted" title={item.notes}>{item.notes}</small>}</span>
          <Chip v={kindLabel(item.kind, scheduling)} />
          <span className="muted">{item.exec}</span>
          <span className="muted">{item.start ? fmtDT(item.start) : '—'}</span>
          <SyncBadge item={item} />
          {item.source === 'task' && editable(item) && <button type="button" className="btn" aria-label={`Edit ${item.title}`} onClick={() => setEditing(item)}>Edit</button>}
          {item.source === 'visit' && item.row.checkedInAt && <span className="muted" title={item.row.checkInLat ? 'Location recorded' : undefined}><MapPin size={12} /> Checked in {fmtDT(String(item.row.checkedInAt))}</span>}
          {item.source === 'visit' && actions.checkIn && editable(item) && canCheckIn({ when: item.start, status: String(item.row.status), checkedInAt: item.row.checkedInAt ? String(item.row.checkedInAt) : undefined }, today) && <button type="button" className="btn" disabled={checkInSave.busy} onClick={event => { event.preventDefault(); checkIn(item) }}>Check in</button>}
        </div>
      )})}
      <LoadMore {...paged} />
      {checkInSave.error && <div className="note">{checkInSave.error}</div>}
      {!list.length && !loading && <EmptyState message="Nothing here." />}
    </div></div>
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
    {editing && <ScheduleModal task={editing.row} staffNames={staffNames} onClose={() => setEditing(null)} onSave={input => {
      const result = taskChanges(input, scheduling)
      if ('error' in result) throw new Error(result.error)
      actions.patchTask(editing.id, result.changes)
      setEditing(null)
    }} />}
  </>)
}
