import { Dialog } from '../ui/Dialog'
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
    <Dialog title={title} top dirty={false} busy={busy} onClose={onCancel} footer={<>
      <button className="btn" disabled={busy} onClick={onCancel}>Cancel</button>
      <button className="btn pri" disabled={busy || blocked} onClick={onConfirm}>{busy ? 'Working…' : verdict === 'approval' ? 'Send for approval' : confirmLabel ?? 'Confirm'}</button>
    </>}>
      <p><b>{what}</b></p>
      <div className="tl-move">{before}<span>→</span>{after}</div>
      {moneyText && <p>{moneyText}</p>}
      <p className={blocked ? 'login-err' : 'muted'} role="status">{verdictText(verdict)}</p>
    </Dialog>
  )
}
