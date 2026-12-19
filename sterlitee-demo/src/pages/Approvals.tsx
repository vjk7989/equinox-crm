import { useState } from 'react'
import { approvalLabel, approverText, decideApproval, myRequests, payloadText, reduceError, useApprovals, waitingForMe, type ApprovalRow } from '../crm/approvalsClient'
import { useCrm } from '../crm/context'
import { useCrmSettings } from '../crm/crmSettings'
import { useSubmit } from '../crm/useSubmit'
import { fmtDT, inr } from '../data/util'

const ACTIONS: Record<string, string> = { submit: 'Requested', 'auto-approve': 'Approved automatically', approve: 'Approved', reduce: 'Approved at a lower amount', reject: 'Rejected' }
const money = (row: ApprovalRow, value: number) => (row.type === 'discount' ? inr(value) : String(value))

function Decide({ row, notify }: { row: ApprovalRow; notify: (message: string) => void }) {
  const [note, setNote] = useState('')
  const [reduced, setReduced] = useState('')
  const [error, setError] = useState('')
  const save = useSubmit()
  const act = (decision: 'approve' | 'reduce' | 'reject') => {
    if (decision === 'reduce') {
      const problem = reduceError(reduced, row.amount)
      if (problem) { setError(problem); return }
    }
    setError('')
    void save.submit(async () => {
      const result = await decideApproval(row.id, decision, note, decision === 'reduce' ? Number(reduced) : undefined)
      if (!result.ok) { setError(result.error); return }
      notify(decision === 'reject' ? 'Rejected' : 'Approved')
    })
  }
  return (
    <div className="neg-form">
      <label className="in"><span>Note (optional)</span><textarea rows={2} maxLength={500} value={note} onChange={event => setNote(event.target.value)} /></label>
      {row.amount > 0 && <label className="in"><span>Approve a lower amount instead (₹)</span><input inputMode="numeric" value={reduced} onChange={event => setReduced(event.target.value)} /></label>}
      {(error || save.error) && <em className="err">{error || save.error}</em>}
      <div className="row">
        <button type="button" className="btn pri" disabled={save.busy} onClick={() => act('approve')}>Approve</button>
        {row.amount > 0 && <button type="button" className="btn" disabled={save.busy} onClick={() => act('reduce')}>Approve lower amount</button>}
        <button type="button" className="btn" disabled={save.busy} onClick={() => act('reject')}>Reject</button>
      </div>
    </div>
  )
}

function Card({ row, roleLabels, partyLabels, notify, canDecide }: { row: ApprovalRow; roleLabels: Record<string, string>; partyLabels: Record<string, string>; notify: (message: string) => void; canDecide: boolean }) {
  return (
    <li className="card">
      <b>{approvalLabel(row.type)}</b> · {row.subjectId} · {money(row, row.amount)}{row.amount !== row.requestedAmount && <span className="muted"> (asked {money(row, row.requestedAmount)})</span>}
      {row.payload && <div>{payloadText(row.payload, partyLabels)}</div>}
      <div className="muted">Requested by {row.requestedBy} · {row.status}</div>
      {row.steps.length > 0 && <div className="muted">Chain: {row.steps.map(step => `${approverText(step.approver, roleLabels)} (${step.status})`).join(' → ')}</div>}
      <details>
        <summary>Log ({row.log.length})</summary>
        <ol>{row.log.map((entry, index) => <li key={index}>{ACTIONS[entry.action]} by {entry.by}{entry.override ? ' (admin override)' : ''}{entry.from !== undefined && entry.to !== undefined ? `, ${money(row, entry.from)} to ${money(row, entry.to)}` : ''} · {entry.at ? fmtDT(new Date(entry.at).toISOString()) : ''}{entry.note ? `: ${entry.note}` : ''}</li>)}</ol>
      </details>
      {canDecide && <Decide row={row} notify={notify} />}
    </li>
  )
}

export function ApprovalsPage() {
  const { user, role, notify } = useCrm()
  const { rows, failed } = useApprovals(user.email, role.id)
  const partyLabels = Object.fromEntries(((useCrmSettings().lists as unknown as { ownerParties?: { id: string; label: string }[] }).ownerParties ?? []).map(party => [party.id, party.label]))
  const [tab, setTab] = useState<'waiting' | 'mine'>('waiting')
  const waiting = waitingForMe(rows, user.email, role.id)
  const mine = myRequests(rows, user.email)
  const shown = tab === 'waiting' ? waiting : mine
  return (
    <div className="page">
      <h1>Approvals</h1>
      <div className="row">
        <button type="button" className={'btn' + (tab === 'waiting' ? ' pri' : '')} onClick={() => setTab('waiting')}>Waiting for me ({waiting.length})</button>
        <button type="button" className={'btn' + (tab === 'mine' ? ' pri' : '')} onClick={() => setTab('mine')}>My requests ({mine.length})</button>
      </div>
      {failed && <p className="err">Couldn't load approvals.</p>}
      {!shown.length && !failed && <p className="muted">{tab === 'waiting' ? 'Nothing is waiting for you.' : 'You have not asked for any approvals.'}</p>}
      <ul className="list">{shown.map(row => <Card key={row.id} row={row} roleLabels={{ [role.id]: role.label }} partyLabels={partyLabels} notify={notify} canDecide={tab === 'waiting'} />)}</ul>
    </div>
  )
}
