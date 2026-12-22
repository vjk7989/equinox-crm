import { logReveal, maskName, ownNumbers, usePhoneMasked } from './mask'
import { useState } from 'react'
import { Dialog } from '../ui/Dialog'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Segmented } from '../ui/Segmented'
import { SCHEDULE_KINDS } from '../../functions/src/crm/schedulingLib'
import { activeItems } from '../../functions/src/crm/listsLib'
import { useCrmSettings } from './crmSettings'
import { fromInput, toInputDateTime } from '../data/util'
import { useSubmit } from './useSubmit'
import { scheduleErrorField } from './scheduleFields'
import { followUpDay } from './followUp'
import { buildScheduledRow, kindLabel, titleMissing, kindMinutes, type ScheduleInput, type ScheduleKind } from './schedule'

type ScheduleLead = { id: string; name: string; project?: string; exec?: string }
type ScheduleModalProps = { lead?: ScheduleLead; initialKind?: ScheduleKind; staffNames: string[]; lockExec?: string; task?: Record<string, any>; onClose: () => void; onSave: (input: ScheduleInput) => void | Promise<void> }

const KINDS: readonly ScheduleKind[] = SCHEDULE_KINDS
const MAX_NOTES = 120
const MAX_TITLE = 120

// Next full hour, so the default is never in the past.
const nextHour = () => {
  const d = new Date()
  d.setHours(d.getHours() + 1, 0, 0, 0)
  return toInputDateTime(d.toISOString())
}

// Minutes between a task's start and end, so an edit keeps the duration it was saved with.
const taskMinutes = (task: Record<string, any>) => Math.round((Date.parse(task.end) - Date.parse(task.start)) / 60000)

