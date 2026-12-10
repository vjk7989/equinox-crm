import type { ReactNode } from 'react'
import { Maximize2, Trash2, X } from 'lucide-react'
import { initials } from '../ui'
import { useCrm } from './context'
import { StatusSelect } from './StatusSelect'
import { CommButtons, ComposeModal, LeadComposer, LeadTimeline, RecordingPrompt, useLeadActivity } from './LeadWorkspace'

type Row = Record<string, any>
type LeadDrawerProps = { lead: Row; manage: boolean; canAssign: boolean; execOptions: string[]; fields: ReactNode; onDelete: () => void; onClose: () => void }

export const leadHash = (id: string) => '#/leads/' + encodeURIComponent(id)

export function LeadDrawer({ lead, manage, canAssign, execOptions, fields, onDelete, onClose }: LeadDrawerProps) {
  const crm = useCrm()
  const ctl = useLeadActivity(lead)
  const changeStatus = (statusId: string) => { void crm.changeLeadStatus(lead, statusId).then(() => ctl.reload()) }
  return (
    <div className="drawer">
      <div className="dr-h"><span className="av lg">{initials(String(lead.name).replace(/[^A-Za-z0-9 ]/g, '') || 'S')}</span><div><div className="dr-t">{String(lead.name)}</div><small>Lead · {lead.id}</small></div>
        <button className="ico" title="Open full page" onClick={() => { location.hash = leadHash(lead.id) }}><Maximize2 size={15} /></button>
        <button className="ico solo" title="Close" onClick={onClose}><X size={16} /></button></div>
      <div className="dr-comm"><CommButtons lead={lead} ctl={ctl} /></div>
      <div className="dr-b">
        <RecordingPrompt lead={lead} ctl={ctl} />
        {manage && <>
          <div className="sec">Manage</div>
          <label className="in"><span>Status</span><StatusSelect value={lead.status} onChange={changeStatus} /></label>
          {canAssign && <label className="in"><span>Assigned to</span><select value={lead.exec} onChange={event => crm.patchLead(lead.id, { exec: event.target.value })}>{execOptions.map(option => <option key={option}>{option}</option>)}</select></label>}
          <button className="btn" onClick={onDelete}><Trash2 size={14} />Delete lead</button>
        </>}
        <div className="sec">Fields</div>
        {fields}
        <div className="sec">Activity</div>
        <LeadComposer lead={lead} ctl={ctl} />
        <div className="sec">Timeline</div>
        <LeadTimeline lead={lead} ctl={ctl} />
      </div>
      {ctl.compose && <ComposeModal key={ctl.compose} lead={lead} ctl={ctl} />}
    </div>
  )
}
