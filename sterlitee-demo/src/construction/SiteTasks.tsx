import { useState } from 'react'
import { CLOSED_TASK_STATUSES } from '../../functions/src/crm/notifyLib'
import type { Staff } from '../crm/staff'
import { fmtDate } from '../data/util'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { Panel } from '../ui/Panel'
import { conCall, useDraft, type SiteData } from './conClient'
import { villaName } from './Snags'
import { Select, SendError, Unsent, useMask, useSend } from './siteUi'

type Props = { site: SiteData; projectId: string; email: string; staff: Staff[]; refresh: () => void }

export function SiteTasks({ site, projectId, email, staff, refresh }: Props) {
  const mask = useMask()
  const draft = useDraft(`${email}|task|${projectId}`, { unitId: '', title: '', dueDate: '', assignee: '' })
  const { busy, error, send } = useSend(refresh)
  const [note, setNote] = useState('')
  const { fields, set } = draft
  if (!draft.loaded) return <p className="muted">Loading…</p>
  const submit = () => send(async () => {
    draft.hold()
    const saved = await conCall<{ changed?: boolean }>('conTaskCreate', { ...fields, projectId, requestId: draft.requestId })
    await draft.settle({ fields, photos: [] })
    setNote(saved.changed ? 'This task had already been made. Change it under Tasks.' : 'Task made.')
    refresh()
  })
  const people = staff.map(person => ({ id: person.email, label: person.name, hint: person.email }))
  return (<>
    {site.canManage && <Panel title="New task">
      <Unsent draft={draft} />
      {note && !draft.unsent && <Banner tone="good" refusal>{note}</Banner>}
      <Select label="Villa" required value={fields.unitId} items={site.units ?? []} blank="Common works" onChange={unitId => set({ unitId })} />
      <Field label="What to do" required><input maxLength={200} value={fields.title} onChange={event => set({ title: event.target.value })} /></Field>
      <Field label="Due" required><input type="date" value={fields.dueDate} onChange={event => set({ dueDate: event.target.value })} /></Field>
      <Select label="Who" required value={fields.assignee} items={people} onChange={assignee => set({ assignee })} />
      <SendError error={error} draft={draft} />
      <Button variant="primary" busy={busy} disabled={!fields.title.trim() || !fields.dueDate || !fields.assignee} onClick={() => { void submit() }}>Make task</Button>
    </Panel>}
    {!site.tasks?.length && <p className="muted">No site tasks.</p>}
    {site.tasks?.map(task => <div className="con-item" key={task.id}>
      <span><b>{mask(task.title)}</b><small className="muted">{[villaName(site, task.unitId), task.exec, dueText(task.start)].filter(Boolean).join(' · ')}</small></span>
      <Badge tone={CLOSED_TASK_STATUSES.includes(task.status) ? 'good' : 'info'}>{task.status}</Badge>
    </div>)}
  </>)
}

// A stored time arrives as text, or as a timestamp's seconds.
function dueText(start: unknown): string {
  const seconds = (start as { _seconds?: number } | null)?._seconds
  return typeof start === 'string' ? fmtDate(start) : seconds ? fmtDate(new Date(seconds * 1000).toISOString()) : ''
}
