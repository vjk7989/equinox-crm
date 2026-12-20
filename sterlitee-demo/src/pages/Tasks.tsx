import { useState } from 'react'
import { CheckSquare, Filter, MapPin, Plus, Search, X } from 'lucide-react'
import { canCreate, type Role } from '../auth/roles'
import { fmtDT } from '../data/util'
import { useCrmSettings } from '../crm/crmSettings'
import { missingVisitFields } from '../crm/formSettings'
import { kindLabel, type ScheduleKind } from '../crm/schedule'
import { Chip, SkeletonRows, TopBar } from '../ui'
import { CustomFieldInputs, customValuesOf, type CustomValues } from '../crm/customFieldInputs'
import { canCheckIn, currentPlace, feedbackCheck, feedbackDefs, isFeedback } from '../crm/visitFeedback'
import { useSubmit } from '../crm/useSubmit'

type Row = Record<string, any>
type Filter = 'Open' | 'Done' | 'All'
type Item = { id: string; leadId: string; source: 'task' | 'visit'; title: string; kind: ScheduleKind; lead: string; exec: string; start: string; state: 'Open' | 'Done' | 'Cancelled'; calSync: string; row: Row }
// leads and patchLead let the feedback dialog ask for the lead fields the admin requires before a visit is done; without them there is no extra step.
type TasksProps = { loading?: boolean; tasks: Row[]; visits: Row[]; leads?: Row[]; role: Role; actions: { patchLead?: (id: string, changes: Row) => void | Promise<void>; patchTask: (id: string, changes: Row) => void; patchVisit: (id: string, changes: Row) => void; checkIn?: (id: string, place: { lat: number; lng: number } | null) => Promise<void>; onNew?: () => void } }

const VISIT_STATE: Record<string, Item['state']> = { Scheduled: 'Open', Rescheduled: 'Open', Completed: 'Done', 'No-show': 'Cancelled', Cancelled: 'Cancelled' }

const fromTask = (task: Row): Item => ({ id: task.id, leadId: task.leadId ?? '', source: 'task', title: task.title, kind: task.kind, lead: task.lead ?? '', exec: task.exec, start: task.start, state: task.status, calSync: task.calSync ?? '', row: task })
const fromVisit = (visit: Row): Item => ({ id: visit.id, leadId: visit.leadId ?? '', source: 'visit', title: `Site visit: ${visit.lead}`, kind: 'site_visit', lead: visit.lead, exec: visit.exec, start: visit.when, state: VISIT_STATE[visit.status] ?? 'Open', calSync: visit.calSync ?? '', row: visit })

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

export function Tasks({ tasks, visits, leads = [], role, actions, loading = false }: TasksProps) {
  const { scheduling, fields, lists, forms } = useCrmSettings()
  const [feedback, setFeedback] = useState<Item | null>(null)
  const [entered, setEntered] = useState<CustomValues>({})
  const [leadEntered, setLeadEntered] = useState<Row>({})
  const [feedbackErrors, setFeedbackErrors] = useState<Record<string, string>>({})
  const checkInSave = useSubmit()
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('Open')
  const search = q.trim().toLowerCase()
  const list = [...tasks.map(fromTask), ...visits.map(fromVisit)]
    .filter(item => (filter === 'All' || item.state === filter) && (!search || (item.title + item.lead + item.exec).toLowerCase().includes(search)))
    .sort(byPriority)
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
      {loading && !tasks.length && !visits.length && <SkeletonRows />}
      {list.map(item => (
        <label key={item.source + item.id} className={'task' + (item.state === 'Done' ? ' done' : '')}>
          <input type="checkbox" checked={item.state === 'Done'} disabled={!editable(item)} onChange={() => toggle(item)} />
          <span className="tt">{item.leadId ? <a href={'#/leads/' + encodeURIComponent(item.leadId)}>{item.title}</a> : item.title}</span>
          <Chip v={kindLabel(item.kind, scheduling)} />
          <span className="muted">{item.exec}</span>
          <span className="muted">{item.start ? fmtDT(item.start) : '—'}</span>
          <SyncBadge item={item} />
          {item.source === 'visit' && item.row.checkedInAt && <span className="muted" title={item.row.checkInLat ? 'Location recorded' : undefined}><MapPin size={12} /> Checked in {fmtDT(String(item.row.checkedInAt))}</span>}
          {item.source === 'visit' && actions.checkIn && editable(item) && canCheckIn({ when: item.start, status: String(item.row.status), checkedInAt: item.row.checkedInAt ? String(item.row.checkedInAt) : undefined }, today) && <button type="button" className="btn" disabled={checkInSave.busy} onClick={event => { event.preventDefault(); checkIn(item) }}>Check in</button>}
        </label>
      ))}
      {checkInSave.error && <div className="note">{checkInSave.error}</div>}
      {!list.length && !(loading && !tasks.length && !visits.length) && <div className="empty">Nothing here.</div>}
    </div></div>
    {feedback && <div className="ov" onMouseDown={() => setFeedback(null)}>
      <div className="modal" role="dialog" aria-label="Visit feedback" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h">Visit feedback: {feedback.lead}<button className="ico" aria-label="Close" onClick={() => setFeedback(null)}><X size={16} /></button></div>
        <div className="mo-b one">
          {feedbackErrors.save && <div className="note" role="alert">{feedbackErrors.save}</div>}
          {missingFor(feedback).map(key => {
            const known = REQUIRED_LEAD_LISTS[key as keyof typeof REQUIRED_LEAD_LISTS]
            const items = known ? lists[known.list].filter(item => item.active) : []
            return <label key={key} className="fld">{known?.label ?? key} (lead)
              {known ? <select aria-label={known.label} value={String(leadEntered[key] ?? '')} onChange={event => setLeadEntered(current => ({ ...current, [key]: event.target.value }))}><option value="">Select…</option>{items.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
                : <input aria-label={key} value={String(leadEntered[key] ?? '')} onChange={event => setLeadEntered(current => ({ ...current, [key]: event.target.value }))} />}
              {feedbackErrors[key] && <span className="err">{feedbackErrors[key]}</span>}</label>
          })}
          <CustomFieldInputs entity="visits" recordId={feedback.id} values={{ ...customValuesOf(feedback.row), ...entered }} errors={feedbackErrors} only={isFeedback} onChange={(id, value) => setEntered(current => ({ ...current, [id]: value }))} />
        </div>
        <div className="mo-f"><button className="btn" onClick={() => setFeedback(null)}>Cancel</button><button className="btn pri" onClick={complete}>Complete visit</button></div>
      </div>
    </div>}
  </>)
}
