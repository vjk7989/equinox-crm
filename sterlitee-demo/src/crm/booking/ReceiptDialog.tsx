import { useState } from 'react'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Segmented } from '../../ui/Segmented'
import { Select } from '../../ui/Select'
import { isLapsed } from '../../../functions/src/crm/demandLib'
import { activeItems } from '../../../functions/src/crm/listsLib'
import { istDate, toPaise } from '../../../functions/src/crm/moneyLib'
import type { Track } from '../../../functions/src/crm/receiptLib'
import { inrExact } from '../../data/util'
import { addCharge, advanceLeftOf, applyAdvance, balanceOf, chargeGross, manualPayload, previewAllocation, recordReceipt, targetsOf, taxContextOf, TDS_MODE, type PanelSettings, type Row } from '../receivablesClient'

export type TrackChoice = 'any' | Track
export const TRACK_OPTIONS: { id: TrackChoice; label: string }[] = [{ id: 'any', label: 'Any' }, { id: 'ats', label: 'ATS (land)' }, { id: 'atb', label: 'ATB (construction)' }]
const rupees = (paise: number) => inrExact(paise / 100)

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
  const [form, setForm] = useState({ amount: '', mode: modes[0]?.id ?? '', reference: '', receivedOn: today, opening: false, track: 'any' as TrackChoice, manual: {} as Record<string, string> })
  const [shown, setShown] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const problems = receiptProblems(form, today)
  const set = (patch: Partial<typeof form>) => setForm(current => ({ ...current, ...patch }))
  const track = form.track && form.track !== 'any' ? form.track : undefined
  const tax = taxContextOf(settings)
  const manual = targetsOf(form.manual)
  const preview = problems.amount ? null : previewAllocation(toPaise(form.amount), payments, settings.bookings, { track, targets: manual.targets, tax })
  const isTds = form.mode === TDS_MODE
  const payable = isLapsed(booking as Record<string, unknown>) ? [] : payments.filter(payment => payment.archived !== true && balanceOf(payment, tax) > 0 && (!track || payment.track === track))

  const submit = async () => {
    setShown(true)
    if (Object.keys(problems).length || Object.keys(manual.problems).length || preview?.error) return
    setBusy(true)
    setError('')
    const { amount, mode, receivedOn, opening } = form
    const result = await recordReceipt({
      bookingId: String(booking.id), amount, mode, reference: form.reference.trim(), receivedOn, opening,
      ...(track ? { track } : {}), ...(manual.targets.length ? { allocations: manualPayload(manual.targets) } : {}),
    })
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
      <Segmented label="Track" options={TRACK_OPTIONS} value={form.track ?? 'any'} onChange={choice => set({ track: choice, manual: {} })} />
      <Select label="Mode" value={form.mode} onChange={mode => set({ mode })} options={modes.map(item => ({ value: item.id, label: item.label }))} />
      <Field label={isTds ? 'Challan number' : 'Reference'} required={isTds} hint={isTds ? 'Form 26QB challan the buyer paid the tax with' : undefined} error={shownProblem('reference')}>
        <input value={form.reference} onChange={event => set({ reference: event.target.value })} />
      </Field>
      <Field label="Received on" required error={shownProblem('receivedOn')}><input type="date" max={today} value={form.receivedOn} onChange={event => set({ receivedOn: event.target.value })} /></Field>
      <label><input type="checkbox" checked={form.opening} onChange={event => set({ opening: event.target.checked })} /> Opening balance (money received before this system; no letter is sent)</label>
      {payable.length > 0 && (
        <fieldset>
          <legend>Pay specific rows (optional, amounts include GST)</legend>
          {payable.map(payment => (
            <Field key={payment.id} label={`${String(payment.milestone ?? payment.id)} (owes ${rupees(balanceOf(payment, tax))})`} error={shown ? manual.problems[payment.id] : undefined}>
              <input inputMode="decimal" value={form.manual?.[payment.id] ?? ''} onChange={event => set({ manual: { ...form.manual, [payment.id]: event.target.value } })} />
            </Field>
          ))}
        </fieldset>
      )}
      {preview?.error && <Banner tone="bad">{preview.error}</Banner>}
      {preview && !preview.error && (
        <Banner tone="info">
          {preview.lines.length ? <>This settles: {preview.lines.map(line => `${line.label} ${rupees(line.amountPaise)}`).join(', ')}.</> : 'Nothing is due on this booking.'}
          {preview.advancePaise > 0 && <> {rupees(preview.advancePaise)} is kept as advance.</>}
        </Banner>
      )}
      {preview?.gst && !form.opening && (
        <Banner tone="info">{gstSummary(preview.gst)}</Banner>
      )}
    </Dialog>
  )
}

export const gstSummary = (gst: { taxable: number; cgst: number; sgst: number; igst: number }) =>
  `GST in this receipt: taxable ${rupees(gst.taxable)}, CGST ${rupees(gst.cgst)}, SGST ${rupees(gst.sgst)}${gst.igst ? `, IGST ${rupees(gst.igst)}` : ''}.`

export type ChargeDialogProps = { booking: Row; settings: PanelSettings; onClose: () => void; onDone: () => void }

