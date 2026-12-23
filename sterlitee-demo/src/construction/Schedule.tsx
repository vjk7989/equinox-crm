import { useState } from 'react'
import { summarise } from '../../functions/src/construction/constructionLib'
import { fmtDate } from '../data/util'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { Panel } from '../ui/Panel'
import { conCall, newId, useDraft, type Activity, type SiteData } from './conClient'
import { contractorsOf, Select, SendError, Unsent, useMask, useSend } from './siteUi'

type Props = { site: SiteData; projectId: string; email: string; refresh: () => void }

export function Schedule(props: Props) {
  const [unitId, setUnitId] = useState('')
  return (<>
    <Select label="Villa" required value={unitId} items={props.site.units ?? []} blank="Common works" onChange={setUnitId} />
    <ScheduleForm key={unitId} {...props} unitId={unitId} />
  </>)
}

// Activities are held by id, so another person's change to one is taken while typing in another is kept.
const byId = (activities: Activity[]): Record<string, Activity> => Object.fromEntries(activities.map(row => [row.id, row]))
const BLANK = { plannedStart: '', plannedEnd: '', actualStart: '', actualEnd: '', progress: 0, contractorId: '', cancelled: false }
const day = (date: string) => (date ? fmtDate(date) : 'not yet')
export const ready = (row: Activity) => Boolean(row.name.trim() && row.plannedStart && row.plannedEnd && row.plannedEnd >= row.plannedStart)

// Work under way needs its start date and finished work its finish date: each is asked for at that moment, filled with today.
export function withDates(row: Activity, patch: Partial<Activity>, today: string): Activity {
  const next = { ...row, ...patch }
  if (patch.actualEnd) next.progress = 100
  if (patch.actualEnd === '' && next.progress === 100) next.progress = 99
  if (patch.actualStart === '') { next.progress = 0; next.actualEnd = '' }
  if (next.progress > 0 && !next.actualStart) next.actualStart = next.actualEnd || today
  if (next.progress === 100 && !next.actualEnd) next.actualEnd = today
  return next
}

