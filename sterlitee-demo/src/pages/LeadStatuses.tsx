import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Tags, Trash2, X } from 'lucide-react'
import * as D from '../data'
import { TopBar, Chip } from '../ui'
import { ConfirmDialog } from '../ui/Dialog'
import { useCrm } from '../crm/context'
import { useCrmSettings } from '../crm/crmSettings'
import { activeItems } from '../../functions/src/crm/listsLib'
import { StatusSelect } from '../crm/StatusSelect'
import type { Template } from '../crm/templates'
import { FOLLOW_UP_KINDS, MAX_FOLLOW_UP_HOURS, MIN_FOLLOW_UP_HOURS, addGroup, addStatus, newStatusId, moveStatus, moveStatusToGroup, MAX_STATUS_LABEL, removeGroup, removeStatus, renameGroup, resolveStatus, STATUS_COLORS, updateStageRule, updateStatus, validateGroupName, validateStatusLabel, type LeadSettingsDoc, type LeadStatus } from '../crm/leadStatuses'
import { Dialog } from '../ui/Dialog'

type Row = Record<string, any>
type LeadStatusesProps = { leads: Row[]; onChange: (mutation: (doc: LeadSettingsDoc) => LeadSettingsDoc) => void; onReassign: (fromId: string, toId: string) => void }

function InlineText({ value, label, disabled, validate, onCommit }: { value: string; label: string; disabled: boolean; validate: (value: string) => string; onCommit: (value: string) => void }) {
  const [draft, setDraft] = useState(value)
  const [error, setError] = useState('')
  const commit = () => {
    if (draft.trim() === value) return setError('')
    const problem = validate(draft)
    setError(problem)
    if (problem) return
    onCommit(draft.trim())
  }
  return (
    <span className="inline-edit">
      <input aria-label={label} value={draft} maxLength={MAX_STATUS_LABEL} disabled={disabled} onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
      {error && <em className="err">{error}</em>}
    </span>
  )
}

const templateOptionLabel = (template: Template) => (template.api?.enabled ? template.name : `${template.name} (API off)`)

// Status and stage triggers are the same data the template editor shows under API & triggers.
function TemplateApiHint({ templateId }: { templateId: string }) {
  const { templates } = useCrm()
  const template = templates.find(item => item.id === templateId)
  if (!template) return null
  return <small className="muted api-hint">{template.api?.enabled ? <>API template <span className="mono">{template.api.name}</span> · {template.api.language}</> : 'API is off for this template, nothing will be sent'} · <a href="#/templates">Edit in Templates</a></small>
}

function DeleteModal({ status, count, onClose, onConfirm }: { status: LeadStatus; count: number; onClose: () => void; onConfirm: (targetId: string) => void }) {
  const { groups } = useCrm()
  const first = groups.flatMap(group => group.statuses).find(item => item.id !== status.id)
  const [target, setTarget] = useState(first?.id ?? '')
  return (
    <Dialog title="Delete status" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!target} onClick={() => onConfirm(target)}>Move leads and delete</button></>}>
          <p>{count} {count === 1 ? 'lead uses' : 'leads use'} "{status.label}" ({status.group}), so it cannot be deleted yet.</p>
          <label className="in"><span>Move those leads to</span><StatusSelect value={target} exclude={status.id} onChange={setTarget} /></label>
        </Dialog>
  )
}

type StatusRowProps = { status: LeadStatus; index: number; size: number; count: number; canEdit: boolean; groupNames: string[]; total: number; onChange: LeadStatusesProps['onChange']; onDelete: (status: LeadStatus) => void }

