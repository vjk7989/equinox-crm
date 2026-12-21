import { useState } from 'react'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { fmtDate, inrExact } from '../data/util'
import { istDate } from '../../functions/src/crm/moneyLib'
import { cleanReason, paymentProblem, recordProblem, recordVendorPayment, requestVendorPayment, reverseVendorPayment, type PayableLine, type Row } from './financeClient'

const rupees = (paise: number) => inrExact(paise / 100)
const plain = (paise: number) => String(paise / 100)

/** Ask for a payment to one vendor. It waits for approval; paying is a separate step. */
export function VendorPaymentRequestDialog({ vendorName, vendorId, lines, onClose, onDone }: { vendorName: string; vendorId: string; lines: PayableLine[]; onClose: () => void; onDone: (message: string) => void }) {
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const problem = paymentProblem(lines, picked)
  const set = (id: string, amount: string) => setPicked({ ...picked, [id]: amount })
  const submit = async () => {
    setBusy(true); setError('')
    const result = await requestVendorPayment(vendorId, picked, note)
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    onDone(`Payment of ${rupees(result.data.amountPaise ?? 0)} requested. It needs approval before it can be recorded.`)
  }
  return (
    <Dialog title={`Request payment to ${vendorName}`} size="wide" onClose={onClose} busy={busy} footer={requestClose => (
      <>
        <Button onClick={requestClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" busy={busy} disabled={!!problem} onClick={submit}>Request payment</Button>
      </>
    )}>
      {error && <Banner tone="bad">{error}</Banner>}
      {lines.length === 0 && <p className="hr-muted">No bill of this vendor can be paid right now.</p>}
      {lines.map(line => (
        <Field key={line.bill.id} label={`${String(line.bill.number ?? line.bill.id)} · bill ${String(line.bill.vendorBillNo || '–')} · due ${fmtDate(String(line.bill.dueOn))} · owes ${rupees(line.availablePaise)}${line.heldPaise ? ` (${rupees(line.heldPaise)} already requested)` : ''}`}
          error={(picked[line.bill.id] ?? '').trim() !== '' ? paymentProblem([line], { [line.bill.id]: picked[line.bill.id] }) || undefined : undefined} hint="Amount to pay (₹), blank to skip">
          <input inputMode="decimal" value={picked[line.bill.id] ?? ''} onChange={event => set(line.bill.id, event.target.value)} />
        </Field>
      ))}
      {lines.length > 0 && <Button size="sm" onClick={() => setPicked(Object.fromEntries(lines.map(line => [line.bill.id, plain(line.availablePaise)])))}>Pay everything owed</Button>}
      <Field label="Note"><input value={note} maxLength={300} onChange={event => setNote(event.target.value)} /></Field>
      {lines.length > 0 && problem && Object.values(picked).some(value => value.trim() !== '') && <p className="hr-muted">{problem}</p>}
    </Dialog>
  )
}

/** Record the transfer of an approved payment, with its reference (UTR). */
export function VendorPaymentRecordDialog({ payment, vendorName, modes, bankAccounts, onClose, onDone }: { payment: Row; vendorName: string; modes: { id: string; label: string }[]; bankAccounts: { id: string; label: string }[]; onClose: () => void; onDone: (message: string) => void }) {
  const today = istDate()
  const [paidOn, setPaidOn] = useState(today)
  const [mode, setMode] = useState('')
  const [reference, setReference] = useState('')
  const [bankAccountId, setBankAccountId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const problem = recordProblem({ mode, reference, paidOn, today })
  const submit = async () => {
    setBusy(true); setError('')
    const result = await recordVendorPayment({ id: payment.id, mode, reference, paidOn, bankAccountId })
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    onDone(`Payment ${result.data.number ?? ''} recorded.`.replace('  ', ' '))
  }
  return (
    <Dialog title="Record payment" onClose={onClose} busy={busy} footer={requestClose => (
      <>
        <Button onClick={requestClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" busy={busy} disabled={!!problem} onClick={submit}>Record payment</Button>
      </>
    )}>
      {error && <Banner tone="bad">{error}</Banner>}
      <p>Pay <strong>{vendorName}</strong> <strong className="num">{rupees(Number(payment.amountPaise) || 0)}</strong>. This settles the bills in the request.</p>
      <Field label="Paid on" required><input type="date" max={today} value={paidOn} onChange={event => setPaidOn(event.target.value)} /></Field>
      <Field label="Mode" required>
        <select value={mode} onChange={event => setMode(event.target.value)}><option value="">Choose…</option>{modes.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
      </Field>
      <Field label="UTR or reference" required={mode !== 'Cash'}><input value={reference} maxLength={100} onChange={event => setReference(event.target.value)} /></Field>
      <Field label="Paid from bank account"><select value={bankAccountId} onChange={event => setBankAccountId(event.target.value)}><option value="">Not recorded</option>{bankAccounts.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></Field>
    </Dialog>
  )
}

/** Reversing puts the amount back on the bills, so a reason is required. */
export function VendorPaymentReverseDialog({ payment, onClose, onDone }: { payment: Row; onClose: () => void; onDone: (message: string) => void }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    const clean = cleanReason(reason)
    if (!clean) { setError('Enter a reason'); return }
    setBusy(true); setError('')
    const result = await reverseVendorPayment(payment.id, clean)
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    onDone('Payment reversed. The bills owe the amount again.')
  }
  return (
    <Dialog title="Reverse payment" onClose={onClose} busy={busy} footer={requestClose => (
      <>
        <Button onClick={requestClose} disabled={busy}>Keep payment</Button>
        <Button variant="danger" busy={busy} onClick={submit}>Reverse payment</Button>
      </>
    )}>
      {error && <Banner tone="bad">{error}</Banner>}
      <p>{String(payment.number ?? 'This payment')} of {rupees(Number(payment.amountPaise) || 0)} is reversed by a matching entry. The original stays on record.</p>
      <Field label="Reason" required><input value={reason} maxLength={500} onChange={event => setReason(event.target.value)} /></Field>
    </Dialog>
  )
}
