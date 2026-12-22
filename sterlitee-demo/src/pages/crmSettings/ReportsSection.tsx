import { useEffect, useState } from 'react'
import { httpsCallable } from 'firebase/functions'
import { BLOCKS, type Block } from '../../../functions/src/command/commandLib'
import type { Schedule } from '../../../functions/src/command/reportLib'
import { functions } from '../../firebase'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import type { SectionProps } from './section'
import { plainError } from '../../command/plainError'
import { fmtDT } from '../../data/util'

const BLOCK_LABELS: Record<Block, string> = { sales: 'Sales', collections: 'Collections', marketing: 'Marketing', people: 'People', exceptions: 'Exceptions' }
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

type Run = { date: string; at: string; skipped: { email: string; reason: string }[] }
type Stored = Schedule & { id?: string; version?: number; runs?: Run[] }
type Draft = Omit<Stored, 'recipients'> & { recipients: string }

const blank = (): Draft => ({ name: '', blocks: ['sales'], format: 'pdf', frequency: 'weekly', weekday: 1, monthDay: 1, time: '09:00', recipients: '', enabled: true })
export const whenOf = (schedule: Stored) =>
  `${schedule.frequency === 'daily' ? 'Every day' : schedule.frequency === 'weekly' ? `Every ${WEEKDAYS[schedule.weekday]}` : `Day ${schedule.monthDay} of every month`} at ${schedule.time}`
const save = (schedule: object) => httpsCallable(functions, 'reportScheduleSave')(schedule)
const CHANGED = 'Someone else changed this report while you were editing. What you typed is kept. Save again to replace their changes.'

export function ReportsSection({ notify }: SectionProps) {
  const [schedules, setSchedules] = useState<Stored[] | null>(null)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let current = true
    httpsCallable<object, { schedules: Stored[] }>(functions, 'reportScheduleList')({}).then(
      result => { if (current) setSchedules(result.data.schedules) },
      (failure: Error) => { if (current) setError(plainError(failure, 'Could not load the reports. Try again.')) })
    return () => { current = false }
  }, [reload])
  // The server checks a day even when the schedule does not use it, so only the used one is sent.
  const send = async ({ weekday, monthDay, runs: _runs, ...rest }: Stored) => {
    setError('')
    setBusy(true)
    try {
      await save({ ...rest, ...(rest.frequency === 'weekly' ? { weekday } : {}), ...(rest.frequency === 'monthly' ? { monthDay } : {}) })
      setDraft(null)
      setReload(count => count + 1)
      notify('Report schedule saved')
    } catch (failure) {
      const stale = (failure as { code?: string }).code === 'functions/aborted'
      setError(stale && draft ? CHANGED : plainError(failure, 'Not saved. Try again.'))
      if (stale) {
        // Read again. An open form keeps what was typed and takes the new version, so the next save is a choice made knowing.
        const fresh = await httpsCallable<object, { schedules: Stored[] }>(functions, 'reportScheduleList')({}).then(result => result.data.schedules, () => null)
        if (fresh) {
          setSchedules(fresh)
          setDraft(current => current && { ...current, version: fresh.find(row => row.id === current.id)?.version })
        }
      }
    } finally {
      setBusy(false)
    }
  }
  const submit = () => draft && send({ ...draft, recipients: draft.recipients.split(/[\s,;]+/).filter(Boolean) })
  const set = (patch: Partial<Draft>) => setDraft(current => current && { ...current, ...patch })
  return (<section className="panel">
    <h4>Scheduled reports</h4>
    <p className="muted">Sent by email, in India time. A person gets only the parts their role may see.</p>
    {error && !draft && <Banner tone="bad">{error}</Banner>}
    {!schedules && !error && <p className="muted">Loading…</p>}
    {schedules?.length === 0 && <p className="muted">No scheduled reports.</p>}
    {schedules?.map(schedule => <div key={schedule.id}><div className="cset-row">
      <span>{schedule.name} <small className="muted">{whenOf(schedule)} · {schedule.format.toUpperCase()} · {schedule.recipients.length} {schedule.recipients.length === 1 ? 'person' : 'people'}{schedule.enabled ? '' : ' · Stopped'}</small></span>
      <Button size="sm" onClick={() => { setError(''); setDraft({ ...schedule, recipients: schedule.recipients.join(', ') }) }}>Edit</Button>
      <Button size="sm" disabled={busy} onClick={() => { void send({ ...schedule, enabled: !schedule.enabled }) }}>{schedule.enabled ? 'Stop' : 'Start'}</Button>
    </div>
    {schedule.runs && schedule.runs.length > 0 && <details><summary>Last runs of {schedule.name}</summary>
      {schedule.runs.map(run => <p key={run.date}>{fmtDT(run.at)}{run.skipped.length ? <small className="muted"> · not sent to {run.skipped.map(skip => `${skip.email} (${skip.reason})`).join(', ')}</small> : <small className="muted"> · sent to everyone</small>}</p>)}
    </details>}
    </div>)}
    <Button variant="primary" disabled={!schedules} onClick={() => { setError(''); setDraft(blank()) }}>New report</Button>
    {draft && <Dialog title={draft.id ? 'Edit report' : 'New report'} onClose={() => setDraft(null)} busy={busy} dirty
      footer={requestClose => <><Button disabled={busy} onClick={requestClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={!draft.name.trim() || !draft.blocks.length || !draft.recipients.trim()} onClick={() => { void submit() }}>Save</Button></>}>
      <label className="in"><span>Name</span><input value={draft.name} maxLength={80} onChange={event => set({ name: event.target.value })} /></label>
      <fieldset><legend>Parts</legend>
        {BLOCKS.map(block => <label className="hr-check" key={block}><input type="checkbox" checked={draft.blocks.includes(block)} onChange={event => set({ blocks: event.target.checked ? [...draft.blocks, block] : draft.blocks.filter(other => other !== block) })} />{BLOCK_LABELS[block]}</label>)}
      </fieldset>
      <label className="in"><span>File</span><select value={draft.format} onChange={event => set({ format: event.target.value as Draft['format'] })}><option value="pdf">PDF</option><option value="csv">CSV</option></select></label>
      <label className="in"><span>How often</span><select value={draft.frequency} onChange={event => set({ frequency: event.target.value as Draft['frequency'] })}><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>
      {draft.frequency === 'weekly' && <label className="in"><span>Day</span><select value={draft.weekday} onChange={event => set({ weekday: Number(event.target.value) })}>{WEEKDAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}</select></label>}
      {draft.frequency === 'monthly' && <label className="in"><span>Day of the month (1 to 28)</span><input type="number" inputMode="numeric" min={1} max={28} value={draft.monthDay} onChange={event => set({ monthDay: Number(event.target.value) })} /></label>}
      <label className="in"><span>Time</span><input type="time" value={draft.time} onChange={event => set({ time: event.target.value })} /></label>
      <label className="in"><span>Send to (email addresses, up to 20)</span><textarea rows={3} value={draft.recipients} onChange={event => set({ recipients: event.target.value })} /></label>
      {error && <Banner tone="bad">{error}</Banner>}
    </Dialog>}
  </section>)
}
