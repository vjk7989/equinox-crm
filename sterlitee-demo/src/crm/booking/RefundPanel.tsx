import { useState } from 'react'
import { where } from 'firebase/firestore'
import { Badge, type BadgeTone } from '../../ui/Badge'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { DataList, type DataColumn } from '../../ui/DataList'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Panel } from '../../ui/Panel'
import { Select } from '../../ui/Select'
import { StatTile } from '../../ui/StatTile'
import { activeItems } from '../../../functions/src/crm/listsLib'
import { mayFinance } from '../../../functions/src/crm/financeSettingsLib'
import { istDate, toPaise } from '../../../functions/src/crm/moneyLib'
import { inrExact } from '../../data/util'
import { OPEN_REFUNDS, quoteRefund, refundRecord, refundRequest, useCollection, type Row } from '../receivablesClient'
import type { BookingPanelProps } from './bookingClient'

const rupees = (paise: number) => inrExact(paise / 100)
const STATUS_TONE: Record<string, BadgeTone> = { requested: 'warn', approved: 'info', paid: 'good', cancelled: 'mute' }
const STATUS_LABEL: Record<string, string> = { requested: 'Waiting for approval', approved: 'Approved, not paid', paid: 'Paid', cancelled: 'Cancelled' }

type ViewProps = BookingPanelProps & { receipts: Row[]; refunds: Row[]; loading?: boolean; failed?: boolean; retry?: () => void }

// Returns the field errors for a refund request; empty means it can be sent. A blank amount asks for everything refundable.
export function refundProblems(form: { reason: string; amount: string; stageKey: string }, byStage: boolean, refundablePaise: number): Record<string, string> {
  const problems: Record<string, string> = {}
  if (!form.reason.trim()) problems.reason = 'Give a reason'
  if (byStage && !form.stageKey) problems.stageKey = 'Pick the stage'
  if (form.amount.trim()) {
    try {
      const paise = toPaise(form.amount)
      if (paise <= 0) problems.amount = 'Amount must be more than 0'
      else if (paise > refundablePaise) problems.amount = `At most ${rupees(refundablePaise)} can be refunded`
    } catch (error) {
      problems.amount = error instanceof Error ? error.message : 'Amount is not valid'
    }
  }
  return problems
}

export function RefundView({ booking, settings, role, receipts, refunds, loading, failed, retry }: ViewProps) {
  const finance = settings.finance
  const byStage = finance.refund.kind === 'by-stage'
  const stages = finance.refund.byStage
  const [form, setForm] = useState({ stageKey: stages[0]?.stageKey ?? '', amount: '', reason: '' })
  const [shown, setShown] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [paying, setPaying] = useState<Row | null>(null)
  const canView = mayFinance(role.id, 'viewFinance', finance)
  const canRequest = mayFinance(role.id, 'requestRefund', finance)
  const canRecord = mayFinance(role.id, 'recordRefund', finance)
  const set = (patch: Partial<typeof form>) => setForm(current => ({ ...current, ...patch }))

  if (!canView) return <Panel title="Refund"><Banner tone="warn">You do not have access to refunds.</Banner></Panel>
  if (booking.status !== 'cancelled') return <Panel title="Refund"><Banner tone="info">Only a cancelled booking can be refunded. Cancel the booking from the Overview tab first.</Banner></Panel>

  const quoted = quoteRefund(booking.agreedValuePaise, receipts, refunds, finance, form.stageKey)
  const quote = quoted.ok ? quoted.quote : null
  const open = refunds.some(item => OPEN_REFUNDS.includes(String(item.status)))
  const problems = refundProblems(form, byStage, quote?.refundablePaise ?? 0)
  const shownProblem = (key: string) => (shown ? problems[key] : undefined)

  const submit = async () => {
    setShown(true)
    if (Object.keys(problems).length || !quote) return
    setBusy(true)
    setError('')
    const result = await refundRequest({ bookingId: booking.id, stageKey: form.stageKey, reason: form.reason.trim(), ...(form.amount.trim() ? { amount: form.amount } : {}) })
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    setNotice('Refund sent for approval')
    setForm(current => ({ ...current, amount: '', reason: '' }))
    setShown(false)
  }

  const columns: DataColumn<Row>[] = [
    { key: 'number', header: 'Refund', render: refund => String(refund.number || refund.id) },
    { key: 'amount', header: 'Amount', render: refund => rupees(Number(refund.amountPaise) || 0) },
    { key: 'status', header: 'Status', render: refund => <Badge tone={STATUS_TONE[String(refund.status)] ?? 'mute'}>{STATUS_LABEL[String(refund.status)] ?? String(refund.status ?? '')}</Badge> },
    { key: 'reason', header: 'Reason', render: refund => String(refund.reason ?? '') },
    { key: 'paid', header: 'Paid on', render: refund => String(refund.paidOn ?? '') },
    ...(canRecord ? [{ key: 'actions', header: '', render: (refund: Row) => (refund.status === 'approved' ? <Button size="sm" variant="primary" onClick={() => setPaying(refund)}>Record payment</Button> : null) }] : []),
  ]

  return (
    <Panel title="Refund">
      {notice && <Banner tone="good">{notice}</Banner>}
      {failed && <Banner tone="bad" action={retry ? { label: 'Retry', onClick: retry } : undefined}>Could not load receipts or refunds.</Banner>}
      {quoted.ok === false && <Banner tone="warn">{quoted.error}</Banner>}
      {quote && (
        <>
          <div className="stat-grid">
            <StatTile label="Received (excl. TDS)" value={rupees(quote.receivedPaise)} />
            <StatTile label="Charge kept" value={rupees(quote.chargePaise)} />
            <StatTile label="Already refunded or requested" value={rupees(quote.refundedPaise)} />
            <StatTile label="Refundable" value={rupees(quote.refundablePaise)} />
          </div>
          {quote.tdsPaise > 0 && <p>TDS deposited by buyer: {rupees(quote.tdsPaise)}, not refunded.</p>}
        </>
      )}
      {canRequest && (
        <>
          {error && <Banner tone="bad">{error}</Banner>}
          {open && <Banner tone="info">This booking already has an open refund. Request another once it is paid or cancelled.</Banner>}
          {byStage && <Select label="Stage" value={form.stageKey} onChange={stageKey => set({ stageKey })} options={stages.map(item => ({ value: item.stageKey, label: item.stageKey }))} />}
          <Field label="Amount (INR)" hint="Leave blank to refund everything refundable" error={shownProblem('amount')}><input inputMode="decimal" value={form.amount} onChange={event => set({ amount: event.target.value })} /></Field>
          <Field label="Reason" required error={shownProblem('reason')}><textarea rows={3} maxLength={500} value={form.reason} onChange={event => set({ reason: event.target.value })} /></Field>
          <Button variant="primary" busy={busy} disabled={open || !quote || quote.refundablePaise <= 0} onClick={submit}>Request refund</Button>
        </>
      )}
      <DataList label="Refunds" rows={refunds} columns={columns} rowKey={refund => refund.id} loading={loading} error={failed ? { message: 'Could not load refunds', onRetry: retry ?? (() => undefined) } : undefined} empty={{ message: 'No refunds yet.' }} />
      {paying && <RecordRefundDialog refund={paying} settings={settings} onClose={() => setPaying(null)} onDone={number => { setPaying(null); setNotice(`Refund ${number} recorded`) }} />}
    </Panel>
  )
}

