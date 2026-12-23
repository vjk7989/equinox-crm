import { useState } from 'react'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { inrExact } from '../data/util'
import { istDate } from '../../functions/src/crm/moneyLib'
import { billPreview, blankBill, cancelBill, cleanReason, createBill, villasOf, type BillDraft, type FinanceContext, type Row } from './financeClient'

const rupees = (paise: number) => inrExact(paise / 100)

// What to say once a bill is saved. A warning is worded as it is for an agency claim's bill, and stays.
export function billSaved({ number, status, holdReason, warning }: { number: string; status: string; holdReason?: string; warning?: string }) {
  const note = !warning ? '' : holdReason ? ` It is on hold and cannot be paid: ${holdReason}.` : ` Check it: ${warning}.`
  return { message: `Bill ${number} recorded.${status === 'pending-approval' ? ' It is over budget and waits for approval.' : ''}${note}`, stays: !!warning }
}

// The server's note on a bill with the same vendor, date and total as another. It only warns.
export const DuplicateMark = ({ bill }: { bill: Row }) => (bill.duplicateNote
  ? <span className="pay-dup"><Badge tone="warn">Possible duplicate</Badge><small className="muted">{String(bill.duplicateNote)}</small></span>
  : null)

type Props = {
  settings: FinanceContext
  vendors: Row[]
  bills: Row[]
  budgets: Row[]
  units: Row[]
  projects: { id: string; label: string }[]
  departments: { id: string; label: string }[]
  heads: { id: string; label: string }[]
  tdsSections: { id: string; label: string }[]
  onClose: () => void
  // `stays`: the message must be read, so it is not left to a toast.
  onDone: (message: string, stays: boolean) => void
}