function StatusRow({ status, index, size, count, canEdit, groupNames, total, onChange, onDelete }: StatusRowProps) {
  const { statuses, templates } = useCrm()
  const whatsapp = templates.filter(template => template.channel === 'whatsapp')
  const change = (changes: Partial<Omit<LeadStatus, 'id'>>) => onChange(doc => updateStatus(doc, status.id, changes))
  const otherGroups = groupNames.filter(name => name !== status.group && !validateStatusLabel(status.label, name, statuses, status.id))
  return (
    <div className="st-row">
      <div className="st-main">
        <Chip v={status.label} color={status.color} />
        <InlineText key={status.label + status.group} label={`Rename ${status.label}`} value={status.label} disabled={!canEdit} validate={value => validateStatusLabel(value, status.group, statuses, status.id)} onCommit={value => change({ label: value })} />
        <span className="st-count muted">{count} {count === 1 ? 'lead' : 'leads'}</span>
        <span className="st-acts">
          <button className="ico solo" title="Move up" aria-label="Move up" disabled={!canEdit || index === 0} onClick={() => onChange(doc => moveStatus(doc, status.id, -1))}><ArrowUp size={14} /></button>
          <button className="ico solo" title="Move down" aria-label="Move down" disabled={!canEdit || index === size - 1} onClick={() => onChange(doc => moveStatus(doc, status.id, 1))}><ArrowDown size={14} /></button>
          <select className="mini" aria-label={`Move ${status.label} to group`} disabled={!canEdit || !otherGroups.length} value="" onChange={event => event.target.value && onChange(doc => moveStatusToGroup(doc, status.id, event.target.value))}><option value="">Move to…</option>{otherGroups.map(name => <option key={name}>{name}</option>)}</select>
          <button className="ico solo" title={total <= 1 ? 'At least one status is required' : 'Delete status'} aria-label="Delete status" disabled={!canEdit || total <= 1} onClick={() => onDelete(status)}><Trash2 size={14} /></button>
        </span>
      </div>
      <div className="st-opts">
        <span className="swatches" role="group" aria-label="Color">{STATUS_COLORS.map(color => <button key={color} type="button" className={'swatch c-' + color + (status.color === color ? ' on' : '')} title={color} aria-pressed={status.color === color} disabled={!canEdit} onClick={() => change({ color })} />)}</span>
        <label className="chk-inline"><input type="checkbox" aria-label={`Requires call recording for ${status.label} (${status.group})`} disabled={!canEdit} checked={Boolean(status.requiresRecording)} onChange={event => change({ requiresRecording: event.target.checked })} />Requires call recording</label>
        <label className="chk-inline"><input type="checkbox" aria-label={`Auto-send template for ${status.label} (${status.group})`} disabled={!canEdit || !whatsapp.length} checked={Boolean(status.autoTemplateId)} onChange={event => change({ autoTemplateId: event.target.checked ? whatsapp[0]?.id : undefined })} />Auto-send template</label>
        {status.autoTemplateId && <select className="mini" aria-label={`Template to send for ${status.label} (${status.group})`} disabled={!canEdit} value={status.autoTemplateId} onChange={event => change({ autoTemplateId: event.target.value })}>{!whatsapp.some(template => template.id === status.autoTemplateId) && <option value={status.autoTemplateId}>Missing template</option>}{whatsapp.map(template => <option key={template.id} value={template.id}>{templateOptionLabel(template)}</option>)}</select>}
        {status.autoTemplateId && <TemplateApiHint templateId={status.autoTemplateId} />}
        <label className="chk-inline"><input type="checkbox" disabled={!canEdit} checked={Boolean(status.isFinal)} onChange={event => change({ isFinal: event.target.checked })} />Final status</label>
        <label className="chk-inline"><input type="checkbox" aria-label={`Ask for a loss reason for ${status.label} (${status.group})`} disabled={!canEdit} checked={Boolean(status.needsLossReason)} onChange={event => change({ needsLossReason: event.target.checked })} />Ask for a loss reason</label>
        <label className="chk-inline"><input type="checkbox" aria-label={`Reactivation list for ${status.label} (${status.group})`} disabled={!canEdit} checked={Boolean(status.reactivatable)} onChange={event => change({ reactivatable: event.target.checked })} />Show in Reactivation</label>
        {!status.isFinal && <label className="chk-inline">Booking chance <input className="mini" type="number" min={0} max={100} aria-label={`Booking probability for ${status.label} (${status.group})`} disabled={!canEdit} value={status.probability ?? ''} onChange={event => change({ probability: event.target.value === '' ? undefined : Number(event.target.value) })} /> %</label>}
        {!status.isFinal && <label className="chk-inline">Books in <select className="mini" aria-label={`Booking month for ${status.label} (${status.group})`} disabled={!canEdit} value={status.bookInMonths ?? 1} onChange={event => change({ bookInMonths: Number(event.target.value) })}><option value={0}>this month</option><option value={1}>next month</option><option value={2}>in 2 months</option></select></label>}
        <label className="chk-inline"><input type="checkbox" disabled={!canEdit} checked={Boolean(status.dealDriven)} onChange={event => change({ dealDriven: event.target.checked })} />Deal-driven (set by deals, not by hand)</label>
        <label className="chk-inline"><input type="checkbox" disabled={!canEdit} checked={Boolean(status.schedulesVisit)} onChange={event => change({ schedulesVisit: event.target.checked })} />Ask to schedule a site visit when a lead moves here</label>
        <label className="chk-inline"><input type="checkbox" aria-label={`Create follow-up for ${status.label} (${status.group})`} disabled={!canEdit} checked={Boolean(status.followUp)} onChange={event => change({ followUp: event.target.checked ? { kind: 'call', dueInHours: 24 } : undefined })} />Create follow-up</label>
        {status.followUp && <>
          <select className="mini" aria-label={`Follow-up kind for ${status.label} (${status.group})`} disabled={!canEdit} value={status.followUp.kind} onChange={event => change({ followUp: { ...status.followUp!, kind: event.target.value as 'call' | 'task' } })}>{FOLLOW_UP_KINDS.map(kind => <option key={kind} value={kind}>{kind === 'call' ? 'Call' : 'Task'}</option>)}</select>
          <input className="mini" type="number" min={MIN_FOLLOW_UP_HOURS} max={MAX_FOLLOW_UP_HOURS} aria-label={`Follow-up due in hours for ${status.label} (${status.group})`} disabled={!canEdit} value={status.followUp.dueInHours} onChange={event => change({ followUp: { ...status.followUp!, dueInHours: Math.min(MAX_FOLLOW_UP_HOURS, Math.max(MIN_FOLLOW_UP_HOURS, Math.round(Number(event.target.value)) || MIN_FOLLOW_UP_HOURS)) } })} /> hours
        </>}
      </div>
    </div>
  )
}

