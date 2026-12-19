import { X } from 'lucide-react'
import { verdictText, type VerdictKind } from '../crm/metaCampaignsClient'

export type MetaConfirmProps = {
  title: string
  what: string
  before: string
  after: string
  moneyText: string
  verdict: VerdictKind
  busy: boolean
  // Overrides the button text when the change applies now.
  confirmLabel?: string
  onConfirm: () => void
  onCancel: () => void
}

// Second step of every change that touches Meta: shows what moves, what it costs and who has to approve.
export function MetaConfirm({ title, what, before, after, moneyText, verdict, busy, confirmLabel, onConfirm, onCancel }: MetaConfirmProps) {
  const blocked = verdict === 'admin-only'
  return (
    <div className="ov" onMouseDown={busy ? undefined : onCancel}>
      <div className="modal" role="dialog" aria-label={title} onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h">{title}<button className="ico" aria-label="Close" disabled={busy} onClick={onCancel}><X size={16} /></button></div>
        <div className="mo-b one">
          <p><b>{what}</b></p>
          <div className="tl-move">{before}<span>→</span>{after}</div>
          {moneyText && <p>{moneyText}</p>}
          <p className={blocked ? 'login-err' : 'muted'} role="status">{verdictText(verdict)}</p>
        </div>
        <div className="mo-f">
          <button className="btn" disabled={busy} onClick={onCancel}>Cancel</button>
          <button className="btn pri" disabled={busy || blocked} onClick={onConfirm}>{busy ? 'Working…' : verdict === 'approval' ? 'Send for approval' : confirmLabel ?? 'Confirm'}</button>
        </div>
      </div>
    </div>
  )
}