export function ScheduleModal({ lead, initialKind = 'call', staffNames, lockExec, task, onClose, onSave }: ScheduleModalProps) {
  const { scheduling, lists } = useCrmSettings()
  const projects = activeItems(lists.projects)
  const editing = Boolean(task)
  const [kind, setKind] = useState<ScheduleKind>(task?.kind ?? initialKind)
  const [start, setStart] = useState(() => (task?.start ? toInputDateTime(String(task.start)) : nextHour()))
  const [minutes, setMinutes] = useState(() => (task && taskMinutes(task) > 0 ? taskMinutes(task) : kindMinutes(task?.kind ?? initialKind, scheduling)))
  const [exec, setExec] = useState(task?.exec ?? lockExec ?? lead?.exec ?? staffNames[0] ?? '')
  const [title, setTitle] = useState(String(task?.title ?? ''))
  const [titleTouched, setTitleTouched] = useState(false)
  const [status, setStatus] = useState<'Open' | 'Done'>(task?.status === 'Done' ? 'Done' : 'Open')
  const leadName = task ? String(task.lead ?? '') : lead?.name ?? ''
  const masked = usePhoneMasked()
  const missingTitle = titleMissing({ kind, title, leadName })
  const [project, setProject] = useState(lead?.project && projects.some(item => item.id === lead.project) ? lead.project : projects[0]?.id ?? '')
  const [notes, setNotes] = useState(String(task?.notes ?? ''))
  const [problem, setError] = useState('')
  const field = scheduleErrorField(problem)
  const error = field ? '' : problem
  const fieldError = (name: string) => field === name && <small className="ds-error" role="alert" id={`sch-err-${name}`}>{problem}</small>
  const describe = (name: string) => field === name ? { 'aria-invalid': true, 'aria-describedby': `sch-err-${name}` } : {}
  const setDay = (day: string) => { setStart(`${day}T${start.slice(11, 16) || '10:00'}`); setError('') }
  const { busy, error: saveError, submit } = useSubmit()
  const [unhidden, setUnhidden] = useState(false)
  // A saved title can quote the number ("Call back: +91...").
  const own = ownNumbers(masked && !unhidden, ...(String(task?.title ?? '').match(/\+?\d[\d\s().-]{8,}\d/g) ?? []))
  const titleLocked = own.locked(title)
  const execOptions = staffNames.includes(exec) || !exec ? staffNames : [exec, ...staffNames]
  const pickKind = (next: ScheduleKind) => { setKind(next); setMinutes(kindMinutes(next, scheduling)) }
  const save = () => {
    const input: ScheduleInput = { kind, leadId: task ? String(task.leadId ?? '') : lead?.id ?? '', leadName, project: kind === 'site_visit' ? project : '', start: fromInput(start), minutes, exec, notes, title, status }
    if (missingTitle) return setTitleTouched(true)
    const built = buildScheduledRow(input, Date.now(), scheduling)
    if ('error' in built) return setError(built.error)
    void submit(() => onSave(input))
  }
  return (
    <Dialog title={editing ? 'Edit task' : `Schedule${lead ? ` for ${maskName(masked, lead.name)}` : ''}`} onClose={onClose} busy={busy}
      footer={requestClose => <><Button disabled={busy} onClick={requestClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={missingTitle} onClick={save}>{saveError ? 'Retry' : editing ? 'Save changes' : kind === 'site_visit' ? 'Schedule visit' : `Add ${kindLabel(kind, scheduling).toLowerCase()}`}</Button></>}>
          <label className="in"><span>Type</span><select value={kind} onChange={event => pickKind(event.target.value as ScheduleKind)}>{KINDS.filter(item => !editing || item !== 'site_visit').map(item => <option key={item} value={item}>{kindLabel(item, scheduling)}</option>)}</select></label>
          {kind !== 'site_visit' && <label className="in"><span>Title{!leadName && <> <i className="req">required</i></>}</span>
            <input value={own.hide(title)} readOnly={titleLocked} maxLength={MAX_TITLE} placeholder={leadName ? `${kindLabel(kind, scheduling)}: ${maskName(masked, leadName)}` : 'What needs doing?'} aria-required={!leadName || undefined} aria-invalid={missingTitle && titleTouched ? true : undefined} aria-describedby={missingTitle && titleTouched ? 'sch-err-title' : undefined}
              onChange={event => { setTitle(own.restore(event.target.value, title)); setTitleTouched(true); setError('') }} onBlur={() => setTitleTouched(true)} />
            {missingTitle && titleTouched && <small className="ds-error" role="alert" id="sch-err-title">Enter a title</small>}</label>}
          {kind !== 'site_visit' && titleLocked && <Button size="sm" onClick={() => { setUnhidden(true); logReveal(`task ${String(task?.id ?? '')} title`) }}>Reveal</Button>}
          {leadName && <div className="in"><span>Lead</span><span>{maskName(masked, leadName)}</span></div>}
          <div className="in"><span>Date</span>
            <Segmented label="Day" options={[{ id: 'today', label: 'Today' }, { id: 'tomorrow', label: 'Tomorrow' }]} value={(start.slice(0, 10) === followUpDay(0) ? 'today' : start.slice(0, 10) === followUpDay(1) ? 'tomorrow' : '') as 'today'} onChange={id => setDay(followUpDay(id === 'today' ? 0 : 1))} />
            <input type="date" aria-label="Date" {...describe('start')} value={start.slice(0, 10)} onChange={event => setDay(event.target.value)} />{fieldError('start')}</div>
          <label className="in"><span>Time</span><input type="time" {...describe('start')} value={start.slice(11, 16)} onChange={event => { setStart(`${start.slice(0, 10)}T${event.target.value}`); setError('') }} /></label>
          <label className="in"><span>For</span><select {...describe('exec')} value={exec} disabled={Boolean(lockExec) || editing} onChange={event => setExec(event.target.value)}>{execOptions.map(name => <option key={name}>{name}</option>)}</select>{fieldError('exec')}</label>
          {kind === 'site_visit' && <label className="in"><span>Project</span><select {...describe('project')} value={project} onChange={event => setProject(event.target.value)}>{projects.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>{fieldError('project')}</label>}
          <label className="in"><span>Notes (optional)</span><textarea rows={3} maxLength={MAX_NOTES} value={notes} onChange={event => setNotes(event.target.value)} /></label>
          {editing && <label className="in"><span>Status</span><select value={status} onChange={event => setStatus(event.target.value as 'Open' | 'Done')}><option>Open</option><option>Done</option></select></label>}
          <details key={field === 'minutes' ? 'open' : 'closed'} open={field === 'minutes'}><summary>More options</summary>
            <label className="in"><span>Duration (minutes)</span><input type="number" {...describe('minutes')} inputMode="numeric" min={scheduling.minMinutes} max={scheduling.maxMinutes} value={minutes} onChange={event => setMinutes(Number(event.target.value))} />{fieldError('minutes')}</label>
          </details>
          {(error || saveError) && <Banner tone="bad">{error || saveError}</Banner>}
    </Dialog>
  )
}
