import { ArrowLeft } from 'lucide-react'
import * as D from '../data'
import { fmtDate } from '../data/util'
import { initials } from '../ui'
import { useCrm } from '../crm/context'
import { CommitInput } from '../crm/fields'
import { StatusChip, StatusSelect } from '../crm/StatusSelect'
import { CommButtons, ComposeModal, LeadComposer, LeadTimeline, RecordingPrompt, useLeadActivity } from '../crm/LeadWorkspace'

type Row = Record<string, any>
type LeadPageProps = { lead: Row; canAssign: boolean; execOptions: string[]; onBack: () => void }

function SelectField({ label, value, options, disabled, onChange }: { label: string; value: string; options: readonly string[]; disabled: boolean; onChange: (value: string) => void }) {
  const list = options.includes(value) ? options : [value, ...options]
  return <label className="in"><span>{label}</span><select value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>{list.map(option => <option key={option}>{option}</option>)}</select></label>
}

export function LeadPage({ lead, canAssign, execOptions, onBack }: LeadPageProps) {
  const crm = useCrm()
  const ctl = useLeadActivity(lead)
  const edit = crm.canWriteLeads
  const patch = (changes: Row) => crm.patchLead(lead.id, changes)
  const text = (key: string, label: string, maxLength = 120, required = false) => <CommitInput key={key + lead[key]} label={label} maxLength={maxLength} disabled={!edit} value={String(lead[key] ?? '')} onCommit={value => { const clean = value.trim(); if (clean || !required) patch({ [key]: clean }) }} />
  return (
    <>
      <div className="lead-head">
        <button className="btn" onClick={onBack}><ArrowLeft size={14} />Back to leads</button>
        <span className="av lg">{initials(String(lead.name).replace(/[^A-Za-z0-9 ]/g, '') || 'S')}</span>
        <div className="lead-id"><div className="dr-t">{String(lead.name)}</div><small>Lead · {lead.id}</small></div>
        <StatusChip value={lead.status} />
        {edit && <label className="inline-sel"><span>Status</span><StatusSelect value={lead.status} onChange={statusId => { void crm.changeLeadStatus(lead, statusId).then(() => ctl.reload()) }} /></label>}
        <span className="muted">Assigned to <b>{String(lead.exec)}</b></span>
        <div className="spacer" />
        <CommButtons lead={lead} ctl={ctl} />
      </div>
      <div className="lead-grid">
        <div className="lead-col">
          <div className="panel">
            <h3>Details</h3>
            {text('name', 'Name', 120, true)}
            {text('phone', 'Phone')}
            {text('email', 'Email')}
            <CommitInput key={'budget' + lead.budget} label="Budget (₹)" type="number" disabled={!edit} value={String(lead.budget ?? 0)} onCommit={value => { const budget = Number(value); if (Number.isFinite(budget) && budget > 0) patch({ budget }) }} />
            <SelectField label="Config" value={String(lead.config)} options={D.CONFIGS} disabled={!edit} onChange={value => patch({ config: value })} />
            <SelectField label="Project" value={String(lead.project)} options={D.PROJECTS} disabled={!edit} onChange={value => patch({ project: value })} />
            {text('city', 'City')}
            <SelectField label="Source" value={String(lead.source)} options={D.SOURCES} disabled={!edit} onChange={value => patch({ source: value })} />
            {canAssign && <SelectField label="Assigned to" value={String(lead.exec)} options={execOptions} disabled={!edit} onChange={value => patch({ exec: value })} />}
            <div className="fr"><label>Created</label><div>{lead.created ? fmtDate(lead.created) : '—'}</div></div>
          </div>
        </div>
        <div className="lead-col">
          <RecordingPrompt lead={lead} ctl={ctl} />
          <div className="panel"><h3>Add activity</h3><LeadComposer lead={lead} ctl={ctl} /></div>
          <div className="panel"><h3>Timeline</h3><LeadTimeline lead={lead} ctl={ctl} /></div>
        </div>
      </div>
      {ctl.compose && <ComposeModal key={ctl.compose} lead={lead} ctl={ctl} />}
    </>
  )
}
