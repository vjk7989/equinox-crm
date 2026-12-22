import { isPhoneMasked, maskName } from '../crm/mask'
import { useState } from 'react'
import { ageText, approvalLabel, approverText, decideApproval, myRequests, payloadText, reduceError, useApprovals, waitingForMe, type ApprovalRow } from '../crm/approvalsClient'
import { useCrm } from '../crm/context'
import { useCrmSettings } from '../crm/crmSettings'
import { useSubmit } from '../crm/useSubmit'
import { FINANCE_APPROVAL_TYPES } from '../../functions/src/crm/approvalsLib'
import { fmtDT, inr, inrExact } from '../data/util'
import { EraseDetail } from '../privacy/EraseDetail'
import { confirmSentence, type EraseList } from '../privacy/eraseText'
import { Tabs } from '../hr/hrUi'
import { EmptyState, SkeletonRows, TopBar } from '../ui'
import { Badge } from '../ui/Badge'
import { ConfirmDialog } from '../ui/Dialog'
import { Panel } from '../ui/Panel'
import '../styles/pages.css'

const ACTIONS: Record<string, string> = { submit: 'Requested', 'auto-approve': 'Approved automatically', approve: 'Approved', reduce: 'Approved at a lower amount', reject: 'Rejected' }
// Finance amounts are paise; the server never lets an approver lower them, so they only show.
const isFinance = (row: ApprovalRow) => FINANCE_APPROVAL_TYPES.includes(row.type as never)
const money = (row: ApprovalRow, value: number) => (row.type === 'discount' || row.type === 'meta-budget' ? inr(value) : row.type === 'receipt-cancel' ? inr(value / 100) : isFinance(row) ? inrExact(value / 100) : String(value))

// The page's own role and settings, so the card needs no other context to hide numbers inside names.
// Task and workflow requests carry the title in their first note; their subject id means nothing to a reader.
// An erase request's id says nothing; its note names the person asked about.
const titleOf = (row: ApprovalRow) => (row.type === 'privacy-erase' ? row.log[0]?.note?.match(/^Erase personal details \((.+?)\)\./)?.[1] ?? 'Erase request'
  : row.type === 'task-close' || row.type === 'workflow-step' ? row.log[0]?.note?.replace(/^Close task: /, '') : '')

function useShownName() {
  const { role } = useCrm()
  const masked = isPhoneMasked(useCrmSettings().security?.maskedRoles ?? [], role.id)
  return (value: unknown) => maskName(masked, value)
}

function Decide({ row, notify, list, ticked }: { row: ApprovalRow; notify: (message: string) => void; list?: EraseList; ticked?: boolean }) {
  // An erase is approved only with its list on screen, and with any earlier merge accepted.
  const erase = row.type === 'privacy-erase'
  const unseen = erase && (!list || (!!list.mergedBefore?.length && !ticked))
  const [note, setNote] = useState('')
  const [reduced, setReduced] = useState('')
  const [lowerOpen, setLowerOpen] = useState(false)
  const [asking, setAsking] = useState<'approve' | 'reduce' | 'reject' | null>(null)
  const [error, setError] = useState('')
  const save = useSubmit()
  const close = () => { setAsking(null); setError('') }
  const askReduce = () => {
    const problem = reduceError(reduced, row.amount)
    if (problem) { setError(problem); return }
    setError('')
    setAsking('reduce')
  }
  const decide = (decision: 'approve' | 'reduce' | 'reject') => {
    if (decision === 'reject' && !note.trim()) { setError('Add a reason for rejecting'); return }
    setError('')
    void save.submit(async () => {
      const result = await decideApproval(row.id, decision, note, decision === 'reduce' ? Number(reduced) : undefined, decision === 'approve' ? { listSeen: list?.version, historyAccepted: ticked && !!list?.mergedBefore?.length } : undefined)
      if (!result.ok) { setError(result.error); return }
      setAsking(null)
      notify(decision === 'reject' ? 'Rejected' : 'Approved')
    })
  }
  const shownName = useShownName()
  const what = asking === 'reduce' ? `${approvalLabel(row.type)} ${shownName(titleOf(row) || row.subjectId)} at ${money(row, Number(reduced))} instead of ${money(row, row.amount)}` : `${approvalLabel(row.type)} ${shownName(titleOf(row) || row.subjectId)}${row.amount > 0 ? ` for ${money(row, row.amount)}` : ''}`
  return (
    <>
      <div className="ap-acts">
        <button type="button" className="btn pri" disabled={save.busy || unseen} onClick={() => setAsking('approve')}>Approve</button>
        {row.amount > 0 && !isFinance(row) && <button type="button" className="btn" aria-expanded={lowerOpen} onClick={() => setLowerOpen(!lowerOpen)}>Approve a lower amount</button>}
        <button type="button" className="btn" disabled={save.busy} onClick={() => setAsking('reject')}>Reject</button>
      </div>
      {lowerOpen && row.amount > 0 && (
        <div className="ap-lower">
          <label className="in"><span>Lower amount (₹)</span><input inputMode="numeric" value={reduced} onChange={event => setReduced(event.target.value)} /></label>
          <button type="button" className="btn pri" onClick={askReduce}>Approve lower amount</button>
        </div>
      )}
      {!asking && error && <em className="err">{error}</em>}
      {asking && (
        <ConfirmDialog
          title={asking === 'reject' ? 'Reject this request?' : 'Approve this request?'}
          body={<>
            <p>{erase && asking === 'approve' && list ? confirmSentence(list, shownName) : `${asking === 'reject' ? 'Reject' : 'Approve'} ${what}.`}</p>
            <label className="in"><span>{asking === 'reject' ? 'Reason (required)' : 'Note (optional)'}</span><textarea rows={2} maxLength={500} value={note} onChange={event => setNote(event.target.value)} /></label>
            {(error || save.error) && <em className="err" role="alert">{error || save.error}</em>}
          </>}
          confirmLabel={asking === 'reject' ? 'Reject request' : 'Approve'}
          destructive={asking === 'reject' || (erase && asking === 'approve')}
          busy={save.busy}
          onConfirm={() => { if (asking !== 'approve' || !unseen) decide(asking) }}
          onCancel={close}
        />
      )}
    </>
  )
}