function ScheduleForm({ site, projectId, email, refresh, unitId }: Props & { unitId: string }) {
  const mask = useMask()
  const schedule = site.schedules?.find(row => row.unitId === unitId)
  const earlier = unitId ? site.oldPlans?.filter(row => row.unitId === unitId) ?? [] : []
  const draft = useDraft(`${email}|schedule|${projectId}|${unitId}`, byId(schedule?.activities ?? []))
  const { busy, error, send } = useSend(refresh)
  const [template, setTemplate] = useState('')
  const [sent, setSent] = useState(false)
  const [added, setAdded] = useState('')
  if (!draft.loaded) return <p className="muted">Loading…</p>
  const activities = Object.values(draft.fields)
  const saved = new Set((schedule?.activities ?? []).map(row => row.id))
  const remove = (id: string) => {
    // Nothing else may go on waiting for it.
    draft.set(Object.fromEntries(activities.filter(row => row.dependsOn.includes(id)).map(row => [row.id, { ...row, dependsOn: row.dependsOn.filter(other => other !== id) }])))
    draft.remove(id)
  }
  // Rows still missing a planned date are left out of the forecast until they have one.
  const summary = summarise(activities.filter(ready), site.today)
  const change = (row: Activity, patch: Partial<Activity>) => draft.set({ [row.id]: withDates(row, patch, site.today) })
  const add = (name: string) => {
    const id = newId()
    draft.set({ [id]: { ...BLANK, id, name, dependsOn: [] } })
    setTemplate('')
    setAdded(id)
  }
  const submit = () => send(async () => {
    draft.hold()
    await conCall('conScheduleSave', { projectId, unitId, rev: schedule?.rev ?? 0, activities })
    await draft.settle({ fields: draft.fields, photos: [] }, true)
    setSent(true)
    refresh()
  })
  const date = (row: Activity, label: string, key: 'plannedStart' | 'plannedEnd' | 'actualStart' | 'actualEnd', required = false) =>
    <Field label={label} required={required}><input type="date" value={row[key]} max={key.startsWith('actual') ? site.today : undefined} readOnly={!site.canManage} onChange={event => change(row, { [key]: event.target.value })} /></Field>
  return (<>
    {earlier.map(plan => <Panel title="Plan from before this villa was moved" key={plan.id}>
      <p className="muted">Made under {site.projects.find(row => row.id === plan.projectId)?.label ?? 'another project'}. It can be read, not changed.</p>
      {plan.activities.map(row => <p key={row.id}>{mask(row.name)} <small className="muted">{row.cancelled ? 'Cancelled' : `${row.progress}% · planned ${day(row.plannedStart)} to ${day(row.plannedEnd)} · actual ${day(row.actualStart)} to ${day(row.actualEnd)}`}</small></p>)}
    </Panel>)}
    {activities.length > 0 && <Panel title="Overall">
      <p>{summary.progress}% done. Planned finish {day(summary.plannedEnd)}, forecast {day(summary.forecastEnd)}.</p>
      {summary.delayDays > 0 ? <Banner tone="warn">{summary.delayDays} days late.</Banner> : <p className="muted">On time.</p>}
    </Panel>}
    <Unsent draft={draft} />
    {!activities.length && <p className="muted">No activities yet.</p>}
    {activities.map(row => {
      const ahead = summary.activities[row.id]
      return <details className="con-card" key={row.id} open={!ready(row) || undefined}>
        <summary>{mask(row.name) || 'No name'} <small className="muted">{row.cancelled ? 'Cancelled' : `${row.progress}% · planned ${day(row.plannedStart)} to ${day(row.plannedEnd)} · actual ${day(row.actualStart)} to ${day(row.actualEnd)}${ahead ? ` · forecast ${day(ahead.end)}${ahead.delayDays > 0 ? `, ${ahead.delayDays} days late` : ''}` : ''}`}</small></summary>
        <Field label="Activity" required><input autoFocus={row.id === added} maxLength={100} value={site.canManage ? row.name : mask(row.name)} readOnly={!site.canManage} onChange={event => change(row, { name: event.target.value })} /></Field>
        {date(row, 'Planned start', 'plannedStart', true)}
        {date(row, 'Planned finish', 'plannedEnd', true)}
        <Field label="Progress, %" hint="Above 0 fills in the start date, 100 the finish date: change them if they were earlier."><input type="number" inputMode="numeric" min={0} max={100} value={row.progress} readOnly={!site.canManage || Boolean(row.actualEnd)} onChange={event => change(row, { progress: Math.min(Math.max(Math.round(Number(event.target.value)) || 0, 0), 100) })} /></Field>
        {date(row, 'Actual start', 'actualStart')}
        {date(row, 'Actual finish', 'actualEnd')}
        <Select label="Contractor" value={row.contractorId} items={contractorsOf(site)} blank="Own labour" disabled={!site.canManage} onChange={contractorId => change(row, { contractorId })} />
        {activities.length > 1 && <fieldset><legend>Starts after</legend>
          {activities.filter(other => other.id !== row.id).map(other => <label className="hr-check" key={other.id}><input type="checkbox" disabled={!site.canManage} checked={row.dependsOn.includes(other.id)} onChange={event => change(row, { dependsOn: event.target.checked ? [...row.dependsOn, other.id] : row.dependsOn.filter(id => id !== other.id) })} />{mask(other.name)}{other.cancelled ? ' (cancelled)' : ''}</label>)}
        </fieldset>}
        {site.canManage && <label className="hr-check"><input type="checkbox" checked={row.cancelled} onChange={event => change(row, { cancelled: event.target.checked })} />Cancelled</label>}
        {/* Once saved an activity can only be cancelled. */}
        {site.canManage && !saved.has(row.id) && <Button onClick={() => remove(row.id)}>Remove this activity</Button>}
      </details>
    })}
    {site.canManage && <Panel title="Add an activity">
      <Select label="Standard activity" value={template} items={site.settings.activities.filter(item => item.active)} onChange={id => add(site.settings.activities.find(item => item.id === id)?.label ?? '')} />
      <Button onClick={() => add('')}>Add another kind</Button>
    </Panel>}
    <SendError error={error} draft={draft} />
    {sent && !draft.unsent && <Banner tone="good" refusal>Schedule saved.</Banner>}
    {site.canManage && activities.length > 0 && <Button variant="primary" busy={busy} disabled={!draft.unsent || !activities.every(ready)} onClick={() => { void submit() }}>Save schedule</Button>}
  </>)
}
