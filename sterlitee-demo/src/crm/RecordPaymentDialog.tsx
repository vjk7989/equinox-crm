import { taxContext } from '../../functions/src/crm/taxSnapshot'
import { useRef, useState } from 'react'
import { activeItems, labelOf, paymentName, type ConfigItem } from '../../functions/src/crm/listsLib'
import { useCrmSettings } from './crmSettings'
import { inrExact as inr, fmtDate } from '../data/util'
import { Dialog } from '../ui/Dialog'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { balanceOf, paymentProblem, submitReceipt, MAX_REFERENCE, TDS_MODE, type PaymentInput } from './paymentRecord'
import { dateWindow } from './recordConfig'

type Row = Record<string, any>

// Two steps: enter what was received, then review it. Nothing is sent until the review is confirmed; the server then issues the receipt.
export function RecordPaymentDialog({ row, modes, onRecorded, onClose }: { row: Row; modes: ConfigItem[]; onRecorded: (input: PaymentInput, receiptNumber: string) => void; onClose: () => void }) {
  const choices = activeItems(modes)
  const settings = useCrmSettings()
  const name = paymentName(row, settings.lists.chargeTypes)
  const tax = taxContext(settings)
  const today = dateWindow().min
  const balance = balanceOf(row, tax)
  const [amount, setAmount] = useState(String(balance))
  const [mode, setMode] = useState(modes.some(item => item.id === row.mode) && choices.some(item => item.id === row.mode) ? String(row.mode) : choices[0]?.id ?? '')
  const [reference, setReference] = useState('')
  const [date, setDate] = useState(today)
  const [review, setReview] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const input: PaymentInput = { amount: Number(amount), mode, reference, date }
  const next = () => { const problem = paymentProblem(row, input, undefined, tax); setError(problem); if (!problem) setReview(true) }
  const submit = async () => {
    if (inFlight.current) return
    inFlight.current = true
    const final = { ...input, reference: reference.trim() }
    setBusy(true)
    setError('')
    try {
      const { number } = await submitReceipt(row, final)
      onRecorded(final, number)
    } catch (caught) {
      setError(caught instanceof Error && caught.message ? caught.message : 'The receipt could not be recorded. Try again.')
      inFlight.current = false
      setBusy(false)
    }
  }
  const left = balance - (Number.isFinite(input.amount) ? input.amount : 0)
  return (
    <Dialog title={review ? 'Review payment' : 'Record payment'} onClose={onClose} busy={busy} dirty={review || undefined}
      footer={requestClose => review
        ? <><Button disabled={busy} onClick={() => setReview(false)}>Back</Button><Button variant="primary" busy={busy} busyLabel="Recording…" onClick={() => void submit()}>Record {inr(input.amount)} received</Button></>
        : <><Button onClick={requestClose}>Cancel</Button><Button variant="primary" onClick={next}>Review</Button></>}>
      {review ? <><dl className="pay-review">
        <dt>Customer</dt><dd>{String(row.customer ?? '')}</dd>
        <dt>Booking</dt><dd>{String(row.booking ?? '')}</dd>
        <dt>Milestone</dt><dd>{name}</dd>
        <dt>Amount received</dt><dd><b>{inr(input.amount)}</b></dd>
        <dt>Mode</dt><dd>{labelOf(modes, mode)}</dd>
        <dt>Reference</dt><dd>{reference.trim() || '—'}</dd>
        <dt>Date received</dt><dd>{fmtDate(`${date}T12:00:00+05:30`)}</dd>
        <dt>Balance after</dt><dd>{left > 0 ? `${inr(left)} stays due` : 'Fully paid'}</dd>
      </dl>{error && <Banner tone="bad">{error}</Banner>}</> : <>
        <div className="dlg-body">{String(row.customer ?? '')} · {name} · balance due {inr(balance)}, including GST</div>
        <label className="in"><span>Amount received (₹)</span><input type="number" inputMode="decimal" min={1} max={balance} value={amount} onChange={event => { setAmount(event.target.value); setError('') }} /></label>
        <label className="in"><span>Payment mode</span><select value={mode} onChange={event => setMode(event.target.value)}>{choices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        <label className="in"><span>Reference no. (UTR or cheque no., optional)</span><input maxLength={MAX_REFERENCE} value={reference} onChange={event => setReference(event.target.value)} /></label>
        <label className="in"><span>Date received</span><input type="date" max={today} value={date} onChange={event => { setDate(event.target.value); setError('') }} /></label>
        {mode === TDS_MODE && <Banner tone="info">Buyer TDS (26QB): enter the challan number as the reference.</Banner>}
        {error && <Banner tone="bad">{error}</Banner>}
      </>}
    </Dialog>
  )
}
