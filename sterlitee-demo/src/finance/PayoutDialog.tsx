import { useState } from 'react'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { inr } from '../data/util'
import { istDate } from '../../functions/src/crm/moneyLib'
import { cancelPayout, cleanReason, isPayable, previewPayout, recordPayout, requestPayout, type Row } from './commissionsClient'

const rupees = (paise: number) => inr(paise / 100)

type RequestProps = { partnerId: string; partnerName?: string; entries: Row[]; onClose: () => void; onDone: (message: string) => void }

/** Pick payable entries; open clawbacks are deducted from the total. TDS and GST are added by the server. */
export function PayoutRequestDialog({ partnerId, partnerName, entries, onClose, onDone }: RequestProps) {
  const payable = entries.filter(isPayable)
  const [picked, setPicked] = useState<string[]>(payable.map(entry => entry.id))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const preview = previewPayout(entries, picked)
  const toggle = (id: string) => setPicked(current => (current.includes(id) ? current.filter(item => item !== id) : [...current, id]))
  const submit = async () => {
    setBusy(true); setError('')
    const result = await requestPayout(partnerId, picked)
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    onDone(`Payout requested: net ${rupees(result.data.netPaise ?? 0)} after clawback, TDS and GST. It needs approval before it can be recorded.`)
  }
  return (
    <Dialog title={`Request payout: ${partnerName || partnerId}`} onClose={onClose} busy={busy} footer={requestClose => (
      <>
        <Button onClick={requestClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" busy={busy} disabled={!picked.length} onClick={submit}>Request payout</Button>
      </>
    )}>
      {error && <Banner tone="bad">{error}</Banner>}
      {payable.length === 0 ? <p>Nothing is payable for this partner yet.</p> : (
        <fieldset>
          <legend>Payable entries</legend>
          {payable.map(entry => (
            <label key={entry.id} className="in">
              <span><input type="checkbox" checked={picked.includes(entry.id)} onChange={() => toggle(entry.id)} /> {String(entry.bookingId ?? entry.id)}</span>
              <span className="num">{rupees(Number(entry.accruedPaise) || 0)}</span>
            </label>
          ))}
        </fieldset>
      )}
      <dl>
        <dt>Selected</dt><dd className="num">{rupees(preview.grossPaise)}</dd>
        <dt>Clawback deducted</dt><dd className="num">{rupees(preview.clawbackAppliedPaise)}</dd>
        <dt>Before TDS and GST</dt><dd className="num">{rupees(preview.netPaise)}</dd>
        {preview.clawbackCarriedPaise > 0 && <><dt>Clawback carried to the next payout</dt><dd className="num">{rupees(preview.clawbackCarriedPaise)}</dd></>}
      </dl>
    </Dialog>
  )
}

type RecordProps = { payout: Row; onClose: () => void; onDone: (message: string) => void }

/** Record the bank transfer of an approved payout. */
export function PayoutRecordDialog({ payout, onClose, onDone }: RecordProps) {
  const [paidOn, setPaidOn] = useState(istDate())
  const [mode, setMode] = useState('')
  const [reference, setReference] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    setBusy(true); setError('')
    const result = await recordPayout({ payoutId: payout.id, paidOn, mode: mode.trim(), reference: reference.trim() })
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    onDone('Payout recorded as paid.')
  }
  return (
    <Dialog title="Record payout" onClose={onClose} busy={busy} footer={requestClose => (
      <>
        <Button onClick={requestClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" busy={busy} disabled={!mode.trim() || !paidOn} onClick={submit}>Record payment</Button>
      </>
    )}>
      {error && <Banner tone="bad">{error}</Banner>}
      <p>Net to pay: <strong className="num">{rupees(Number(payout.netPaise) || 0)}</strong></p>
      <Field label="Paid on" required><input type="date" max={istDate()} value={paidOn} onChange={event => setPaidOn(event.target.value)} /></Field>
      <Field label="Mode" required><input value={mode} maxLength={40} onChange={event => setMode(event.target.value)} /></Field>
      <Field label="UTR or reference"><input value={reference} maxLength={100} onChange={event => setReference(event.target.value)} /></Field>
    </Dialog>
  )
}

type CancelProps = { payout: Row; onClose: () => void; onDone: (message: string) => void }

/** Cancelling releases the entries, so the reason is required. */
export function PayoutCancelDialog({ payout, onClose, onDone }: CancelProps) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    const clean = cleanReason(reason)
    if (!clean) { setError('Enter a reason'); return }
    setBusy(true); setError('')
    const result = await cancelPayout(payout.id, clean)
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    onDone('Payout cancelled. Its entries are payable again.')
  }
  return (
    <Dialog title="Cancel payout" onClose={onClose} busy={busy} footer={requestClose => (
      <>
        <Button onClick={requestClose} disabled={busy}>Keep payout</Button>
        <Button variant="danger" busy={busy} onClick={submit}>Cancel payout</Button>
      </>
    )}>
      <Field label="Reason" required error={error}><textarea rows={3} value={reason} onChange={event => setReason(event.target.value)} /></Field>
    </Dialog>
  )
}
