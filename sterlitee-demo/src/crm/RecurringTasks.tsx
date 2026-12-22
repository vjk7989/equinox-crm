import { useEffect, useState } from 'react'
import { activeItems, labelOf, type ConfigItem } from '../../functions/src/crm/listsLib'
import { FREQUENCIES } from '../../functions/src/tasks/recurrenceLib'
import { useCrmSettings } from './crmSettings'
import type { Staff } from './staff'
import { listRecurring, saveRecurring, type RecurringTask } from './taskClient'
import { taskKindLabel } from './schedule'
import { followUpDay } from './followUp'
import { logReveal, ownNumbers, useMaskName, usePhoneMasked } from './mask'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { Panel } from '../ui/Panel'
import { shownLabel } from './TaskDialog'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import '../styles/hr.css'
import '../styles/crm-settings.css'
import '../styles/tasks.css'

type RecurringTasksProps = { staff: Staff[]; leads: Record<string, any>[]; onClose: () => void }

const EVERY: Record<RecurringTask['frequency'], string> = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }
export const repeatText = ({ frequency, interval }: Pick<RecurringTask, 'frequency' | 'interval'>) => (interval === 1 ? `Every ${EVERY[frequency]}` : `Every ${interval} ${EVERY[frequency]}s`)

const blank = (): RecurringTask => ({ title: '', frequency: 'weekly', interval: 1, startDate: followUpDay(0), endDate: '', time: '10:00', people: [], kind: 'task', priority: 'normal', departmentId: '', projectId: '', leadId: '', notes: '', approvalRequired: false, paused: false })

