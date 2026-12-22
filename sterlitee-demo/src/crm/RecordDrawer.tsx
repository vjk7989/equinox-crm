import { maskName, usePhoneMasked } from './mask'
import { AssigneeField, type Staff } from './staff'
import { useCrmSettings } from './crmSettings'
import { useRef, type ReactNode } from 'react'
import { Maximize2, Trash2, X } from 'lucide-react'
import { initials } from '../ui'
import { useDismiss } from '../ui/useDismiss'
import { recordHash, useRecordControls, type RecordConfig } from './recordConfig'
import { GreBadge } from './GreBadge'
import { RecordStatusSelect } from './RecordStatus'
import { CommButtons, ComposeModal, RecordComposer, RecordTimeline, RecordingPrompt, useRecordActivity } from './RecordWorkspace'

// The list row or card that opens a drawer handles its own click.
export const ROW_SELECTOR = 'tr[tabindex], .card'

type Row = Record<string, any>
type RecordDrawerProps = { record: Row; config: RecordConfig; manage: boolean; canAssign: boolean; staff: Staff[]; fields: ReactNode; onDelete?: () => void; onClose: () => void }

export function RecordDrawer({ record, config, manage, canAssign, staff, fields, onDelete, onClose }: RecordDrawerProps) {
  const panel = useRef<HTMLDivElement>(null)
  const dismiss = useDismiss(panel, onClose, { ignore: ROW_SELECTOR })
  const controls = useRecordControls(config)
  const { assignment } = useCrmSettings()
  const ctl = useRecordActivity(record, config)
  const title = maskName(usePhoneMasked(), record[config.titleKey])
  const changeStatus = (statusId: string) => { void controls.changeStatus(record, statusId).then(() => ctl.reload()) }
  return (
    <div className="drawer" ref={panel}>
      <div className="dr-h"><span className="av lg">{initials(title.replace(/[^A-Za-z0-9 ]/g, '') || 'S')}</span><div><div className="dr-t">{title}</div>{config.module === 'leads' && <GreBadge row={record} />}<small>{config.subtitle(record)}</small></div>
        <button className="ico" title="Open full page" aria-label="Open full page" onClick={() => { location.hash = recordHash(config.module, record.id) }}><Maximize2 size={15} /></button>
        <button className="ico solo" title="Close" aria-label="Close" onClick={dismiss}><X size={16} /></button></div>
      <div className="dr-comm"><CommButtons record={record} ctl={ctl} /></div>
      <div className="dr-b">
        <RecordingPrompt record={record} ctl={ctl} />
        {manage && <>
          <div className="sec">Manage</div>
          <label className="in"><span>{config.statusLabel}</span><RecordStatusSelect config={config} value={record[config.statusKey]} onChange={changeStatus} /></label>
          {canAssign && <AssigneeField record={record} staff={staff} askReason={config.module === 'leads'} assignment={assignment} onChange={changes => controls.patch(record.id, changes)} />}
          {onDelete && <button className="btn" onClick={onDelete}><Trash2 size={14} />{config.module === 'leads' ? 'Archive lead' : `Delete ${config.singular.toLowerCase()}`}</button>}
        </>}
        <div className="sec">Fields</div>
        {fields}
        <div className="sec">Timeline</div>
        <RecordComposer record={record} ctl={ctl} />
        <RecordTimeline record={record} ctl={ctl} />
      </div>
      {ctl.compose && <ComposeModal key={ctl.compose} record={record} ctl={ctl} />}
    </div>
  )
}
