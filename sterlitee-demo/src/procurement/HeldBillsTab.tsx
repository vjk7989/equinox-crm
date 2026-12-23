import { useState } from 'react'
import { fmtDate } from '../data/util'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { EmptyState } from '../ui/EmptyState'
import { LoadError } from '../ui/LoadError'
import { Panel } from '../ui/Panel'
import { SkeletonCards } from '../ui/Skeleton'
import { Behind, ReasonDialog } from './parts'
import { money, send, useCallable, useWrite } from './procClient'

export type HeldBill = {
  id: string; number: string; vendorName: string; vendorBillNo: string; billDate: string; totalPaise: number; holdReason: string; hasOrder: boolean
  receipts: { id: string; number: string; receivedOn: string; inspected: boolean }[]
}

export function HeldBillsTab({ notify }: { notify: (message: string) => void }) {
  const list = useCallable<{ rows: HeldBill[] }>('billHeldList', {})
  const [matching, setMatching] = useState<HeldBill | null>(null)
  const [releasing, setReleasing] = useState<HeldBill | null>(null)
  if (list.error && !list.data) return <LoadError message="Couldn't load held bills" detail={list.error} onRetry={list.reload} />
  if (!list.data) return <SkeletonCards cards={3} />
  const done = (message: string) => { setMatching(null); setReleasing(null); notify(message); list.reload() }
  if (!list.data.rows.length) return <><Behind list={list} /><EmptyState message="No bills are on hold." /></>
  return (
    <>
      <Behind list={list} />
      <Banner tone="warn">A bill on hold cannot be paid until it matches or its release is approved.</Banner>
      <div className="proc-cards">
        {list.data.rows.map(bill => <HeldCard key={bill.id} bill={bill} onMatch={() => setMatching(bill)} onRelease={() => setReleasing(bill)} />)}
      </div>
      {matching && <MatchDialog bill={matching} stale={list.stale} onRefused={list.reload} onClose={() => setMatching(null)} onDone={done} />}
      {releasing && <ReasonDialog title={`Release ${releasing.number}`} action="Ask for release" note={releasing.holdReason} onRefused={list.reload} onClose={() => setReleasing(null)}
        onSubmit={reason => send('billReleaseRequest', { id: releasing.id, reason })} onDone={() => done('Release sent for approval')} />}
    </>
  )
}

export function HeldCard({ bill, onMatch, onRelease }: { bill: HeldBill; onMatch: () => void; onRelease: () => void }) {
  return (
    <Panel title={`${bill.number}: ${bill.vendorName}`}>
      <Banner tone="bad">{bill.holdReason || 'On hold'}</Banner>
      <p className="proc-total">{money(bill.totalPaise)}</p>
      <p>{bill.vendorBillNo ? `Vendor bill ${bill.vendorBillNo}, ` : ''}dated {fmtDate(bill.billDate)}</p>
      <div className="proc-actions">
        {bill.hasOrder && <Button onClick={onMatch}>Match again</Button>}
        <Button variant="primary" onClick={onRelease}>Ask for release</Button>
      </div>
    </Panel>
  )
}

function MatchDialog({ bill, stale, onRefused, onClose, onDone }: { bill: HeldBill; stale: boolean; onRefused: () => void; onClose: () => void; onDone: (message: string) => void }) {
  const [chosen, setChosen] = useState<string[]>([])
  const { busy, error, run } = useWrite(onRefused)
  const match = async () => {
    if (await run('billRematch', { id: bill.id, grnIds: chosen })) onDone('Matched again')
  }
  return (
    <Dialog title={`Match ${bill.number} again`} onClose={onClose} busy={busy} footer={close => <><Button onClick={close}>Cancel</Button><Button variant="primary" busy={busy} disabled={stale} onClick={match}>Match again</Button></>}>
      {error && <Banner tone="bad" refusal>{error}</Banner>}
      <p>{bill.holdReason}</p>
      {bill.receipts.map(receipt => (
        <label key={receipt.id} className="chk-row">
          <input type="checkbox" checked={chosen.includes(receipt.id)} onChange={event => setChosen(event.target.checked ? [...chosen, receipt.id] : chosen.filter(id => id !== receipt.id))} />
          Add {receipt.number}, received {fmtDate(receipt.receivedOn)}{receipt.inspected ? '' : ' (not inspected yet)'}
        </label>
      ))}
      {!bill.receipts.length && <p>There is no further receipt to add. Matching again picks up inspections done since.</p>}
    </Dialog>
  )
}