export function RecurringTasks({ staff, leads, onClose }: RecurringTasksProps) {
  const { lists, scheduling } = useCrmSettings()
  // Titles and lead names can quote phone numbers.
  const name = useMaskName()
  const masked = usePhoneMasked()
  // The title as opened, while it stays hidden.
  const [hidden, setHidden] = useState('')
  const [rows, setRows] = useState<RecurringTask[] | null>(null)
  const [draft, setDraft] = useState<RecurringTask | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = () => listRecurring().then(setRows, (failure: Error) => setError(failure.message))
  useEffect(() => { void load() }, [])
  const save = async (definition: RecurringTask) => {
    setError('')
    setBusy(true)
    try {
      await saveRecurring(definition)
      setDraft(null)
      await load()
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const own = ownNumbers(masked, ...(hidden.match(/\+?\d[\d\s().-]{8,}\d/g) ?? []))
  const edit = (row: RecurringTask) => { setError(''); setHidden(row.title); setDraft(row) }
  const set = (patch: Partial<RecurringTask>) => setDraft(current => current && { ...current, ...patch })
  const choice = (label: string, value: string, items: ConfigItem[], change: (next: string) => void, none = false, shown = (item: ConfigItem) => item.label) => (
    <label className="in"><span>{label}</span><select value={value} onChange={event => change(event.target.value)}>
      {none && <option value="">–</option>}
      {value && !items.some(item => item.id === value && item.active) && <option value={value}>{shown({ id: value, label: labelOf(items, value), active: false })}</option>}
      {activeItems(items).map(item => <option key={item.id} value={item.id}>{shown(item)}</option>)}
    </select></label>
  )
  return (
    <Dialog title={draft ? (draft.id ? 'Edit recurring task' : 'New recurring task') : 'Recurring tasks'} onClose={draft ? () => { setDraft(null); setError('') } : onClose} busy={busy}
      footer={requestClose => draft
        ? <><Button disabled={busy} onClick={requestClose}>Back</Button><Button variant="primary" busy={busy} disabled={!draft.title.trim() || !draft.people.length} onClick={() => { void save(draft) }}>Save</Button></>
        : <Button variant="primary" onClick={() => edit(blank())}>New recurring task</Button>}>
      <div className="tsk-form">
      {error && <Banner tone="bad">{error}</Banner>}
      {!draft && <>
        {rows === null && !error && <p className="muted">Loading…</p>}
        {rows?.length === 0 && <p className="muted">No recurring tasks yet.</p>}
        {rows?.map(row => <div className="cset-row" key={row.id}>
          <span><b>{name(row.title)}</b><br /><small className="muted">{repeatText(row)} at {row.time}{row.paused ? ' · Paused' : ''}</small></span>
          <Button size="sm" onClick={() => edit(row)}>Edit</Button>
          <Button size="sm" disabled={busy} onClick={() => { void save({ ...row, paused: !row.paused }) }}>{row.paused ? 'Resume' : 'Pause'}</Button>
        </div>)}
      </>}
      {draft && <>
        <label className="in"><span>Title</span><input value={own.hide(draft.title)} readOnly={own.locked(draft.title)} maxLength={200} onChange={event => set({ title: own.restore(event.target.value, draft.title) })} /></label>
        {own.locked(draft.title) && <Button size="sm" onClick={() => { setHidden(''); logReveal(`recurring task ${draft.id} title`) }}>Reveal</Button>}
        <label className="in"><span>Repeats</span><select value={draft.frequency} onChange={event => set({ frequency: event.target.value as RecurringTask['frequency'] })}>{FREQUENCIES.map(item => <option key={item} value={item}>{repeatText({ frequency: item, interval: 1 })}</option>)}</select></label>
        <label className="in"><span>Repeat every (number)</span><input type="number" inputMode="numeric" min={1} max={365} value={draft.interval || ''} onChange={event => set({ interval: Number(event.target.value) })} /></label>
        <label className="in"><span>Starts</span><input type="date" value={draft.startDate} onChange={event => set({ startDate: event.target.value })} /></label>
        <label className="in"><span>Ends (optional)</span><input type="date" value={draft.endDate} onChange={event => set({ endDate: event.target.value })} /></label>
        <label className="in"><span>Time</span><input type="time" value={draft.time} onChange={event => set({ time: event.target.value })} /></label>
        <div className="tsk-gap"><Panel title="People (the first ticked gets the task)">
          {draft.people.filter(email => !staff.some(person => person.email === email)).map(email => <label className="hr-check" key={email}><input type="checkbox" checked onChange={() => set({ people: draft.people.filter(item => item !== email) })} />{email} (left)</label>)}
          {staff.map(person => <label className="hr-check" key={person.email}><input type="checkbox" checked={draft.people.includes(person.email)} onChange={event => set({ people: event.target.checked ? [...draft.people, person.email] : draft.people.filter(email => email !== person.email) })} />{person.name}</label>)}
        </Panel></div>
        {choice('Type', draft.kind, lists.taskKinds, kind => set({ kind }), false, item => taskKindLabel(item.id, scheduling, lists.taskKinds))}
        {choice('Priority', draft.priority, lists.taskPriorities, priority => set({ priority }), false, item => shownLabel(lists.taskPriorities, item.id))}
        {choice('Department', draft.departmentId, lists.departments, departmentId => set({ departmentId }), true)}
        {choice('Project', draft.projectId, lists.projects, projectId => set({ projectId }), true)}
        <label className="in"><span>Lead (optional)</span><select value={draft.leadId} onChange={event => set({ leadId: event.target.value })}>
          <option value="">–</option>
          {draft.leadId && !leads.some(lead => lead.id === draft.leadId) && <option value={draft.leadId}>Current lead</option>}
          {leads.map(lead => <option key={lead.id} value={lead.id}>{name(lead.name)}</option>)}
        </select></label>
        <Field label="Notes"><textarea aria-label="Notes" rows={2} maxLength={2000} value={draft.notes} onChange={event => set({ notes: event.target.value })} /></Field>
        <label className="hr-check"><input type="checkbox" checked={draft.approvalRequired} onChange={event => set({ approvalRequired: event.target.checked })} />Needs approval to close</label>
      </>}
      </div>
    </Dialog>
  )
}
