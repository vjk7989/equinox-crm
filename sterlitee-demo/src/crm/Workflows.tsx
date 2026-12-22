import { useEffect, useState } from 'react'
import { activeItems, type ConfigItem } from '../../functions/src/crm/listsLib'
import { useCrmSettings } from './crmSettings'
import type { Staff } from './staff'
import { archiveWorkflow, cancelWorkflow, listWorkflows, startWorkflow, type WorkflowDefinition, type WorkflowRun } from './taskClient'
import { WorkflowEditor } from './WorkflowEditor'
import { fmtDT } from '../data/util'
import { useMaskName } from './mask'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { shownLabel } from './TaskDialog'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Chip } from '../ui'
import '../styles/hr.css'
import '../styles/crm-settings.css'
import '../styles/tasks.css'

type WorkflowsProps = { email: string; isAdmin: boolean; roleId: string; roles: { id: string; label: string }[]; staff: Staff[] }

export const RUN_STATUS: Record<WorkflowRun['status'], string> = { running: 'Running', attention: 'Needs attention', done: 'Done', cancelled: 'Cancelled', rejected: 'Rejected' }
const blankStart = (workflowId: string, priority: string) => ({ workflowId, requestId: crypto.randomUUID(), title: '', projectId: '', departmentId: '', priority, rupees: '' })

