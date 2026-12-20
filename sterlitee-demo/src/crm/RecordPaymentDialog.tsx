import { useState } from 'react'
import { activeItems, labelOf, type ConfigItem } from '../../functions/src/crm/listsLib'
import { inrExact as inr, fmtDate } from '../data/util'
import { Dialog } from '../ui/Dialog'
import { Banner } from '../ui/Banner'
import { balanceOf, paymentProblem, MAX_REFERENCE, type PaymentInput } from './paymentRecord'
import { dateWindow } from './recordConfig'

type Row = Record<string, any>

// Two steps: enter what was received, then review it. Nothing is written until the review is confirmed.
export function RecordPaymentDialog({ row, modes, onConfirm, onClose }: { row: Row; modes: ConfigItem[]; onConfirm: (input: PaymentInput) => void; onClose: () => void }) {
  const choices = activeItems(modes)
  const today = dateWindow().min
  const balance = balanceOf(row)
  const [amount, setAmount] = useState(String(balance))
  const [mode, setMode] = useState(modes.some(item => item.id === row.mode) && choices.some(item => item.id === row.mode) ? String(row.mode) : choices[0]?.id ?? '')
  const [reference, setReference] = useState('')
  const [date, setDate] = useState(today)
  const [review, setReview] = useState(false)
  const [error, setError] = useState('')
  const input: PaymentInput = { amount: Number(amount), mode, reference, date }
  const next = () => { const problem = paymentProblem(row, input); setError(problem); if (!problem) setReview(true) }
  const left = balance - (Number.isFinite(input.amount) ? input.amount : 0)
  return (
    <Dialog title={review ? 'Review payment' : 'Record payment'} onClose={onClose} dirty={review || undefined}
      footer={requestClose => review
        ? <><button type="button" className="btn" onClick={() => setReview(false)}>Back</button><button type="button" className="btn pri" onClick={() => onConfirm({ ...input, reference: reference.trim() })}>Record {inr(input.amount)} received</button></>
        : <><button type="button" className="btn" onClick={requestClose}>Cancel</button><button type="button" className="btn pri" onClick={next}>Review</button></>}>
      {review ? <dl className="pay-review">
        <dt>Customer</dt><dd>{String(row.customer ?? '')}</dd>
        <dt>Booking</dt><dd>{String(row.booking ?? '')}</dd>
        <dt>Milestone</dt><dd>{String(row.milestone ?? '')}</dd>
        <dt>Amount received</dt><dd><b>{inr(input.amount)}</b></dd>
        <dt>Mode</dt><dd>{labelOf(modes, mode)}</dd>
        <dt>Reference</dt><dd>{reference.trim() || '—'}</dd>
        <dt>Date received</dt><dd>{fmtDate(`${date}T12:00:00+05:30`)}</dd>
        <dt>Balance after</dt><dd>{left > 0 ? `${inr(left)} stays due` : 'Fully paid'}</dd>
      </dl> : <>
        <div className="dlg-body">{String(row.customer ?? '')} · {String(row.milestone ?? '')} · balance due {inr(balance)}</div>
        <label className="in"><span>Amount received (₹)</span><input type="number" inputMode="decimal" min={1} max={balance} value={amount} onChange={event => { setAmount(event.target.value); setError('') }} /></label>
        <label className="in"><span>Payment mode</span><select value={mode} onChange={event => setMode(event.target.value)}>{choices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        <label className="in"><span>Reference no. (UTR or cheque no., optional)</span><input maxLength={MAX_REFERENCE} value={reference} onChange={event => setReference(event.target.value)} /></label>
        <label className="in"><span>Date received</span><input type="date" max={today} value={date} onChange={event => { setDate(event.target.value); setError('') }} /></label>
        {error && <Banner tone="bad">{error}</Banner>}
      </>}
    </Dialog>
  )
}
