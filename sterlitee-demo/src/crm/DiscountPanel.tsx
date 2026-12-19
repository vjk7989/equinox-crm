import { useState } from 'react'
import { submitApproval, useApprovals } from './approvalsClient'
import { useCrm } from './context'
import { useCrmSettings } from './crmSettings'
import { checkDiscount, discountState, limitFor, netValue } from './discount'
import { useSubmit } from './useSubmit'
import { inr } from '../data/util'

// Discount on a deal: within the caller's limit it applies at once; above it, an approval goes to the people the admin set up.
export function DiscountPanel({ deal, canRequest }: { deal: Record<string, any>; canRequest: boolean }) {
  const { user, role } = useCrm()
  const { approvals } = useCrmSettings()
  const { rows } = useApprovals(user.email, role.id)
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [message, setMessage] = useState('')
  const save = useSubmit()
  const dealId = String(deal.id)
  const value = Number(deal.value) || 0
  const state = discountState(deal, rows, dealId)
  const limit = limitFor(role.id, approvals.discountLimits)
  const checked = checkDiscount(amount, value, role.id, approvals.discountLimits)
  const send = () => {
    if (!checked.ok) { setMessage(checked.error); return }
    setMessage('')
    void save.submit(async () => {
      const result = await submitApproval('discount', dealId, checked.amount, note)
      if (!result.ok) { setMessage(result.error); return }
      setAmount(''); setNote('')
      setMessage(result.status === 'approved' ? 'Discount applied.' : 'Sent for approval.')
    })
  }
  return (
    <div className="panel">
      <h3>Discount</h3>
      <div className="muted">You can give {limit === null ? 'any amount' : inr(limit)} without approval.</div>
      {state.kind === 'approved' && <div>Approved discount {inr(state.amount)}{state.by && ` by ${state.by}`}. Value after discount {inr(netValue(value, state.amount))}. {state.approvalId && <a href="#/approvals">View approval</a>}</div>}
      {state.kind === 'waiting' && <div>Waiting for approval by {state.waitingOn.join(', ') || 'an approver'} for {inr(state.amount)}. <a href="#/approvals">View approval</a></div>}
      {canRequest && state.kind !== 'waiting' && (
        <div className="neg-form">
          <label className="in"><span>Discount (₹)</span><input inputMode="numeric" value={amount} onChange={event => setAmount(event.target.value)} /></label>
          <label className="in"><span>Reason (optional)</span><textarea rows={2} maxLength={500} value={note} onChange={event => setNote(event.target.value)} /></label>
          {(message || save.error) && <em className={message === 'Discount applied.' || message === 'Sent for approval.' ? 'muted' : 'err'}>{message || save.error}</em>}
          <button type="button" className="btn pri" disabled={save.busy} onClick={send}>{save.busy ? 'Sending…' : checked.ok && !checked.needsApproval ? 'Apply discount' : 'Request discount'}</button>
        </div>
      )}
    </div>
  )
}
