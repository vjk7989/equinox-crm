import { DEFAULT_ASSIGN, sanitizeAssign, type AssignSettings } from '../../../functions/src/crm/assignLib'
import { DEFAULT_ESCALATION, sanitizeEscalation, type EscalationSettings } from '../../../functions/src/crm/notifyLib'
import { SectionFrame, useDraft, type SectionProps } from './section'

type Draft = { assignment: AssignSettings; escalation: EscalationSettings }
const number = (value: string) => (value.trim() === '' ? 0 : Number(value))

export function AssignmentSection({ settings, save, notify, roles }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft<Draft>({ assignment: settings.assignment, escalation: settings.escalation })
  const { assignment, escalation } = draft
  const total = assignment.weights.availability + assignment.weights.openLeads + assignment.weights.conversion
  const errors = [
    ...(assignment.enabled && total === 0 ? ['Give at least one weight above zero'] : []),
    ...(escalation.afterHours >= 1 && escalation.afterHours <= 720 ? [] : ['Escalation hours must be between 1 and 720']),
  ]
  const weight = (key: keyof AssignSettings['weights'], label: string) => (
    <label><span>{label}</span><input type="number" min={0} max={100} value={assignment.weights[key]} onChange={event => setDraft({ ...draft, assignment: { ...assignment, weights: { ...assignment.weights, [key]: number(event.target.value) } } })} /></label>
  )
  const toggleRole = (id: string, on: boolean) => setDraft({ ...draft, assignment: { ...assignment, eligibleRoles: on ? [...assignment.eligibleRoles, id] : assignment.eligibleRoles.filter(role => role !== id) } })
  return (
    <SectionFrame title="Assignment & escalation" hint="How new leads pick an owner, whether a manual reassignment needs a reason, and when an overdue follow-up goes to the team lead."
      dirty={dirty} errors={errors}
      onSave={() => { save(current => ({ ...current, assignment: sanitizeAssign(assignment), escalation: sanitizeEscalation(escalation) })); notify('Saved') }}
      onReset={() => setDraft({ assignment: DEFAULT_ASSIGN, escalation: DEFAULT_ESCALATION })}>
      <h3>New-lead assignment (website, ads, calls)</h3>
      <label className="hr-check"><input type="checkbox" checked={assignment.enabled} onChange={event => setDraft({ ...draft, assignment: { ...assignment, enabled: event.target.checked } })} />Choose the owner by weights (off = plain round-robin)</label>
      <div className="cset-grid">
        {weight('availability', 'Weight: available today (not on leave or absent)')}
        {weight('openLeads', 'Weight: fewer open leads')}
        {weight('conversion', 'Weight: 90-day conversion')}
      </div>
      <fieldset className="cset-field"><legend>Roles that can receive new leads</legend>
        {roles.map(role => <label className="hr-check" key={role.id}><input type="checkbox" checked={assignment.eligibleRoles.includes(role.id)} onChange={event => toggleRole(role.id, event.target.checked)} />{role.label}</label>)}
      </fieldset>
      <label className="hr-check"><input type="checkbox" checked={assignment.requireReason} onChange={event => setDraft({ ...draft, assignment: { ...assignment, requireReason: event.target.checked } })} />A manual reassignment needs a reason (written to the lead's history)</label>
      <label className="hr-check"><input type="checkbox" checked={assignment.reclaimOrphans} onChange={event => setDraft({ ...draft, assignment: { ...assignment, reclaimOrphans: event.target.checked } })} />Return leads of deactivated users / admin to rotation (checked every 15 minutes)</label>
      <h3>Follow-up escalation</h3>
      <label className="hr-check"><input type="checkbox" checked={escalation.enabled} onChange={event => setDraft({ ...draft, escalation: { ...escalation, enabled: event.target.checked } })} />Escalate overdue follow-ups</label>
      <div className="cset-grid">
        <label><span>Hours overdue before escalating</span><input type="number" min={1} value={escalation.afterHours} onChange={event => setDraft({ ...draft, escalation: { ...escalation, afterHours: number(event.target.value) } })} /></label>
        <label><span>If the owner has no team lead in HR, tell everyone with role</span>
          <select value={escalation.fallbackRole} onChange={event => setDraft({ ...draft, escalation: { ...escalation, fallbackRole: event.target.value } })}>
            {!roles.some(role => role.id === escalation.fallbackRole) && <option value={escalation.fallbackRole}>{escalation.fallbackRole}</option>}
            {roles.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}</select></label>
      </div>
    </SectionFrame>
  )
}