export function BillDialog({ settings, vendors, bills, budgets, units, projects, departments, heads, tdsSections, onClose, onDone }: Props) {
  const today = istDate()
  const [draft, setDraft] = useState<BillDraft>(blankBill(today))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (change: Partial<BillDraft>) => setDraft({ ...draft, ...change })
  const activeVendors = vendors.filter(vendor => vendor.archived !== true)
  const preview = billPreview(draft, { today, settings, vendors, bills, budgets })
  const { bill, budget } = preview
  const mode = settings.finance.budget.overBudget
  const blocked = budget?.result === 'block'
  const submit = async () => {
    setBusy(true); setError('')
    const result = await createBill(draft)
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    const saved = billSaved(result.data)
    onDone(saved.message, saved.stays)
  }
  return (
    <Dialog title="Record a bill or expense" size="wide" onClose={onClose} busy={busy} footer={requestClose => (
      <>
        <Button onClick={requestClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" busy={busy} disabled={!bill || preview.duplicate || blocked} onClick={submit}>Record bill</Button>
      </>
    )}>
      {error && <Banner tone="bad">{error}</Banner>}
      <Field label="Type" required>
        <select value={draft.kind} onChange={event => set({ kind: event.target.value as BillDraft['kind'] })}><option value="bill">Vendor bill</option><option value="expense">Expense (no bill number)</option></select>
      </Field>
      <Field label="Vendor" required hint={draft.kind === 'expense' ? 'An expense is still paid to someone, so it needs a vendor' : undefined} error={!draft.vendorId && (draft.taxable.trim() !== '' || draft.vendorBillNo.trim() !== '') ? 'Choose a vendor' : undefined}>
        <select value={draft.vendorId} onChange={event => set({ vendorId: event.target.value })}>
          <option value="">Choose…</option>
          {activeVendors.map(vendor => <option key={vendor.id} value={vendor.id}>{String(vendor.name)}</option>)}
        </select>
      </Field>
      <Field label="Vendor bill number" required={draft.kind === 'bill'} error={preview.duplicate ? 'This vendor bill number is already recorded' : undefined}>
        <input value={draft.vendorBillNo} maxLength={60} onChange={event => set({ vendorBillNo: event.target.value })} />
      </Field>
      <Field label="Bill date" required><input type="date" max={today} value={draft.billDate} onChange={event => set({ billDate: event.target.value })} /></Field>
      <Field label="Project" required>
        <select value={draft.projectId} onChange={event => set({ projectId: event.target.value, unitId: '' })}><option value="">Choose…</option>{projects.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
      </Field>
      <Field label="Villa" hint="Leave blank for a cost shared across the project">
        <select value={draft.unitId} disabled={!draft.projectId} onChange={event => set({ unitId: event.target.value })}>
          <option value="">Shared across the project</option>
          {villasOf(units, draft.projectId).map(villa => <option key={villa.id} value={villa.id}>{villa.label}</option>)}
        </select>
      </Field>
      <Field label="Department" required>
        <select value={draft.departmentId} onChange={event => set({ departmentId: event.target.value })}><option value="">Choose…</option>{departments.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
      </Field>
      <Field label="Expense head" required>
        <select value={draft.headId} onChange={event => set({ headId: event.target.value })}><option value="">Choose…</option>{heads.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
      </Field>
      <Field label="Amount before GST (₹)" required><input inputMode="decimal" value={draft.taxable} onChange={event => set({ taxable: event.target.value })} /></Field>
      <Field label="GST rate (%)" hint="Leave blank for no GST"><input inputMode="decimal" value={draft.gstPercent} onChange={event => set({ gstPercent: event.target.value })} /></Field>
      <Field label="TDS">
        <select value={draft.tds} onChange={event => set({ tds: event.target.value })}>
          <option value="vendor">The vendor's default</option>
          <option value="">No TDS</option>
          {tdsSections.map(section => <option key={section.id} value={section.id}>{section.id} {section.label}</option>)}
        </select>
      </Field>
      {budget && !budget.unbudgeted && budget.result !== 'ok' && (
        <Banner tone={blocked ? 'bad' : 'warn'}>
          This bill takes the budget for this project, department and head to {rupees(budget.afterPaise)} against {rupees(budget.budgetPaise)}.{' '}
          {mode === 'block' ? 'Over-budget bills are blocked, so it cannot be recorded.' : mode === 'approval' ? 'It will be recorded, then held until the over-budget approval is decided.' : 'It will be recorded and flagged, and the finance team is told.'}
        </Banner>
      )}
      {budget?.unbudgeted && <p className="hr-muted">No budget is set for this project, department and head, so nothing is checked.</p>}
      {bill ? (
        <div className="cset-grid" aria-label="Bill amounts">
          <p>Amount before GST <strong className="num">{rupees(bill.taxablePaise)}</strong></p>
          {bill.tax.igst > 0 ? <p>IGST <strong className="num">{rupees(bill.tax.igst)}</strong></p> : <><p>CGST <strong className="num">{rupees(bill.tax.cgst)}</strong></p><p>SGST <strong className="num">{rupees(bill.tax.sgst)}</strong></p></>}
          <p>Bill total <strong className="num">{rupees(bill.totalPaise)}</strong></p>
          <p>TDS{bill.tdsSection ? ` (${bill.tdsSection})` : ''} <strong className="num">{rupees(bill.tdsPaise)}</strong></p>
          <p>Net payable <strong className="num">{rupees(bill.netPayablePaise)}</strong></p>
          <p>Due on <strong>{bill.dueOn}</strong></p>
        </div>
      ) : (
        <p className="hr-muted">To see GST, TDS and the net payable: {preview.errors.join('; ')}.</p>
      )}
    </Dialog>
  )
}

/** Cancelling needs a reason. The server refuses it while a payment exists. */
export function BillCancelDialog({ bill, onClose, onDone }: { bill: Row; onClose: () => void; onDone: (message: string) => void }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    const clean = cleanReason(reason)
    if (!clean) { setError('Enter a reason'); return }
    setBusy(true); setError('')
    const result = await cancelBill(bill.id, clean)
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    onDone(`Bill ${String(bill.number ?? '')} cancelled.`.replace('  ', ' '))
  }
  return (
    <Dialog title="Cancel bill" onClose={onClose} busy={busy} footer={requestClose => (
      <>
        <Button onClick={requestClose} disabled={busy}>Keep bill</Button>
        <Button variant="danger" busy={busy} onClick={submit}>Cancel bill</Button>
      </>
    )}>
      {error && <Banner tone="bad">{error}</Banner>}
      <DuplicateMark bill={bill} />
      <p>{String(bill.number ?? 'This bill')} for {rupees(Number(bill.netPayablePaise) || 0)} stops counting as spend and as owed. It cannot be cancelled while a payment is held or recorded against it.</p>
      <Field label="Reason" required><input value={reason} maxLength={500} onChange={event => setReason(event.target.value)} /></Field>
    </Dialog>
  )
}
