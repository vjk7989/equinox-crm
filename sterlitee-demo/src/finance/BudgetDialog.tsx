import { useState } from 'react'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { fmtDT, inrExact } from '../data/util'
import { budgetProblem, revisionsOf, setBudget, type Row } from './financeClient'

const rupees = (paise: number) => inrExact(paise / 100)

type Props = {
  title: string
  projectId: string
  departmentId: string
  headId: string
  periodKey: string
  budget: Row | undefined
  onClose: () => void
  onDone: (message: string) => void
}

/** Set or revise one budget line. A change adds a revision to its history; nothing is overwritten. */
export function BudgetDialog({ title, projectId, departmentId, headId, periodKey, budget, onClose, onDone }: Props) {
  const current = budget ? Number(budget.amountPaise) || 0 : null
  const [amount, setAmount] = useState(current === null ? '' : String(current / 100))
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const problem = budgetProblem(amount)
  const history = revisionsOf(budget)
  const submit = async () => {
    setBusy(true); setError('')
    const result = await setBudget({ projectId, departmentId, headId, periodKey, amount, reason })
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    onDone(`Budget ${current === null ? 'set' : 'revised'} to ${rupees(result.data.amountPaise)}.`)
  }
  return (
    <Dialog title={`${current === null ? 'Set budget' : 'Revise budget'}: ${title}`} onClose={onClose} busy={busy} footer={requestClose => (
      <>
        <Button onClick={requestClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" busy={busy} disabled={!!problem} onClick={submit}>{current === null ? 'Set budget' : 'Revise budget'}</Button>
      </>
    )}>
      {error && <Banner tone="bad">{error}</Banner>}
      <p>{current === null ? 'No budget is set for this line yet.' : <>Current budget <strong className="num">{rupees(current)}</strong>.</>}</p>
      <Field label="Budget (₹)" required error={amount.trim() ? problem || undefined : undefined}><input inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></Field>
      <Field label="Reason for the change"><input value={reason} maxLength={300} onChange={event => setReason(event.target.value)} /></Field>
      {history.length > 0 && (
        <div>
          <h3>History</h3>
          <ul>
            {history.map((item, index) => (
              <li key={index}>{fmtDT(item.at)}: {item.by} {item.fromPaise === null ? 'set' : `changed ${rupees(item.fromPaise)} to`} {rupees(item.toPaise)}{item.reason ? ` (${item.reason})` : ''}</li>
            ))}
          </ul>
        </div>
      )}
    </Dialog>
  )
}
