import { useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { canCreate } from '../auth/roles'
import { ScheduleModal } from '../crm/ScheduleModal'
import { fmtDate, inr } from '../data/util'
import { initials } from '../ui'
import { CommitInput } from '../crm/fields'
import { useCrm } from '../crm/context'
import { useCrmSettings } from '../crm/crmSettings'
import { fieldLabel, isFieldVisible, type FormModule } from '../crm/formSettings'
import { activeItems, type Lists } from '../../functions/src/crm/listsLib'
import { useRecordControls, type DetailField, type RecordConfig } from '../crm/recordConfig'
import { RecordStatusChip, RecordStatusSelect } from '../crm/RecordStatus'
import { CommButtons, ComposeModal, RecordComposer, RecordTimeline, RecordingPrompt, useRecordActivity } from '../crm/RecordWorkspace'

type Row = Record<string, any>
type RecordPageProps = { record: Row; config: RecordConfig; canAssign: boolean; execOptions: string[]; onBack: () => void; onBookVilla?: () => void }

function SelectField({ label, value, options, labels, disabled, onChange }: { label: string; value: string; options: readonly string[]; labels?: Record<string, string>; disabled: boolean; onChange: (value: string) => void }) {
  const list = options.includes(value) ? options : [value, ...options]
  return <label className="in"><span>{label}</span><select value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>{list.map(option => <option key={option} value={option}>{labels?.[option] ?? option}</option>)}</select></label>
}

// Detail fields whose choices are an admin-editable list.
const LIST_OF_FIELD: Record<string, keyof Pick<Lists, 'configs' | 'projects' | 'sources' | 'temperatures'>> = { config: 'configs', project: 'projects', source: 'sources', temperature: 'temperatures' }

export function RecordPage({ record, config, canAssign, execOptions, onBack, onBookVilla }: RecordPageProps) {
  const { notify, role, user, staffNames, schedule } = useCrm()
  const { lists, forms } = useCrmSettings()
  const formModule = config.module as FormModule
  const [scheduling, setScheduling] = useState(false)
  const canSchedule = config.module === 'leads' && (canCreate(role, 'tasks') || canCreate(role, 'visits'))
  // Phones start with Details collapsed so the timeline composer is reachable without scrolling.
  const [detailsOpen, setDetailsOpen] = useState(() => !(typeof matchMedia === 'function' && matchMedia('(max-width:600px)').matches))
  const controls = useRecordControls(config)
  const ctl = useRecordActivity(record, config)
  const edit = controls.canWrite
  const deal = config.module === 'deals'
  const title = String(record[config.titleKey])
  const patch = (changes: Row) => controls.patch(record.id, changes)
  const changeStatus = (statusId: string) => { void controls.changeStatus(record, statusId).then(() => ctl.reload()) }
  const renderField = (field: DetailField) => {
    if (field.kind === 'status') return <label key="status" className="in"><span>{config.statusLabel}</span><RecordStatusSelect config={config} value={record[config.statusKey]} disabled={!edit} onChange={changeStatus} /></label>
    if (field.kind === 'assignee') return canAssign ? <SelectField key="exec" label="Assigned to" value={String(record.exec)} options={execOptions} disabled={!edit} onChange={value => patch({ exec: value })} /> : null
    if (!isFieldVisible(forms, formModule, field.key)) return null
    const label = fieldLabel(forms, formModule, field.key, field.label)
    const value = record[field.key]
    if (field.kind === 'readonly') return value ? <label key={field.key} className="in"><span>{label}</span><div className="ro">{String(value)}</div></label> : null
    if (field.kind === 'select') {
      const items = LIST_OF_FIELD[field.key] ? lists[LIST_OF_FIELD[field.key]] : null
      return <SelectField key={field.key} label={label} value={String(value ?? '')} options={items ? activeItems(items).map(item => item.id) : field.options} labels={items ? Object.fromEntries(items.map(item => [item.id, item.label])) : undefined} disabled={!edit} onChange={next => patch({ [field.key]: next })} />
    }
    if (field.kind === 'date') return <CommitInput key={field.key + value} label={label} type="date" disabled={!edit} value={String(value ?? '')} onCommit={next => patch({ [field.key]: next })} />
    if (field.kind === 'number') return <CommitInput key={field.key + value} label={label} type="number" disabled={!edit} value={String(value ?? 0)} onCommit={next => { const amount = Number(next); if (Number.isFinite(amount) && amount > 0) patch({ [field.key]: amount }) }} />
    return <CommitInput key={field.key + value} label={label} maxLength={field.maxLength ?? 120} disabled={!edit} value={String(value ?? '')} onCommit={next => {
      const clean = next.trim()
      if (!clean && field.required) return
      const problem = field.validate?.(clean)
      if (problem) return notify(problem)
      patch({ [field.key]: clean })
    }} />
  }
  return (
    <>
      <div className="lead-head">
        <button className="btn" onClick={onBack}><ArrowLeft size={14} /><span className="back-l">Back to {config.plural.toLowerCase()}</span></button>
        <span className="av lg">{initials(title.replace(/[^A-Za-z0-9 ]/g, '') || 'S')}</span>
        <div className="lead-id"><div className="dr-t">{title}</div><small>{config.subtitle(record)}</small></div>
        <RecordStatusChip config={config} value={record[config.statusKey]} />
        {deal && canAssign && edit
          ? <label className="inline-sel"><span>Assigned to</span><select value={String(record.exec)} onChange={event => patch({ exec: event.target.value })}>{execOptions.map(option => <option key={option}>{option}</option>)}</select></label>
          : <span className="muted">Assigned to <b>{String(record.exec)}</b></span>}
        {deal && <span className="muted">Value <b>{inr(Number(record.value) || 0)}</b></span>}
        <div className="spacer" />
        <div className="lead-actions">
          {edit && <label className="inline-sel"><span>{config.statusLabel}</span><RecordStatusSelect config={config} value={record[config.statusKey]} onChange={changeStatus} /></label>}
          {onBookVilla && <button className="btn" onClick={onBookVilla}>Book a villa</button>}
          {canSchedule && <button className="btn" onClick={() => setScheduling(true)}>Schedule</button>}
          <CommButtons record={record} ctl={ctl} />
        </div>
      </div>
      <div className="lead-grid">
        <div className="lead-col">
          <details className="panel det" open={detailsOpen} onToggle={event => setDetailsOpen(event.currentTarget.open)}>
            <summary><h3>Details</h3></summary>
            {config.details.map(renderField)}
            <div className="fr"><label>Created</label><div>{record.created ? fmtDate(record.created) : '—'}</div></div>
          </details>
        </div>
        <div className="lead-col">
          <RecordingPrompt record={record} ctl={ctl} />
          <div className="panel"><h3>Timeline</h3><RecordComposer record={record} ctl={ctl} /><RecordTimeline record={record} ctl={ctl} /></div>
        </div>
      </div>
      {ctl.compose && <ComposeModal key={ctl.compose} record={record} ctl={ctl} />}
      {scheduling && <ScheduleModal lead={{ id: String(record.id), name: String(record.name), project: String(record.project ?? ''), exec: String(record.exec ?? '') }} staffNames={staffNames} lockExec={role.ownOnly ? user.name : undefined} onClose={() => setScheduling(false)} onSave={input => { setScheduling(false); schedule(input) }} />}
    </>
  )
}