function StageRow({ stage, label, color, canEdit, onChange }: { stage: string; label: string; color?: string; canEdit: boolean; onChange: LeadStatusesProps['onChange'] }) {
  const { templates, dealStageRules } = useCrm()
  const whatsapp = templates.filter(template => template.channel === 'whatsapp')
  const rule = dealStageRules[stage] ?? {}
  const change = (changes: { requiresRecording?: boolean; autoTemplateId?: string }) => onChange(doc => updateStageRule(doc, stage, changes))
  const missingTemplate = Boolean(rule.autoTemplateId) && !whatsapp.some(template => template.id === rule.autoTemplateId)
  return (
    <div className="st-row">
      <div className="st-main"><Chip v={label} color={color} /></div>
      <div className="st-opts">
        <label className="chk-inline"><input type="checkbox" aria-label={`Requires call recording for ${stage}`} disabled={!canEdit} checked={Boolean(rule.requiresRecording)} onChange={event => change({ requiresRecording: event.target.checked })} />Requires call recording</label>
        <label className="chk-inline"><input type="checkbox" aria-label={`Auto-send template for ${stage}`} disabled={!canEdit || (!whatsapp.length && !rule.autoTemplateId)} checked={Boolean(rule.autoTemplateId)} onChange={event => change({ autoTemplateId: event.target.checked ? whatsapp[0]?.id : undefined })} />Auto-send template</label>
        {rule.autoTemplateId && <select className="mini" aria-label={`Template to send for ${stage}`} disabled={!canEdit} value={rule.autoTemplateId} onChange={event => change({ autoTemplateId: event.target.value })}>{missingTemplate && <option value={rule.autoTemplateId}>Template missing</option>}{whatsapp.map(template => <option key={template.id} value={template.id}>{templateOptionLabel(template)}</option>)}</select>}
        {rule.autoTemplateId && <TemplateApiHint templateId={rule.autoTemplateId} />}
      </div>
    </div>
  )
}