// An extra amount on the booking (registration, legal ...). The buyer pays it plus GST when its type is taxable.
export function ChargeDialog({ booking, settings, onClose, onDone }: ChargeDialogProps) {
  const today = istDate()
  const types = activeItems(settings.lists.chargeTypes)
  const [form, setForm] = useState({ chargeType: types[0]?.id ?? '', amount: '', dueOn: today, note: '', track: 'any' as TrackChoice })
  const [shown, setShown] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<typeof form>) => setForm(current => ({ ...current, ...patch }))
  const tax = taxContextOf(settings)
  let paise = 0
  let amountProblem = ''
  try { paise = toPaise(form.amount); if (paise <= 0) amountProblem = 'Amount must be more than 0' } catch (caught) { amountProblem = caught instanceof Error ? caught.message : 'Amount is not valid' }
  const problems: Record<string, string> = { ...(amountProblem ? { amount: amountProblem } : {}), ...(form.chargeType ? {} : { chargeType: 'Pick a charge type' }), ...(form.dueOn ? {} : { dueOn: 'Date is required' }) }
  const gross = amountProblem || !form.chargeType ? 0 : chargeGross(paise, form.chargeType, tax)

  const submit = async () => {
    setShown(true)
    if (Object.keys(problems).length) return
    setBusy(true)
    setError('')
    const result = await addCharge({ bookingId: String(booking.id), chargeType: form.chargeType, amount: form.amount, dueOn: form.dueOn, note: form.note.trim(), ...(form.track !== 'any' ? { track: form.track } : {}) })
    setBusy(false)
    if (result.ok) onDone()
    else setError(result.error)
  }
  const shownProblem = (key: string) => (shown ? problems[key] : undefined)

  return (
    <Dialog title="Add charge" onClose={onClose} busy={busy}
      footer={requestClose => <><Button onClick={requestClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={submit}>Add charge</Button></>}>
      {error && <Banner tone="bad">{error}</Banner>}
      <Select label="Charge type" value={form.chargeType} onChange={chargeType => set({ chargeType })} options={types.map(item => ({ value: item.id, label: item.label }))} />
      <Field label="Amount before GST (INR)" required error={shownProblem('amount')}><input inputMode="decimal" value={form.amount} onChange={event => set({ amount: event.target.value })} /></Field>
      <Segmented label="Track" options={TRACK_OPTIONS} value={form.track} onChange={track => set({ track })} />
      <Field label="Due on" required error={shownProblem('dueOn')}><input type="date" value={form.dueOn} onChange={event => set({ dueOn: event.target.value })} /></Field>
      <Field label="Note"><input value={form.note} maxLength={300} onChange={event => set({ note: event.target.value })} /></Field>
      {gross > 0 && <Banner tone="info">The buyer pays {rupees(gross)}{gross > paise ? ` (${rupees(paise)} + GST ${rupees(gross - paise)})` : ' (no GST on this charge)'}.</Banner>}
    </Dialog>
  )
}

export type ApplyAdvanceDialogProps = { receipt: Row; payments: Row[]; settings: PanelSettings; onClose: () => void; onDone: (appliedPaise: number) => void }

// Moves money a receipt holds as advance onto the open rows. Blank amount means all that is left.
export function ApplyAdvanceDialog({ receipt, payments, settings, onClose, onDone }: ApplyAdvanceDialogProps) {
  const left = advanceLeftOf(receipt)
  const [amount, setAmount] = useState('')
  const [shown, setShown] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  let wanted = left
  let problem = ''
  if (amount.trim()) {
    try { wanted = toPaise(amount); if (wanted <= 0) problem = 'Amount must be more than 0'; else if (wanted > left) problem = `At most ${rupees(left)} is left` } catch (caught) { problem = caught instanceof Error ? caught.message : 'Amount is not valid' }
  }
  const track = receipt.track === 'ats' || receipt.track === 'atb' ? receipt.track : undefined
  const preview = problem ? null : previewAllocation(wanted, payments, settings.bookings, { track, tax: taxContextOf(settings) })

  const submit = async () => {
    setShown(true)
    if (problem) return
    setBusy(true)
    setError('')
    const result = await applyAdvance({ receiptId: receipt.id, ...(amount.trim() ? { amount } : {}) })
    setBusy(false)
    if (result.ok) onDone(result.data.appliedPaise)
    else setError(result.error)
  }

  return (
    <Dialog title={`Apply advance from ${String(receipt.number ?? 'receipt')}`} onClose={onClose} busy={busy}
      footer={requestClose => <><Button onClick={requestClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={submit}>Apply advance</Button></>}>
      {error && <Banner tone="bad">{error}</Banner>}
      <Banner tone="info">{rupees(left)} is held as advance on this receipt.</Banner>
      <Field label="Amount to apply (INR)" hint="Leave blank to apply all of it" error={shown ? problem || undefined : undefined}><input inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></Field>
      {preview && (
        <Banner tone="info">
          {preview.lines.length ? <>This settles: {preview.lines.map(line => `${line.label} ${rupees(line.amountPaise)}`).join(', ')}.</> : 'No open row to apply it to.'}
          {preview.advancePaise > 0 && <> {rupees(preview.advancePaise)} stays as advance.</>}
        </Banner>
      )}
      {preview?.gst && <Banner tone="info">{gstSummary(preview.gst)}</Banner>}
    </Dialog>
  )
}
