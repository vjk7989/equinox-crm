import { scheduleAmounts } from '../../../functions/src/crm/taxSnapshot'
import { paymentName } from '../../../functions/src/crm/listsLib'
import { useState } from 'react'
import { isLapsed } from '../../../functions/src/crm/demandLib'
import { where } from 'firebase/firestore'
import { Badge } from '../../ui/Badge'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { DataList, type DataColumn } from '../../ui/DataList'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Panel } from '../../ui/Panel'
import { StatTile } from '../../ui/StatTile'
import { fmtDate, inr } from '../../data/util'
import { ApplyAdvanceDialog, ChargeDialog, ReceiptDialog } from './ReceiptDialog'
import { advanceLeftOf, cancelReceipt, grossRow, isOpening, isReversal, mayDo, receiptLabel, taxContextOf, useCollection, type Row, type TaxContext } from '../receivablesClient'
import type { BookingPanelProps } from './bookingClient'

export type CollectionsPanelProps = BookingPanelProps
type ViewProps = CollectionsPanelProps & { payments: Row[]; receipts: Row[]; loading?: boolean; failed?: boolean; retry?: () => void }

const TOTAL = '__total__'

// With `tax`, rows stored before GST count as what the buyer owes (row plus GST).
export const totalsOf = (payments: Row[], tax?: TaxContext) => payments.filter(payment => payment.archived !== true).reduce((sum, payment) => {
  const row = grossRow(payment, tax)
  return { billed: sum.billed + row.billed, received: sum.received + row.received, balance: sum.balance + row.balance }
}, { billed: 0, received: 0, balance: 0 })

export function CollectionsView({ booking, settings, role: person, payments: rows, receipts, loading, failed, retry }: ViewProps) {
  // Named once here, for the schedule and both receipt dialogs.
  const payments: Row[] = rows.map(payment => ({ ...payment, milestone: paymentName(payment, settings.lists.chargeTypes) || payment.id }))
  const [recording, setRecording] = useState(false)
  const [cancelling, setCancelling] = useState<Row | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [charging, setCharging] = useState(false)
  const [applying, setApplying] = useState<Row | null>(null)
  const role = person.id
  const canRecord = mayDo(role, 'recordReceipt', settings.bookings)
  const tax = taxContextOf(settings)
  const lapsed = isLapsed(booking)
  const totals = totalsOf(payments, tax)
  if (lapsed) totals.balance = 0
  const advanceLeft = receipts.reduce((sum, receipt) => sum + advanceLeftOf(receipt), 0)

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
    { key: 'date', header: 'Date', render: receipt => fmtDate(receipt.receivedOn) },
    { key: 'amount', header: 'Amount', render: receipt => inr((Number(receipt.amountPaise) || 0) / 100) },
    { key: 'mode', header: 'Mode', render: receipt => [receipt.mode, receipt.reference].filter(Boolean).join(' · ') },
    { key: 'status', header: 'Status', render: receipt => <Badge tone={receipt.status === 'cancelled' || isReversal(receipt) ? 'mute' : 'good'}>{isReversal(receipt) ? 'Reversal' : String(receipt.status ?? 'active')}</Badge> },
    ...(canRecord ? [{ key: 'actions', header: '', render: (receipt: Row) => {
      if (receipt.status !== 'active' || isReversal(receipt)) return null
      const cancel = <Button size="sm" variant="link" onClick={() => { setError(''); setReason(''); setCancelling(receipt) }}>Request cancellation</Button>
      return advanceLeftOf(receipt) > 0 && !lapsed ? <><Button size="sm" variant="link" onClick={() => setApplying(receipt)}>Apply advance</Button>{cancel}</> : cancel
    } }] : []),
  ]
  const schedule: DataColumn<Row>[] = [
    { key: 'milestone', header: 'Milestone', render: payment => (payment.id === TOTAL ? <b>Total</b> : String(payment.milestone)) },
    { key: 'balance', header: 'Balance, incl. GST', render: payment => inr((lapsed ? 0 : payment.id === TOTAL ? totals.balance : grossRow(payment, tax).balance) / 100) },
    { key: 'due', header: 'Due', render: payment => (payment.id === TOTAL ? '' : fmtDate(payment.due)) },
    { key: 'amount', header: 'Amount before GST', render: payment => inr(amountsOf(payment).before / 100) },
    { key: 'gst', header: 'GST', render: payment => inr(amountsOf(payment).gst / 100) },
    { key: 'total', header: 'Total', render: payment => inr(amountsOf(payment).total / 100) },
  ]
  const sumOf = payments.filter(payment => payment.archived !== true).map(payment => scheduleAmounts(payment, tax.finance, tax.taxableCharges))
    .reduce((sum, row) => ({ before: sum.before + row.before, gst: sum.gst + row.gst, total: sum.total + row.total }), { before: 0, gst: 0, total: 0 })
  const amountsOf = (payment: Row) => (payment.id === TOTAL ? sumOf : scheduleAmounts(payment, tax.finance, tax.taxableCharges))
  const shown: Row[] = payments.length ? [...payments, { id: TOTAL, milestone: 'Total' }] : []

  return (
    <Panel title="Collections" actions={canRecord && <><Button size="sm" onClick={() => setCharging(true)}>Add charge</Button>{!lapsed && <Button size="sm" variant="primary" onClick={() => setRecording(true)}>Record receipt</Button>}</>}>
      {notice && <Banner tone="good">{notice}</Banner>}
      <div className="stat-grid">
        <StatTile label="Billed" value={inr(totals.billed / 100)} note="including GST" />
        <StatTile label="Received" value={inr(totals.received / 100)} note="including GST" />
        <StatTile label="Balance" value={inr(totals.balance / 100)} tone={totals.balance > 0 ? 'bad' : undefined} note="including GST" />
        {advanceLeft > 0 && <StatTile label="Advance left" value={inr(advanceLeft / 100)} />}
      </div>
      <DataList label="Payment schedule" rows={shown} columns={schedule} rowKey={payment => payment.id} loading={loading} error={failed ? { message: 'Could not load the schedule', onRetry: retry ?? (() => undefined) } : undefined} empty={{ message: 'No payment schedule yet.' }} />
      <DataList label="Receipts" rows={receipts} columns={columns} rowKey={receipt => receipt.id} loading={loading} empty={{ message: 'No receipts yet.' }} />
      {recording && <ReceiptDialog booking={booking} payments={payments} settings={settings} onClose={() => setRecording(false)} onDone={number => { setRecording(false); setNotice(`Receipt ${number} recorded`) }} />}
      {charging && <ChargeDialog booking={booking} settings={settings} onClose={() => setCharging(false)} onDone={() => { setCharging(false); setNotice('Charge added') }} />}
      {applying && <ApplyAdvanceDialog receipt={applying} payments={payments} settings={settings} onClose={() => setApplying(null)} onDone={applied => { setApplying(null); setNotice(`${inr(applied / 100)} of advance applied`) }} />}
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