type RecordProps = { refund: Row; settings: BookingPanelProps['settings']; onClose: () => void; onDone: (number: string) => void }

function RecordRefundDialog({ refund, settings, onClose, onDone }: RecordProps) {
  const today = istDate()
  const modes = activeItems(settings.lists.paymentModes)
  const [form, setForm] = useState({ mode: modes[0]?.id ?? '', reference: '', paidOn: today })
  const [shown, setShown] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<typeof form>) => setForm(current => ({ ...current, ...patch }))
  const problems: Record<string, string> = { ...(form.mode ? {} : { mode: 'Pick a mode' }), ...(form.paidOn ? (form.paidOn > today ? { paidOn: 'The date cannot be in the future' } : {}) : { paidOn: 'Date is required' }) }

  const submit = async () => {
    setShown(true)
    if (Object.keys(problems).length) return
    setBusy(true)
    setError('')
    const result = await refundRecord({ refundId: refund.id, mode: form.mode, reference: form.reference.trim(), paidOn: form.paidOn })
    setBusy(false)
    if (result.ok) onDone(result.data.number)
    else setError(result.error)
  }

  return (
    <Dialog title={`Record refund payment of ${rupees(Number(refund.amountPaise) || 0)}`} onClose={onClose} busy={busy}
      footer={requestClose => <><Button onClick={requestClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={submit}>Record payment</Button></>}>
      {error && <Banner tone="bad">{error}</Banner>}
      <Select label="Mode" value={form.mode} onChange={mode => set({ mode })} options={modes.map(item => ({ value: item.id, label: item.label }))} />
      <Field label="Reference"><input value={form.reference} onChange={event => set({ reference: event.target.value })} /></Field>
      <Field label="Paid on" required error={shown ? problems.paidOn : undefined}><input type="date" max={today} value={form.paidOn} onChange={event => set({ paidOn: event.target.value })} /></Field>
    </Dialog>
  )
}

export function RefundPanel(props: BookingPanelProps) {
  const id = String(props.booking.id)
  const receipts = useCollection('crm_receipts', id, () => [where('bookingId', '==', id)])
  const refunds = useCollection('crm_refunds', id, () => [where('bookingId', '==', id)])
  return <RefundView {...props} receipts={receipts.rows} refunds={refunds.rows} loading={receipts.loading || refunds.loading} failed={receipts.failed || refunds.failed} retry={() => { receipts.retry(); refunds.retry() }} />
}
