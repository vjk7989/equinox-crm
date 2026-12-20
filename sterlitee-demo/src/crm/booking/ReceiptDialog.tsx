import { useState } from 'react'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Select } from '../../ui/Select'
import { activeItems } from '../../../functions/src/crm/listsLib'
import { istDate, toPaise } from '../../../functions/src/crm/moneyLib'
import { inrExact } from '../../data/util'
import { previewAllocation, recordReceipt, TDS_MODE, type PanelSettings, type Row } from '../receivablesClient'

export type ReceiptDialogProps = { booking: Row; payments: Row[]; settings: PanelSettings; onClose: () => void; onDone: (number: string) => void }

// Returns the field errors for a receipt form; empty means it can be sent.
export function receiptProblems(form: { amount: string; mode: string; reference: string; receivedOn: string }, today: string): Record<string, string> {
  const problems: Record<string, string> = {}
  try { if (toPaise(form.amount) <= 0) problems.amount = 'Amount must be more than 0' } catch (error) { problems.amount = error instanceof Error ? error.message : 'Amount is not valid' }
  if (!form.mode) problems.mode = 'Pick a mode'
  if (form.mode === TDS_MODE && !form.reference.trim()) problems.reference = 'Enter the challan number for TDS'
  if (!form.receivedOn) problems.receivedOn = 'Date is required'
  else if (form.receivedOn > today) problems.receivedOn = 'The date cannot be in the future'
  return problems
}

export function ReceiptDialog({ booking, payments, settings, onClose, onDone }: ReceiptDialogProps) {
  const today = istDate()
  const modes = activeItems(settings.lists.paymentModes)
  const [form, setForm] = useState({ amount: '', mode: modes[0]?.id ?? '', reference: '', receivedOn: today, opening: false })
  const [shown, setShown] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const problems = receiptProblems(form, today)
  const set = (patch: Partial<typeof form>) => setForm(current => ({ ...current, ...patch }))
  const preview = problems.amount ? null : previewAllocation(toPaise(form.amount), payments, settings.bookings)
  const isTds = form.mode === TDS_MODE

  const submit = async () => {
    setShown(true)
    if (Object.keys(problems).length) return
    setBusy(true)
    setError('')
    const result = await recordReceipt({ bookingId: String(booking.id), ...form, reference: form.reference.trim() })
    setBusy(false)
    if (result.ok) onDone(result.data.number)
    else setError(result.error)
  }
  const shownProblem = (key: string) => (shown ? problems[key] : undefined)

  return (
    <Dialog title="Record receipt" onClose={onClose} busy={busy}
      footer={requestClose => <><Button onClick={requestClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={submit}>Record receipt</Button></>}>
      {error && <Banner tone="bad">{error}</Banner>}
      <Field label="Amount (INR)" required error={shownProblem('amount')}><input inputMode="decimal" value={form.amount} onChange={event => set({ amount: event.target.value })} /></Field>
      <Select label="Mode" value={form.mode} onChange={mode => set({ mode })} options={modes.map(item => ({ value: item.id, label: item.label }))} />
      <Field label={isTds ? 'Challan number' : 'Reference'} required={isTds} hint={isTds ? 'Form 26QB challan the buyer paid the tax with' : undefined} error={shownProblem('reference')}>
        <input value={form.reference} onChange={event => set({ reference: event.target.value })} />
      </Field>
      <Field label="Received on" required error={shownProblem('receivedOn')}><input type="date" max={today} value={form.receivedOn} onChange={event => set({ receivedOn: event.target.value })} /></Field>
      <label><input type="checkbox" checked={form.opening} onChange={event => set({ opening: event.target.checked })} /> Opening balance (money received before this system; no letter is sent)</label>
      {preview && (
        <Banner tone="info">
          {preview.lines.length ? <>This settles: {preview.lines.map(line => `${line.label} ${inrExact(line.amountPaise / 100)}`).join(', ')}.</> : 'Nothing is due on this booking.'}
          {preview.advancePaise > 0 && <> {inrExact(preview.advancePaise / 100)} is kept as advance.</>}
        </Banner>
      )}
    </Dialog>
  )
}