export function Workflows({ email, isAdmin, roleId, roles, staff }: WorkflowsProps) {
  const { lists } = useCrmSettings()
  const me = email.toLowerCase()
  const name = useMaskName()
  const [status, setStatus] = useState('running')
  const [data, setData] = useState<{ workflows: WorkflowDefinition[]; runs: WorkflowRun[]; more: boolean } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<WorkflowDefinition | 'new' | null>(null)
  const [start, setStart] = useState<ReturnType<typeof blankStart> | null>(null)
  const [cancelling, setCancelling] = useState<{ id: string; title: string; reason: string } | null>(null)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let current = true
    setData(null)
    listWorkflows(status).then(result => { if (current) setData(result) }, (failure: Error) => { if (current) setError(failure.message) })
    return () => { current = false }
  }, [status, reload])
  const run = async (action: () => Promise<unknown>) => {
    setError('')
    setBusy(true)
    try {
      await action()
      setStart(null)
      setCancelling(null)
      setReload(count => count + 1)
    } catch (failure) {
      setError((failure as Error).message)
      // Somebody else may have changed it, so the list is read again.
      setReload(count => count + 1)
    } finally {
      setBusy(false)
    }
  }
  const startable = (data?.workflows ?? []).filter(item => !item.archived && (isAdmin || !item.startRoles.length || item.startRoles.includes(roleId)))
  // Only a priority the form offers is ever sent.
  const priorities = activeItems(lists.taskPriorities)
  const firstPriority = (priorities.find(item => item.id === 'normal') ?? priorities[0])?.id ?? ''
  const choice = (label: string, value: string, items: ConfigItem[], change: (next: string) => void) => (
    <label className="in"><span>{label}</span><select value={value} onChange={event => change(event.target.value)}><option value="">–</option>{activeItems(items).map(item => <option key={item.id} value={item.id}>{shownLabel(items, item.id)}</option>)}</select></label>
  )
  return (<>
    {error && !start && !cancelling && <Banner tone="bad">{error}</Banner>}
    <div className="panel">
      <h4>Start a workflow</h4>
      {data && !startable.length && <p className="muted">No workflows you can start.</p>}
      <div className="hr-actions">{startable.map(item => <Button key={item.id} onClick={() => { setError(''); setStart(blankStart(item.id!, firstPriority)) }}>{item.name}</Button>)}</div>
    </div>
    <div className="panel">
      <h4>Items</h4>
      <label className="in"><span>Show</span><select value={status} onChange={event => { setError(''); setStatus(event.target.value) }}>
        <option value="running">Running and needs attention</option>{(['done', 'cancelled', 'rejected'] as const).map(id => <option key={id} value={id}>{RUN_STATUS[id]}</option>)}
      </select></label>
      {!data && !error && <p className="muted">Loading…</p>}
      {data?.runs.length === 0 && <p className="muted">Nothing here.</p>}
      {data?.runs.map(item => <div key={item.id}>
        <p><b>{name(item.title)}</b> <Chip v={RUN_STATUS[item.status]} color={item.status === 'attention' ? 'orange' : 'gray'} /><br /><small className="muted">{item.name} · started {fmtDT(item.startedAt)}</small></p>
        {item.status === 'attention' && <p>The task of the current step was cancelled or archived. Reopen or restore it, or cancel this item.</p>}
        <ol>{item.steps.map((step, index) => <li key={index}>{step.title} <small className="muted">{step.kind === 'approval' ? 'approval, ' : ''}{step.status}</small></li>)}</ol>
        {(item.status === 'running' || item.status === 'attention') && (isAdmin || item.startedBy === me) && <Button size="sm" onClick={() => { setError(''); setCancelling({ id: item.id, title: item.title, reason: '' }) }}>Cancel item</Button>}
      </div>)}
      {data?.more && <p className="muted">Only the newest items are shown.</p>}
    </div>
    {isAdmin && <div className="panel">
      <h4>Workflows</h4>
      {data?.workflows.map(item => <div className="cset-row" key={item.id}>
        <span>{item.name} <small className="muted">{item.steps.length} {item.steps.length === 1 ? 'step' : 'steps'}{item.archived ? ' · Archived' : ''}</small></span>
        <Button size="sm" onClick={() => setEditing(item)}>Edit</Button>
        <Button size="sm" disabled={busy} onClick={() => { void run(() => archiveWorkflow(item.id!, item.version!, !item.archived)) }}>{item.archived ? 'Restore' : 'Archive'}</Button>
      </div>)}
      <Button variant="primary" onClick={() => setEditing('new')}>New workflow</Button>
    </div>}
    {editing && <WorkflowEditor definition={editing === 'new' ? undefined : editing} roles={roles} staff={staff} onClose={() => setEditing(null)} onRefused={() => setReload(count => count + 1)} onSaved={() => { setEditing(null); setReload(count => count + 1) }} />}
    {start && <Dialog title={`Start: ${startable.find(item => item.id === start.workflowId)?.name ?? 'workflow'}`} onClose={() => setStart(null)} busy={busy} dirty={start.title !== ''}
      footer={requestClose => <><Button disabled={busy} onClick={requestClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={!start.title.trim()} onClick={() => { const { rupees, ...request } = start; void run(() => startWorkflow({ ...request, amount: Math.round(Number(rupees || 0) * 100) })) }}>Start</Button></>}>
      <label className="in"><span>Title</span><input value={start.title} maxLength={160} onChange={event => setStart({ ...start, title: event.target.value })} /></label>
      {choice('Project', start.projectId, lists.projects, projectId => setStart({ ...start, projectId }))}
      {choice('Department', start.departmentId, lists.departments, departmentId => setStart({ ...start, departmentId }))}
      {choice('Priority', start.priority, lists.taskPriorities, priority => setStart({ ...start, priority }))}
      <label className="in"><span>Amount in rupees (optional)</span><input type="number" inputMode="decimal" min={0} value={start.rupees} onChange={event => setStart({ ...start, rupees: event.target.value })} /></label>
      {error && <Banner tone="bad">{error}</Banner>}
    </Dialog>}
    {cancelling && <Dialog title={`Cancel: ${name(cancelling.title)}`} onClose={() => setCancelling(null)} busy={busy}
      footer={requestClose => <><Button disabled={busy} onClick={requestClose}>Keep it</Button><Button variant="primary" busy={busy} disabled={!cancelling.reason.trim()} onClick={() => { void run(() => cancelWorkflow(cancelling.id, cancelling.reason)) }}>Cancel item</Button></>}>
      <div className="tsk-form"><Field label="Reason" required><textarea aria-label="Reason" rows={2} maxLength={500} value={cancelling.reason} onChange={event => setCancelling({ ...cancelling, reason: event.target.value })} /></Field></div>
      {error && <Banner tone="bad">{error}</Banner>}
    </Dialog>}
  </>)
}