function Card({ row, roleLabels, partyLabels, notify, canDecide }: { row: ApprovalRow; roleLabels: Record<string, string>; partyLabels: Record<string, string>; notify: (message: string) => void; canDecide: boolean }) {
  const shownName = useShownName()
  const [list, setList] = useState<EraseList>()
  const [ticked, setTicked] = useState(false)
  return (
    <li><Panel><div className="ap-body">
      <div className="ap-top"><Badge color="blue">{approvalLabel(row.type)}</Badge><b>{shownName(titleOf(row) || row.subjectId)}</b></div>
      {row.amount > 0 && <div className="ap-amt">{money(row, row.amount)}{row.amount !== row.requestedAmount && <small>Requested {money(row, row.requestedAmount)}</small>}</div>}
      {row.payload && <div>{shownName(payloadText(row.payload, partyLabels))}</div>}
      {row.type === 'privacy-erase' && <EraseDetail key={row.status} id={row.subjectId} onList={setList} ticked={ticked} onTick={canDecide ? setTicked : undefined} />}
      <div className="muted">Requested by {row.requestedBy}{row.log[0]?.at ? ` · ${ageText(row.log[0].at, Date.now())}` : ''} · {row.status}</div>
      {row.steps.length > 0 && <ol className="ap-steps" aria-label="Approval chain">{row.steps.map((step, index) => <li key={index}>{approverText(step.approver, roleLabels)}: {step.status}</li>)}</ol>}
      <details>
        <summary>Log ({row.log.length})</summary>
        <ol>{row.log.map((entry, index) => <li key={index}>{ACTIONS[entry.action]} by {entry.by}{entry.override ? ' (admin override)' : ''}{entry.from !== undefined && entry.to !== undefined ? `, ${money(row, entry.from)} to ${money(row, entry.to)}` : ''} · {entry.at ? fmtDT(new Date(entry.at).toISOString()) : ''}{entry.note ? `: ${entry.note}` : ''}</li>)}</ol>
      </details>
      {canDecide && <Decide row={row} notify={notify} list={list} ticked={ticked} />}
    </div></Panel></li>
  )
}

export function ApprovalsPage() {
  const { user, role, notify } = useCrm()
  const { rows, failed, loading } = useApprovals(user.email, role.id)
  const partyLabels = Object.fromEntries(((useCrmSettings().lists as unknown as { ownerParties?: { id: string; label: string }[] }).ownerParties ?? []).map(party => [party.id, party.label]))
  const [tab, setTab] = useState<'waiting' | 'mine'>('waiting')
  const waiting = waitingForMe(rows, user.email, role.id)
  const mine = myRequests(rows, user.email)
  const shown = tab === 'waiting' ? waiting : mine
  return (<>
    <TopBar title="Approvals" />
    <div className="pad">
      <Tabs tabs={[{ id: 'waiting', label: `Waiting for me (${waiting.length})` }, { id: 'mine', label: `My requests (${mine.length})` }]} active={tab} onChange={setTab} label="Approval filters" />
      {failed && <p className="err">Couldn't load approvals.</p>}
      {loading && <SkeletonRows label="Loading approvals" rows={3} />}
      {!loading && !shown.length && !failed && <EmptyState message={tab === 'waiting' ? 'Nothing is waiting for you. New requests from your team will show up here.' : 'You have not asked for any approvals. Requests you raise, such as a discount or a restriction lift, will be tracked here.'} />}
      <ul className="ap-list">{shown.map(row => <Card key={row.id} row={row} roleLabels={{ [role.id]: role.label }} partyLabels={partyLabels} notify={notify} canDecide={tab === 'waiting'} />)}</ul>
    </div>
  </>)
}
