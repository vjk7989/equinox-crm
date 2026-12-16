import { useState } from 'react'
import { X } from 'lucide-react'
import { PROJECTS } from '../data'
import { fromInput, toInputDateTime } from '../data/util'
import { DEFAULT_MINUTES, KIND_LABELS, buildScheduledRow, type ScheduleInput, type ScheduleKind } from './schedule'

type ScheduleLead = { id: string; name: string; project?: string; exec?: string }
type ScheduleModalProps = { lead?: ScheduleLead; staffNames: string[]; lockExec?: string; onClose: () => void; onSave: (input: ScheduleInput) => void }

const KINDS = Object.keys(KIND_LABELS) as ScheduleKind[]
const MAX_NOTES = 120

// Next full hour, so the default is never in the past.
const nextHour = () => {
  const d = new Date()
  d.setHours(d.getHours() + 1, 0, 0, 0)
  return toInputDateTime(d.toISOString())
}

export function ScheduleModal({ lead, staffNames, lockExec, onClose, onSave }: ScheduleModalProps) {
  const [kind, setKind] = useState<ScheduleKind>('call')
  const [start, setStart] = useState(nextHour)
  const [minutes, setMinutes] = useState(DEFAULT_MINUTES.call)
  const [exec, setExec] = useState(lockExec ?? lead?.exec ?? staffNames[0] ?? '')
  const [project, setProject] = useState(lead?.project && (PROJECTS as readonly string[]).includes(lead.project) ? lead.project : PROJECTS[0])
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const execOptions = staffNames.includes(exec) || !exec ? staffNames : [exec, ...staffNames]
  const pickKind = (next: ScheduleKind) => { setKind(next); setMinutes(DEFAULT_MINUTES[next]) }
  const save = () => {
    const input: ScheduleInput = { kind, leadId: lead?.id ?? '', leadName: lead?.name ?? '', project: kind === 'site_visit' ? project : '', start: fromInput(start), minutes, exec, notes }
    const built = buildScheduledRow(input)
    if ('error' in built) return setError(built.error)
    onSave(input)
  }
  return (
    <div className="ov" onMouseDown={onClose}>
      <div className="modal" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h">Schedule{lead ? ` for ${lead.name}` : ''}<button className="ico" onClick={onClose}><X size={16} /></button></div>
        <div className="mo-b one">
          <label className="in"><span>Type</span><select value={kind} onChange={event => pickKind(event.target.value as ScheduleKind)}>{KINDS.map(item => <option key={item} value={item}>{KIND_LABELS[item]}</option>)}</select></label>
          <label className="in"><span>Date and time</span><input type="datetime-local" value={start} onChange={event => { setStart(event.target.value); setError('') }} /></label>
          <label className="in"><span>Duration (minutes)</span><input type="number" inputMode="numeric" min={5} max={480} value={minutes} onChange={event => setMinutes(Number(event.target.value))} /></label>
          <label className="in"><span>For</span><select value={exec} disabled={Boolean(lockExec)} onChange={event => setExec(event.target.value)}>{execOptions.map(name => <option key={name}>{name}</option>)}</select></label>
          {kind === 'site_visit' && <label className="in"><span>Project</span><select value={project} onChange={event => setProject(event.target.value)}>{PROJECTS.map(name => <option key={name}>{name}</option>)}</select></label>}
          <label className="in"><span>Notes (optional)</span><textarea rows={3} maxLength={MAX_NOTES} value={notes} onChange={event => setNotes(event.target.value)} /></label>
          {error && <em className="err">{error}</em>}
        </div>
        <div className="mo-f"><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" onClick={save}>Schedule</button></div>
      </div>
    </div>
  )
}
