import { useState } from 'react'
import { Dialog } from '../ui/Dialog'
import { SCHEDULE_KINDS } from '../../functions/src/crm/schedulingLib'
import { activeItems } from '../../functions/src/crm/listsLib'
import { useCrmSettings } from './crmSettings'
import { fromInput, toInputDateTime } from '../data/util'
import { useSubmit } from './useSubmit'
import { scheduleErrorField } from './scheduleFields'
import { followUpDay } from './followUp'
import { buildScheduledRow, kindLabel, kindMinutes, type ScheduleInput, type ScheduleKind } from './schedule'

type ScheduleLead = { id: string; name: string; project?: string; exec?: string }
type ScheduleModalProps = { lead?: ScheduleLead; initialKind?: ScheduleKind; staffNames: string[]; lockExec?: string; onClose: () => void; onSave: (input: ScheduleInput) => void | Promise<void> }

const KINDS: readonly ScheduleKind[] = SCHEDULE_KINDS
const MAX_NOTES = 120

// Next full hour, so the default is never in the past.
const nextHour = () => {
  const d = new Date()
  d.setHours(d.getHours() + 1, 0, 0, 0)
  return toInputDateTime(d.toISOString())
}

export function ScheduleModal({ lead, initialKind = 'call', staffNames, lockExec, onClose, onSave }: ScheduleModalProps) {
  const { scheduling, lists } = useCrmSettings()
  const projects = activeItems(lists.projects)
  const [kind, setKind] = useState<ScheduleKind>(initialKind)
  const [start, setStart] = useState(nextHour)
  const [minutes, setMinutes] = useState(kindMinutes(initialKind, scheduling))
  const [exec, setExec] = useState(lockExec ?? lead?.exec ?? staffNames[0] ?? '')
  const [project, setProject] = useState(lead?.project && projects.some(item => item.id === lead.project) ? lead.project : projects[0]?.id ?? '')
  const [notes, setNotes] = useState('')
  const [problem, setError] = useState('')
  const field = scheduleErrorField(problem)
  const error = field ? '' : problem
  const fieldError = (name: string) => field === name && <em className="err" id={`sch-err-${name}`}>{problem}</em>
  const describe = (name: string) => field === name ? { 'aria-invalid': true, 'aria-describedby': `sch-err-${name}` } : {}
  const setDay = (day: string) => { setStart(`${day}T${start.slice(11, 16) || '10:00'}`); setError('') }
  const { busy, error: saveError, submit } = useSubmit()
  const execOptions = staffNames.includes(exec) || !exec ? staffNames : [exec, ...staffNames]
  const pickKind = (next: ScheduleKind) => { setKind(next); setMinutes(kindMinutes(next, scheduling)) }
  const save = () => {
    const input: ScheduleInput = { kind, leadId: lead?.id ?? '', leadName: lead?.name ?? '', project: kind === 'site_visit' ? project : '', start: fromInput(start), minutes, exec, notes }
    const built = buildScheduledRow(input, Date.now(), scheduling)
    if ('error' in built) return setError(built.error)
    void submit(() => onSave(input))
  }
  return (
    <Dialog title={`Schedule${lead ? ` for ${lead.name}` : ''}`} onClose={onClose} busy={busy}
      footer={requestClose => <><button className="btn" disabled={busy} onClick={requestClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={save}>{busy ? 'Saving…' : saveError ? 'Retry' : kind === 'site_visit' ? 'Schedule visit' : `Add ${kindLabel(kind, scheduling).toLowerCase()}`}</button></>}>
          <label className="in"><span>Type</span><select value={kind} onChange={event => pickKind(event.target.value as ScheduleKind)}>{KINDS.map(item => <option key={item} value={item}>{kindLabel(item, scheduling)}</option>)}</select></label>
          <div className="in"><span>Date</span>
            <div className="seg out-seg" role="group" aria-label="Day"><button type="button" aria-pressed={start.slice(0, 10) === followUpDay(0)} className={start.slice(0, 10) === followUpDay(0) ? 'on' : ''} onClick={() => setDay(followUpDay(0))}>Today</button><button type="button" aria-pressed={start.slice(0, 10) === followUpDay(1)} className={start.slice(0, 10) === followUpDay(1) ? 'on' : ''} onClick={() => setDay(followUpDay(1))}>Tomorrow</button></div>
            <input type="date" aria-label="Date" {...describe('start')} value={start.slice(0, 10)} onChange={event => setDay(event.target.value)} />{fieldError('start')}</div>
          <label className="in"><span>Time</span><input type="time" {...describe('start')} value={start.slice(11, 16)} onChange={event => { setStart(`${start.slice(0, 10)}T${event.target.value}`); setError('') }} /></label>
          <label className="in"><span>For</span><select {...describe('exec')} value={exec} disabled={Boolean(lockExec)} onChange={event => setExec(event.target.value)}>{execOptions.map(name => <option key={name}>{name}</option>)}</select>{fieldError('exec')}</label>
          {kind === 'site_visit' && <label className="in"><span>Project</span><select {...describe('project')} value={project} onChange={event => setProject(event.target.value)}>{projects.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>{fieldError('project')}</label>}
          <label className="in"><span>Notes (optional)</span><textarea rows={3} maxLength={MAX_NOTES} value={notes} onChange={event => setNotes(event.target.value)} /></label>
          <details key={field === 'minutes' ? 'open' : 'closed'} open={field === 'minutes'}><summary>More options</summary>
            <label className="in"><span>Duration (minutes)</span><input type="number" {...describe('minutes')} inputMode="numeric" min={scheduling.minMinutes} max={scheduling.maxMinutes} value={minutes} onChange={event => setMinutes(Number(event.target.value))} />{fieldError('minutes')}</label>
          </details>
          {(error || saveError) && <em className="err">{error || saveError}</em>}
    </Dialog>
  )
}
