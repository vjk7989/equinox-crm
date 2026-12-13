import { ArrowLeft } from 'lucide-react'
import { fmtDate, inr } from '../data/util'
import { initials } from '../ui'
import { CommitInput } from '../crm/fields'
import { useCrm } from '../crm/context'
import { useRecordControls, type DetailField, type RecordConfig } from '../crm/recordConfig'
import { RecordStatusChip, RecordStatusSelect } from '../crm/RecordStatus'
import { CommButtons, ComposeModal, RecordComposer, RecordTimeline, RecordingPrompt, useRecordActivity } from '../crm/RecordWorkspace'

type Row = Record<string, any>
type RecordPageProps = { record: Row; config: RecordConfig; canAssign: boolean; execOptions: string[]; onBack: () => void }

function SelectField({ label, value, options, disabled, onChange }: { label: string; value: string; options: readonly string[]; disabled: boolean; onChange: (value: string) => void }) {
  const list = options.includes(value) ? options : [value, ...options]
  return <label className="in"><span>{label}</span><select value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>{list.map(option => <option key={option}>{option}</option>)}</select></label>
}

export function RecordPage({ record, config, canAssign, execOptions, onBack }: RecordPageProps) {
  const { notify } = useCrm()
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
    const value = record[field.key]
    if (field.kind === 'readonly') return value ? <label key={field.key} className="in"><span>{field.label}</span><div className="ro">{String(value)}</div></label> : null
    if (field.kind === 'select') return <SelectField key={field.key} label={field.label} value={String(value)} options={field.options} disabled={!edit} onChange={next => patch({ [field.key]: next })} />
    if (field.kind === 'number') return <CommitInput key={field.key + value} label={field.label} type="number" disabled={!edit} value={String(value ?? 0)} onCommit={next => { const amount = Number(next); if (Number.isFinite(amount) && amount > 0) patch({ [field.key]: amount }) }} />
    return <CommitInput key={field.key + value} label={field.label} maxLength={field.maxLength ?? 120} disabled={!edit} value={String(value ?? '')} onCommit={next => {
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
        <button className="btn" onClick={onBack}><ArrowLeft size={14} />Back to {config.plural.toLowerCase()}</button>
        <span className="av lg">{initials(title.replace(/[^A-Za-z0-9 ]/g, '') || 'S')}</span>
        <div className="lead-id"><div className="dr-t">{title}</div><small>{config.subtitle(record)}</small></div>
        <RecordStatusChip config={config} value={record[config.statusKey]} />
        {edit && <label className="inline-sel"><span>{config.statusLabel}</span><RecordStatusSelect config={config} value={record[config.statusKey]} onChange={changeStatus} /></label>}
        {deal && canAssign && edit
          ? <label className="inline-sel"><span>Assigned to</span><select value={String(record.exec)} onChange={event => patch({ exec: event.target.value })}>{execOptions.map(option => <option key={option}>{option}</option>)}</select></label>
          : <span className="muted">Assigned to <b>{String(record.exec)}</b></span>}
        {deal && <span className="muted">Value <b>{inr(Number(record.value) || 0)}</b></span>}
        <div className="spacer" />
        <CommButtons record={record} ctl={ctl} />
      </div>
      <div className="lead-grid">
        <div className="lead-col">
          <div className="panel">
            <h3>Details</h3>
            {config.details.map(renderField)}
            <div className="fr"><label>Created</label><div>{record.created ? fmtDate(record.created) : '—'}</div></div>
          </div>
        </div>
        <div className="lead-col">
          <RecordingPrompt record={record} ctl={ctl} />
          <div className="panel"><h3>Timeline</h3><RecordComposer record={record} ctl={ctl} /><RecordTimeline record={record} ctl={ctl} /></div>
        </div>
      </div>
      {ctl.compose && <ComposeModal key={ctl.compose} record={record} ctl={ctl} />}
    </>
  )
}