function AddStatus({ group, onChange }: { group: string; onChange: LeadStatusesProps['onChange'] }) {
  const { statuses } = useCrm()
  const [label, setLabel] = useState('')
  const [error, setError] = useState('')
  const add = () => {
    const problem = validateStatusLabel(label, group, statuses)
    setError(problem)
    if (problem) return
    const id = newStatusId()
    onChange(doc => addStatus(doc, label, group, id))
    setLabel('')
  }
  return (
    <div className="add-row">
      <input placeholder="New status label" aria-label={`New status in ${group}`} maxLength={MAX_STATUS_LABEL} value={label} onChange={event => setLabel(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') add() }} />
      <button className="btn" onClick={add}><Plus size={14} />Add status</button>
      {error && <em className="err">{error}</em>}
    </div>
  )
}

export function LeadStatuses({ leads, onChange, onReassign }: LeadStatusesProps) {
  const { groups, statuses, role } = useCrm()
  const stages = activeItems(useCrmSettings().lists.dealStages)
  // Same list the security rules check.
  const statusRoles = useCrmSettings().security.settingsRoles.leadStatuses
  const canEdit = role.id === 'admin' || statusRoles.includes(role.id)
  const [newGroup, setNewGroup] = useState('')
  const [groupError, setGroupError] = useState('')
  const [deleting, setDeleting] = useState<LeadStatus | null>(null)
  const [removing, setRemoving] = useState<LeadStatus | null>(null)
  const counts = useMemo(() => {
    const result = new Map<string, number>()
    for (const lead of leads) {
      const id = resolveStatus(lead.status, statuses).id
      result.set(id, (result.get(id) ?? 0) + 1)
    }
    return result
  }, [leads, statuses])
  const names = groups.map(group => group.name)
  const requestDelete = (status: LeadStatus) => {
    if ((counts.get(status.id) ?? 0) > 0) return setDeleting(status)
    setRemoving(status)
  }
  const createGroup = () => {
    const problem = validateGroupName(newGroup, names)
    setGroupError(problem)
    if (problem) return
    onChange(doc => addGroup(doc, newGroup))
    setNewGroup('')
  }
  return (
    <>
      <TopBar title="Statuses & stages" icon={<Tags size={16} />}><span className="count">{statuses.length}</span></TopBar>
      <div className="pad">
        {!canEdit && <p className="muted">You can view the lead statuses and deal stages but not change them.</p>}
        {canEdit && <div className="add-row group-add">
          <input placeholder="New group name" aria-label="New group name" maxLength={MAX_STATUS_LABEL} value={newGroup} onChange={event => setNewGroup(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') createGroup() }} />
          <button className="btn" onClick={createGroup}><Plus size={14} />Add group</button>
          {groupError && <em className="err">{groupError}</em>}
        </div>}
        {groups.map(group => (
          <div className="panel" key={group.name}>
            <div className="ph">
              <InlineText key={group.name} label={`Rename group ${group.name}`} value={group.name} disabled={!canEdit} validate={value => validateGroupName(value, names, group.name)} onCommit={value => onChange(doc => renameGroup(doc, group.name, value))} />
              <span className="acts"><span className="count">{group.statuses.length}</span>{canEdit && !group.statuses.length && <button className="ico solo" title="Delete empty group" aria-label="Delete empty group" onClick={() => onChange(doc => removeGroup(doc, group.name))}><Trash2 size={14} /></button>}</span>
            </div>
            {group.statuses.map((status, index) => <StatusRow key={status.id} status={status} index={index} size={group.statuses.length} count={counts.get(status.id) ?? 0} canEdit={canEdit} groupNames={names} total={statuses.length} onChange={onChange} onDelete={requestDelete} />)}
            {!group.statuses.length && <div className="muted">No statuses in this group.</div>}
            {canEdit && <AddStatus group={group.name} onChange={onChange} />}
          </div>
        ))}
        <div className="panel">
          <div className="ph"><span>Deal stages</span><span className="acts"><span className="count">{stages.length}</span></span></div>
          {stages.map(stage => <StageRow key={stage.id} stage={stage.id} label={stage.label} color={stage.color} canEdit={canEdit} onChange={onChange} />)}
        </div>
      </div>
      {removing && <ConfirmDialog title={`Delete status "${removing.label}"?`} body="No leads use it." confirmLabel="Delete status" destructive onCancel={() => setRemoving(null)} onConfirm={() => { const id = removing.id; setRemoving(null); onChange(doc => removeStatus(doc, id)) }} />}
      {deleting && <DeleteModal status={deleting} count={counts.get(deleting.id) ?? 0} onClose={() => setDeleting(null)} onConfirm={targetId => { onReassign(deleting.id, targetId); onChange(doc => removeStatus(doc, deleting.id)); setDeleting(null) }} />}
    </>
  )
}
