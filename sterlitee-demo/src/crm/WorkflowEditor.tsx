import { useState } from 'react'
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react'
import { activeItems, labelOf } from '../../functions/src/crm/listsLib'
import { MAX_STEPS, parseDefinition, type Condition, type Step } from '../../functions/src/tasks/workflowLib'
import { useCrmSettings } from './crmSettings'
import type { Staff } from './staff'
import { saveWorkflow, type WorkflowDefinition } from './taskClient'
import { Dialog } from '../ui/Dialog'
import { Banner } from '../ui/Banner'
import { Field } from '../ui/Field'
import { Panel } from '../ui/Panel'
import { shownLabel } from './TaskDialog'
import { Button, IconButton } from '../ui/Button'
import '../styles/hr.css'
import '../styles/tasks.css'

type Role = { id: string; label: string }
type WorkflowEditorProps = { definition?: WorkflowDefinition; roles: Role[]; staff: Staff[]; onSaved: () => void; onRefused?: () => void; onClose: () => void }

const FIELD_LABELS: Record<Condition['field'], string> = { projectId: 'Project', departmentId: 'Department', priority: 'Priority', amount: 'Amount (rupees)' }
const MAX_DESCRIPTION = 1000
const newStep = (): Step => ({ id: crypto.randomUUID(), title: '', kind: 'task', who: { kind: 'role', role: '' }, dueDays: 1 })

