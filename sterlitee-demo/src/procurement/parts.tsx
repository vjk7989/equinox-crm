import { useState } from 'react'
import { fmtDate } from '../data/util'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { historyLabel, personName, type History } from './procClient'

// A reason asked for before something is done. Required unless `optional`.
export function ReasonDialog({ title, note, action, danger = false, optional = false, onDone, onSubmit, onClose, onRefused }: {
  title: string; note?: string; action: string; danger?: boolean; optional?: boolean
  onSubmit: (reason: string) => Promise<string>; onDone: () => void; onClose: () => void; onRefused?: () => void
}) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!optional && !reason.trim()) return setError('Give a reason')
    setBusy(true)
    const problem = await onSubmit(reason.trim())
    setBusy(false)
    if (!problem) return onDone()
    setError(problem)
    onRefused?.()
  }
  return (
    <Dialog title={title} onClose={onClose} busy={busy} footer={close => <><Button onClick={close}>Back</Button><Button variant={danger ? 'danger' : 'primary'} busy={busy} onClick={submit}>{action}</Button></>}>
      {note && <p>{note}</p>}
      {error && <Banner tone="bad" refusal>{error}</Banner>}
      <Field label="Reason" required={!optional}><textarea rows={3} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></Field>
    </Dialog>
  )
}

// A later read that failed: the old rows stay, and this says they are old.
export const Behind = ({ list }: { list: { data: unknown; error: string; reload: () => void } }) => (list.data && list.error
  ? <Banner tone="bad" action={{ label: 'Try again', onClick: list.reload }}>{`Couldn't load the latest: ${list.error}`}</Banner> : null)

export const HistoryList = ({ history, names }: { history: History[]; names: Record<string, string> }) => (
  <ul className="proc-list">
    {history.map((entry, index) => (
      <li key={index}>
        <span>{historyLabel(entry.action)} by {personName(names, entry.by)}{entry.note ? `: ${entry.note}` : ''}</span>
        <small>{fmtDate(entry.at)}</small>
      </li>
    ))}
  </ul>
)
