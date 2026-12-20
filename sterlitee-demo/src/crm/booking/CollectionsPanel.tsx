import { useState } from 'react'
import { where } from 'firebase/firestore'
import { Badge } from '../../ui/Badge'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { DataList, type DataColumn } from '../../ui/DataList'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Panel } from '../../ui/Panel'
import { StatTile } from '../../ui/StatTile'
import { inr } from '../../data/util'
import { ReceiptDialog } from './ReceiptDialog'
import { balanceOf, cancelReceipt, isOpening, isReversal, mayDo, paymentLedger, receiptLabel, useCollection, type Row } from '../receivablesClient'
import type { BookingPanelProps } from './bookingClient'

export type CollectionsPanelProps = BookingPanelProps
type ViewProps = CollectionsPanelProps & { payments: Row[]; receipts: Row[]; loading?: boolean; failed?: boolean; retry?: () => void }

export const totalsOf = (payments: Row[]) => payments.filter(payment => payment.archived !== true).reduce((sum, payment) => {
  const row = paymentLedger(payment)
  return { billed: sum.billed + row.amountPaise, received: sum.received + (row.paidPaise ?? 0), balance: sum.balance + balanceOf(payment) }
}, { billed: 0, received: 0, balance: 0 })

export function CollectionsView({ booking, settings, role: person, payments, receipts, loading, failed, retry }: ViewProps) {
  const [recording, setRecording] = useState(false)
  const [cancelling, setCancelling] = useState<Row | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const role = person.id
  const canRecord = mayDo(role, 'recordReceipt', settings.bookings)
  const totals = totalsOf(payments)

  const sendCancel = async () => {
    if (!cancelling) return
    if (!reason.trim()) { setError('Give a reason'); return }
    setBusy(true)
    const result = await cancelReceipt(cancelling.id, reason.trim())
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    setNotice(`Sent for approval: cancel ${receiptLabel(cancelling)}`)
    setCancelling(null)
    setReason('')
  }

  const columns: DataColumn<Row>[] = [
    { key: 'number', header: 'Receipt', render: receipt => <>{receiptLabel(receipt)}{isOpening(receipt) && <> <Badge tone="info">Opening balance</Badge></>}</> },
    { key: 'date', header: 'Date', render: receipt => String(receipt.receivedOn ?? '') },
    { key: 'amount', header: 'Amount', render: receipt => inr((Number(receipt.amountPaise) || 0) / 100) },
    { key: 'mode', header: 'Mode', render: receipt => [receipt.mode, receipt.reference].filter(Boolean).join(' · ') },
    { key: 'status', header: 'Status', render: receipt => <Badge tone={receipt.status === 'cancelled' || isReversal(receipt) ? 'mute' : 'good'}>{isReversal(receipt) ? 'Reversal' : String(receipt.status ?? 'active')}</Badge> },
    ...(canRecord ? [{ key: 'actions', header: '', render: (receipt: Row) => (receipt.status === 'active' && !isReversal(receipt) ? <Button size="sm" variant="link" onClick={() => { setError(''); setReason(''); setCancelling(receipt) }}>Request cancellation</Button> : null) }] : []),
  ]
  const schedule: DataColumn<Row>[] = [
    { key: 'milestone', header: 'Milestone', render: payment => String(payment.milestone ?? payment.id) },
    { key: 'due', header: 'Due', render: payment => String(payment.due ?? '') },
    { key: 'amount', header: 'Amount', render: payment => inr(paymentLedger(payment).amountPaise / 100) },
    { key: 'balance', header: 'Balance', render: payment => inr(balanceOf(payment) / 100) },
  ]

  return (
    <Panel title="Collections" actions={canRecord && <Button size="sm" variant="primary" onClick={() => setRecording(true)}>Record receipt</Button>}>
      {notice && <Banner tone="good">{notice}</Banner>}
      <div className="stat-grid">
        <StatTile label="Billed" value={inr(totals.billed / 100)} />
        <StatTile label="Received" value={inr(totals.received / 100)} />
        <StatTile label="Balance" value={inr(totals.balance / 100)} tone={totals.balance > 0 ? 'bad' : undefined} />
      </div>
      <DataList label="Payment schedule" rows={payments} columns={schedule} rowKey={payment => payment.id} loading={loading} error={failed ? { message: 'Could not load the schedule', onRetry: retry ?? (() => undefined) } : undefined} empty={{ message: 'No payment schedule yet.' }} />
      <DataList label="Receipts" rows={receipts} columns={columns} rowKey={receipt => receipt.id} loading={loading} empty={{ message: 'No receipts yet.' }} />
      {recording && <ReceiptDialog booking={booking} payments={payments} settings={settings} onClose={() => setRecording(false)} onDone={number => { setRecording(false); setNotice(`Receipt ${number} recorded`) }} />}
      {cancelling && (
        <Dialog title={`Cancel ${receiptLabel(cancelling)}`} onClose={() => setCancelling(null)} busy={busy}
          footer={requestClose => <><Button onClick={requestClose}>Back</Button><Button variant="danger" busy={busy} onClick={sendCancel}>Send for approval</Button></>}>
          {error && <Banner tone="bad">{error}</Banner>}
          <p>A manager must approve. The receipt stays active until then.</p>
          <Field label="Reason" required><textarea rows={3} value={reason} onChange={event => setReason(event.target.value)} /></Field>
        </Dialog>
      )}
    </Panel>
  )
}

export function CollectionsPanel(props: CollectionsPanelProps) {
  const id = String(props.booking.id)
  const payments = useCollection('crm_payments', id, () => [where('bookingId', '==', id)])
  const receipts = useCollection('crm_receipts', id, () => [where('bookingId', '==', id)])
  return <CollectionsView {...props} payments={payments.rows} receipts={receipts.rows} loading={payments.loading || receipts.loading} failed={payments.failed || receipts.failed} retry={() => { payments.retry(); receipts.retry() }} />
}