export function WorkflowEditor({ definition, roles, staff, onSaved, onRefused, onClose }: WorkflowEditorProps) {
  const { lists } = useCrmSettings()
  const [draft, setDraft] = useState<WorkflowDefinition>(() => definition ?? { name: '', description: '', startRoles: [], steps: [newStep()] })
  const [touched, setTouched] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<WorkflowDefinition>) => { setTouched(true); setError(''); setDraft(current => ({ ...current, ...patch })) }
  const setStep = (index: number, patch: Partial<Step>) => set({ steps: draft.steps.map((step, at) => (at === index ? { ...step, ...patch } : step)) })
  const move = (index: number, delta: number) => {
    const steps = [...draft.steps]
    ;[steps[index], steps[index + delta]] = [steps[index + delta], steps[index]]
    set({ steps })
  }
  const listOf = (field: Condition['field']) => field === 'projectId' ? lists.projects : field === 'departmentId' ? lists.departments : lists.taskPriorities
  const valuesOf = (field: Condition['field']) => activeItems(listOf(field))
  const removedStartRoles = draft.startRoles.filter(id => !roles.some(role => role.id === id))
  const condition = (step: Step, index: number) => {
    const when = step.when
    const pick = (field: string) => setStep(index, { when: field ? { field: field as Condition['field'], op: field === 'amount' ? 'atLeast' : 'is', value: field === 'amount' ? 0 : valuesOf(field as Condition['field'])[0]?.id ?? '' } : undefined })
    return <>
      <label className="in"><span>Only if</span><select value={when?.field ?? ''} onChange={event => pick(event.target.value)}><option value="">Always</option>{Object.entries(FIELD_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      {when && <div className="cset-row">
        <select aria-label="Comparison" value={when.op} onChange={event => setStep(index, { when: { ...when, op: event.target.value as Condition['op'] } })}>
          <option value="is">is</option><option value="isNot">is not</option>
          {when.field === 'amount' && <><option value="atLeast">is at least</option><option value="below">is below</option></>}
        </select>
        {when.field === 'amount'
          ? <input type="number" inputMode="numeric" min={0} aria-label="Value" value={Number(when.value) / 100 || ''} onChange={event => setStep(index, { when: { ...when, value: Math.round(Number(event.target.value) * 100) } })} />
          : <select aria-label="Value" value={String(when.value)} onChange={event => setStep(index, { when: { ...when, value: event.target.value } })}>{!valuesOf(when.field).some(item => item.id === when.value) && <option value={String(when.value)}>{labelOf(listOf(when.field), String(when.value))} (hidden)</option>}{valuesOf(when.field).map(item => <option key={item.id} value={item.id}>{shownLabel(listOf(when.field), item.id)}</option>)}</select>}
      </div>}
    </>
  }
  const save = async () => {
    // An approval has no due days field, so a value left there from before must not block the save.
    const parsed = parseDefinition({ ...draft, steps: draft.steps.map(step => (step.kind === 'approval' ? { ...step, dueDays: 0 } : step)) })
    if (!parsed.ok) return setError(parsed.error)
    setBusy(true)
    try {
      await saveWorkflow({ ...parsed.value, ...(draft.id ? { id: draft.id, version: draft.version } : {}) })
      onSaved()
    } catch (failure) {
      setError((failure as Error).message)
      setBusy(false)
      onRefused?.()
    }
  }
  return (
    <Dialog title={definition ? 'Edit workflow' : 'New workflow'} onClose={onClose} busy={busy} dirty={touched}
      footer={requestClose => <><Button disabled={busy} onClick={requestClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => { void save() }}>Save</Button></>}>
      <div className="tsk-form tsk-gap">
      {definition && <p className="muted">Items already running keep the steps they started with.</p>}
      <label className="in"><span>Name</span><input value={draft.name} maxLength={120} onChange={event => set({ name: event.target.value })} /></label>
      <Field label="Description"><textarea aria-label="Description" rows={2} maxLength={MAX_DESCRIPTION} value={draft.description} onChange={event => set({ description: event.target.value })} /></Field>
      {draft.description.length >= MAX_DESCRIPTION && <p className="muted">{MAX_DESCRIPTION} characters at most.</p>}
      <Panel title="Who may start it (none ticked: everyone)"><div className="hr-checks">
        {roles.filter(role => role.id !== 'admin').map(role => <label className="hr-check" key={role.id}><input type="checkbox" checked={draft.startRoles.includes(role.id)} onChange={event => set({ startRoles: event.target.checked ? [...draft.startRoles, role.id] : draft.startRoles.filter(id => id !== role.id) })} />{role.label}</label>)}
        {removedStartRoles.map(id => <label className="hr-check" key={id}><input type="checkbox" checked onChange={() => set({ startRoles: draft.startRoles.filter(other => other !== id) })} />{id} (removed role)</label>)}
      </div></Panel>
      {draft.steps.map((step, index) => <Panel key={step.id} title={`Step ${index + 1}`} actions={<>
          <IconButton label={`Move step ${index + 1} up`} icon={<ArrowUp size={14} />} disabled={index === 0} onClick={() => move(index, -1)} />
          <IconButton label={`Move step ${index + 1} down`} icon={<ArrowDown size={14} />} disabled={index === draft.steps.length - 1} onClick={() => move(index, 1)} />
          <IconButton label={`Remove step ${index + 1}`} icon={<Trash2 size={14} />} disabled={draft.steps.length === 1} onClick={() => set({ steps: draft.steps.filter((_, at) => at !== index) })} />
        </>}>
        <label className="in"><span>Title</span><input value={step.title} maxLength={160} onChange={event => setStep(index, { title: event.target.value })} /></label>
        <label className="in"><span>Kind</span><select value={step.kind} onChange={event => setStep(index, { kind: event.target.value as Step['kind'] })}><option value="task">Task</option><option value="approval">Approval</option></select></label>
        <label className="in"><span>Who</span><select value={step.who.kind === 'role' ? 'role:' + step.who.role : 'person:' + step.who.email} onChange={event => { const value = event.target.value; const rest = value.slice(value.indexOf(':') + 1); setStep(index, { who: value.startsWith('role:') ? { kind: 'role', role: rest } : { kind: 'person', email: rest } }) }}>
          <option value="role:">Choose…</option>
          {step.who.kind === 'role' && step.who.role && !roles.some(role => step.who.kind === 'role' && role.id === step.who.role) && <option value={'role:' + step.who.role}>{step.who.role} (removed role)</option>}
          {step.who.kind === 'person' && !staff.some(person => step.who.kind === 'person' && person.email === step.who.email) && <option value={'person:' + step.who.email}>{step.who.email} (left)</option>}
          <optgroup label="Everyone with a role">{roles.map(role => <option key={role.id} value={'role:' + role.id}>{role.label}</option>)}</optgroup>
          <optgroup label="One person">{staff.map(person => <option key={person.email} value={'person:' + person.email}>{person.name}</option>)}</optgroup>
        </select></label>
        {step.kind === 'task' && <label className="in"><span>Due in (days)</span><input type="number" inputMode="numeric" min={0} max={365} value={step.dueDays} onChange={event => setStep(index, { dueDays: Number(event.target.value) })} /></label>}
        {condition(step, index)}
      </Panel>)}
      <Button disabled={draft.steps.length >= MAX_STEPS} onClick={() => set({ steps: [...draft.steps, newStep()] })}>Add step</Button>
      {error && <Banner tone="bad">{error}</Banner>}
      </div>
    </Dialog>
  )
}
