import { useState } from 'react'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList, type DataColumn } from '../ui/DataList'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { Select } from '../ui/Select'
import { inr } from '../data/util'
import { istDate } from '../../functions/src/crm/moneyLib'
import type { EmiRow } from '../../functions/src/crm/cashFlowLib'
import { addLoanEntry, buildEntryPayload, buildItemPayload, buildLoanPayload, saveCashItem, saveLoan, type Built, type Row } from './cashFlowClient'

const rupees = (paise: number) => inr(paise / 100)
type Entity = { id: string; name: string }
type Done = (message: string) => void

function useSubmit(done: Done, message: string) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (built: Built<Record<string, unknown>>, call: (payload: Record<string, unknown>) => Promise<{ ok: true } | { ok: false; error: string }>) => {
    if (!built.ok) { setError(built.error); return }
    setBusy(true); setError('')
    const result = await call(built.value)
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    done(message)
  }
  return { busy, error, run }
}

/** Create or edit a loan. The schedule is worked out from the amount, rate, months and first due date. */
export function LoanDialog({ loan, entities, onClose, onDone }: { loan?: Row; entities: Entity[]; onClose: () => void; onDone: Done }) {
  const [form, setForm] = useState({
    entityId: String(loan?.entityId ?? entities[0]?.id ?? ''), lender: String(loan?.lender ?? ''), principal: loan ? String((Number(loan.principalPaise) || 0) / 100) : '',
    ratePercent: loan && typeof loan.annualRateBp === 'number' ? String(loan.annualRateBp / 100) : '', months: loan && Array.isArray(loan.schedule) ? String(loan.schedule.length) : '',
    firstDueOn: loan && Array.isArray(loan.schedule) && loan.schedule[0] ? String((loan.schedule[0] as EmiRow).dueOn) : '', note: String(loan?.note ?? ''),
  })
  const { busy, error, run } = useSubmit(onDone, loan ? 'Loan updated.' : 'Loan saved.')
  const set = (key: keyof typeof form) => (value: string) => setForm(current => ({ ...current, [key]: value }))
  return (
    <Dialog title={loan ? 'Edit loan' : 'Add loan'} onClose={onClose} busy={busy} footer={requestClose => (
      <>
        <Button onClick={requestClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" busy={busy} onClick={() => run(buildLoanPayload({ ...form, id: loan?.id }), saveLoan)}>Save loan</Button>
      </>
    )}>
      {error && <Banner tone="bad">{error}</Banner>}
      <Field label="Lender" required><input value={form.lender} maxLength={120} onChange={event => set('lender')(event.target.value)} /></Field>
      <Select label="Entity" value={form.entityId} onChange={set('entityId')} options={entities.map(item => ({ value: item.id, label: item.name }))} />
      <Field label="Loan amount (₹)" required><input inputMode="decimal" value={form.principal} onChange={event => set('principal')(event.target.value)} /></Field>
      <Field label="Yearly interest rate (%)" required><input inputMode="decimal" value={form.ratePercent} onChange={event => set('ratePercent')(event.target.value)} /></Field>
      <Field label="Months" required><input inputMode="numeric" value={form.months} onChange={event => set('months')(event.target.value)} /></Field>
      <Field label="First instalment due" required><input type="date" value={form.firstDueOn} onChange={event => set('firstDueOn')(event.target.value)} /></Field>
      <Field label="Note"><textarea rows={2} value={form.note} onChange={event => set('note')(event.target.value)} /></Field>
    </Dialog>
  )
}

const SCHEDULE_COLUMNS: DataColumn<EmiRow>[] = [
  { key: 'n', header: '#', render: row => row.n },
  { key: 'due', header: 'Due', render: row => row.dueOn },
  { key: 'emi', header: 'Instalment', render: row => <span className="num">{rupees(row.emiPaise)}</span> },
  { key: 'int', header: 'Interest', render: row => <span className="num">{rupees(row.interestPaise)}</span> },
  { key: 'pri', header: 'Principal', render: row => <span className="num">{rupees(row.principalPaise)}</span> },
  { key: 'bal', header: 'Balance', render: row => <span className="num">{rupees(row.balancePaise)}</span> },
]
const ENTRY_COLUMNS: DataColumn<Row>[] = [
  { key: 'on', header: 'Date', render: entry => String(entry.on ?? '') },
  { key: 'kind', header: 'Type', render: entry => (entry.kind === 'disbursement' ? 'Disbursement' : 'Repayment') },
  { key: 'amount', header: 'Amount', render: entry => <span className="num">{rupees(Number(entry.amountPaise) || 0)}</span> },
  { key: 'int', header: 'Interest', render: entry => <span className="num">{rupees(Number(entry.interestPaise) || 0)}</span> },
  { key: 'ref', header: 'Reference', render: entry => String(entry.reference ?? '') },
]

/** The schedule, the entries so far, and a form to add a disbursement or repayment. */
export function LoanDetailDialog({ loan, canAct = true, onClose, onDone }: { loan: Row; canAct?: boolean; onClose: () => void; onDone: Done }) {
  const [form, setForm] = useState({ kind: 'repayment' as 'disbursement' | 'repayment', amount: '', interest: '', on: istDate(), reference: '' })
  const { busy, error, run } = useSubmit(onDone, 'Entry added.')
  const entries: Row[] = Array.isArray(loan.entries) ? loan.entries.map((entry: Row) => ({ ...entry })) : []
  const schedule: EmiRow[] = Array.isArray(loan.schedule) ? loan.schedule : []
  return (
    <Dialog title={`Loan: ${String(loan.lender ?? '')}`} size="xl" onClose={onClose} busy={busy}>
      <p>Amount <strong className="num">{rupees(Number(loan.principalPaise) || 0)}</strong>, disbursed <span className="num">{rupees(Number(loan.disbursedPaise) || 0)}</span>, outstanding <strong className="num">{rupees(Number(loan.outstandingPaise) || 0)}</strong>.</p>
      <DataList label="Instalment schedule" rows={schedule} columns={SCHEDULE_COLUMNS} rowKey={row => String(row.n)} empty={{ message: 'No schedule' }} />
      <DataList label="Loan entries" rows={entries} columns={ENTRY_COLUMNS} rowKey={entry => String(entry.id)} empty={{ message: 'No disbursements or repayments recorded yet.' }} />
      {canAct && loan.archived !== true && (
        <>
          {error && <Banner tone="bad">{error}</Banner>}
          <Select label="Add entry" value={form.kind} onChange={value => setForm(current => ({ ...current, kind: value === 'disbursement' ? 'disbursement' : 'repayment' }))} options={[{ value: 'disbursement', label: 'Disbursement' }, { value: 'repayment', label: 'Repayment' }]} />
          <Field label="Amount (₹)" required><input inputMode="decimal" value={form.amount} onChange={event => setForm(current => ({ ...current, amount: event.target.value }))} /></Field>
          {form.kind === 'repayment' && <Field label="Of which interest (₹)"><input inputMode="decimal" value={form.interest} onChange={event => setForm(current => ({ ...current, interest: event.target.value }))} /></Field>}
          <Field label="Date" required><input type="date" max={istDate()} value={form.on} onChange={event => setForm(current => ({ ...current, on: event.target.value }))} /></Field>
          <Field label="Reference"><input value={form.reference} maxLength={100} onChange={event => setForm(current => ({ ...current, reference: event.target.value }))} /></Field>
          <Button variant="primary" busy={busy} onClick={() => run(buildEntryPayload({ ...form, loanId: loan.id }), addLoanEntry)}>Add entry</Button>
        </>
      )}
    </Dialog>
  )
}

/** A planned one-off payment (for example a statutory payment) that the cash forecast should include. */
export function CashItemDialog({ item, entities, onClose, onDone }: { item?: Row; entities: Entity[]; onClose: () => void; onDone: Done }) {
  const [form, setForm] = useState({ entityId: String(item?.entityId ?? entities[0]?.id ?? ''), label: String(item?.label ?? ''), amount: item ? String((Number(item.amountPaise) || 0) / 100) : '', dueOn: String(item?.dueOn ?? ''), note: String(item?.note ?? '') })
  const { busy, error, run } = useSubmit(onDone, item ? 'Planned item updated.' : 'Planned item saved.')
  const set = (key: keyof typeof form) => (value: string) => setForm(current => ({ ...current, [key]: value }))
  return (
    <Dialog title={item ? 'Edit planned payment' : 'Add planned payment'} onClose={onClose} busy={busy} footer={requestClose => (
      <>
        <Button onClick={requestClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" busy={busy} onClick={() => run(buildItemPayload({ ...form, id: item?.id }), saveCashItem)}>Save</Button>
      </>
    )}>
      {error && <Banner tone="bad">{error}</Banner>}
      <Field label="Label" required><input value={form.label} maxLength={120} onChange={event => set('label')(event.target.value)} /></Field>
      <Select label="Entity" value={form.entityId} onChange={set('entityId')} options={entities.map(entity => ({ value: entity.id, label: entity.name }))} />
      <Field label="Amount (₹)" required><input inputMode="decimal" value={form.amount} onChange={event => set('amount')(event.target.value)} /></Field>
      <Field label="Due on" required><input type="date" value={form.dueOn} onChange={event => set('dueOn')(event.target.value)} /></Field>
      <Field label="Note"><textarea rows={2} value={form.note} onChange={event => set('note')(event.target.value)} /></Field>
    </Dialog>
  )
}
