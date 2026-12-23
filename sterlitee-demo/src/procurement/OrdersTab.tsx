import { useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { callFn } from '../crm/receivablesClient'
import { fmtDate } from '../data/util'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList, type DataColumn } from '../ui/DataList'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { FilterBar } from '../ui/FilterBar'
import { LoadError } from '../ui/LoadError'
import { Panel } from '../ui/Panel'
import { Select } from '../ui/Select'
import { Behind, HistoryList, ReasonDialog } from './parts'
import { labelOf, money, orderPayload, qtyText, send, STATUS, useCallable, useProcList, useWrite, type CatalogueItem, type ListOf, type Order, type OrderDraft, type PriceAlert, type Quote, type Requisition, type Rfq, type VendorRow } from './procClient'

export const PriceWarning = ({ alerts }: { alerts: PriceAlert[] }) => (alerts.length ? (
  <Banner tone="warn">Price up: {alerts.map(alert => `${alert.name} ${money(alert.ratePaise)}, ${alert.upPct}% above ${money(alert.lastPaise)} on ${alert.lastOrder} (${alert.vendorName})`).join('; ')}</Banner>
) : null)

export function OrdersTab({ notify }: { notify: (message: string) => void }) {
  const list = useProcList<Order>('order')
  const requisitions = useProcList<Requisition>('requisition')
  const rfqs = useProcList<Rfq>('rfq')
  const vendors = useCallable<{ rows: VendorRow[] }>('procVendorList', {})
  const items = useProcList<CatalogueItem>('item')
  const [status, setStatus] = useState('all')
  const [openId, setOpenId] = useState('')
  const [editing, setEditing] = useState<Order | 'new' | null>(null)
  const data = list.data
  if (list.error && !data) return <LoadError message="Couldn't load purchase orders" detail={list.error} onRetry={list.reload} />
  const open = data?.rows.find(row => row.id === openId)
  const columns: DataColumn<Order>[] = data ? [
    { key: 'number', header: 'Number', render: row => row.number },
    { key: 'vendor', header: 'Vendor', render: row => row.vendorName },
    { key: 'project', header: 'Project', render: row => labelOf(data.projects, row.projectId) },
    { key: 'due', header: 'Delivery by', render: row => fmtDate(row.deliveryDate) },
    { key: 'total', header: 'Total', render: row => money(row.totalPaise) },
    { key: 'status', header: 'Status', render: row => <><Badge tone={STATUS[row.status].tone}>{STATUS[row.status].label}</Badge>{!!row.priceAlerts?.length && <Badge tone="warn">Price up</Badge>}</> },
  ] : []
  const add = data?.can.buy ? { label: 'New order', onClick: () => setEditing('new') } : undefined
  const rows = (data?.rows ?? []).filter(row => status === 'all' || row.status === status)
  const loadProblem = requisitions.error || rfqs.error || vendors.error || items.error
  const done = (message: string) => { notify(message); setEditing(null); list.reload() }
  return (
    <>
      <FilterBar label="Order filters">
        <Select compact label="Status" value={status} onChange={setStatus} options={[{ value: 'all', label: 'All' }, ...Object.entries(STATUS).map(([value, item]) => ({ value, label: item.label }))]} />
        {add && <Button variant="primary" icon={<Plus size={16} />} onClick={add.onClick}>{add.label}</Button>}
      </FilterBar>
      <Behind list={list} />
      {data?.more && <Banner tone="info">Only the newest 500 are listed.</Banner>}
      <DataList label="Purchase orders" loading={!data} columns={columns} rows={rows} rowKey={row => row.id} onOpen={row => setOpenId(row.id)}
        empty={{ message: status === 'all' ? 'No purchase orders yet.' : 'No orders with this status.', action: add }} />
      {open && data && !editing && <OrderDialog order={open} list={data} stale={list.stale} onRefused={list.reload} onClose={() => setOpenId('')} onEdit={() => setEditing(open)} onDone={done} />}
      {editing && loadProblem && <Banner tone="bad" action={{ label: 'Try again', onClick: () => { requisitions.reload(); rfqs.reload(); vendors.reload(); items.reload() } }}>{loadProblem}</Banner>}
      {editing && data && requisitions.data && rfqs.data && vendors.data && items.data && (
        <OrderForm found={editing === 'new' ? undefined : editing} list={data} requisitions={requisitions.data.rows} rfqs={rfqs.data.rows} vendors={vendors.data.rows} items={items.data.rows} onRefused={list.reload}
          onClose={() => setEditing(null)} onSaved={alerts => done(alerts.length ? 'Saved. Some prices are up: open the order to see.' : 'Order saved')} />
      )}
    </>
  )
}

export function OrderDialog({ order, list, stale, onRefused, onClose, onEdit, onDone }: { order: Order; list: ListOf<Order>; stale?: boolean; onRefused?: () => void; onClose: () => void; onEdit: () => void; onDone: (message: string) => void }) {
  const { busy, error, setError, run } = useWrite(onRefused)
  const [cancelling, setCancelling] = useState<number | null>(null)
  const [versions, setVersions] = useState<(Order & { at: string })[] | null>(null)
  const buys = list.can.buy && order.status !== 'cancelled'
  const submit = async () => {
    if (await run('procOrderSubmit', { id: order.id, version: order.version })) onDone('Sent for approval')
  }
  const earlier = async () => {
    const result = await callFn<{ rows: (Order & { at: string })[] }>('procOrderVersions', { id: order.id })
    if (result.ok) setVersions(result.data.rows)
    else setError(result.error)
  }
  return (
    <Dialog title={order.number} size="wide" onClose={onClose} busy={busy} footer={<>
      {buys && <Button variant="danger" onClick={() => setCancelling(order.version)}>Cancel order</Button>}
      {buys && order.status !== 'pending-approval' && <Button onClick={onEdit}>Amend</Button>}
      {buys && order.status === 'draft' && <Button variant="primary" busy={busy} disabled={stale} onClick={submit}>Send for approval</Button>}
    </>}>
      {error && <Banner tone="bad" refusal>{error}</Banner>}
      {order.status === 'rejected' && <Banner tone="bad">Rejected. Amend it and send it again.</Banner>}
      <PriceWarning alerts={order.priceAlerts ?? []} />
      <p><Badge tone={STATUS[order.status].tone}>{STATUS[order.status].label}</Badge> {order.vendorName}, {labelOf(list.projects, order.projectId)}, delivery by {fmtDate(order.deliveryDate)}, revision {order.revision}</p>
      <Panel title="Items">
        <ul className="proc-list">
          {order.lines.map(line => <li key={line.itemId}><span>{line.name}: {qtyText(list.settings.units, line.qty, line.unitId)} at {money(line.ratePaise)}, GST {line.gstRateBp / 100}%</span><b>{money(line.amountPaise)}</b></li>)}
          <li><span>Before GST</span><b>{money(order.taxablePaise)}</b></li>
          <li><span>GST</span><b>{money(order.tax.cgst + order.tax.sgst + order.tax.igst)}</b></li>
          <li><span>Total</span><b>{money(order.totalPaise)}</b></li>
        </ul>
      </Panel>
      {order.terms && <Panel title="Terms"><p>{order.terms}</p></Panel>}
      <Panel title="History"><HistoryList history={order.history} names={list.names} /></Panel>
      {!versions && order.revision > 1 && <Button onClick={earlier}>Show earlier revisions</Button>}
      {versions && (
        <Panel title="Revisions">
          <ul className="proc-list">{versions.map(row => <li key={row.revision}><span>Revision {row.revision}: {row.vendorName}, {row.lines.map(line => `${line.name} ${qtyText(list.settings.units, line.qty, line.unitId)} at ${money(line.ratePaise)}`).join('; ')}</span><b>{money(row.totalPaise)}</b></li>)}</ul>
        </Panel>
      )}
      {cancelling !== null && <ReasonDialog title="Cancel order" action="Cancel order" danger onRefused={onRefused} onClose={() => setCancelling(null)}
        onSubmit={reason => send('procOrderCancel', { id: order.id, version: cancelling, reason })} onDone={() => { setCancelling(null); onDone('Order cancelled') }} />}
    </Dialog>
  )
}

// The requisition's lines, filled from the order being amended, or for a new order from the chosen quote.
export function orderDraftOf(requisition: Requisition | undefined, found?: Order, quote?: Quote, items: CatalogueItem[] = []): OrderDraft {
  return {
    requisitionId: found?.requisitionId ?? requisition?.id ?? '', vendorId: found?.vendorId ?? quote?.vendorId ?? '', rfqId: found?.rfqId ?? '', deliveryDate: found?.deliveryDate ?? '', terms: found?.terms ?? '',
    // An order whose requisition is not among those read keeps its own lines.
    lines: (requisition?.lines ?? found?.lines.map(line => ({ ...line, estRatePaise: line.ratePaise })) ?? []).map(line => {
      const ordered = found?.lines.find(row => row.itemId === line.itemId)
      const quoted = quote?.lines.find(row => row.itemId === line.itemId)
      const rate = ordered?.ratePaise ?? quoted?.ratePaise ?? line.estRatePaise
      const gst = ordered?.gstRateBp ?? quoted?.gstRateBp ?? items.find(row => row.id === line.itemId)?.gstRateBp ?? 0
      return { itemId: line.itemId, name: line.name, unitId: line.unitId, qty: found ? (ordered ? String(ordered.qty) : '') : String(line.qty), rate: String(rate / 100), gst: String(gst / 100) }
    }),
  }
}

export function OrderForm({ found, list, requisitions, rfqs, vendors, items, onRefused, onClose, onSaved }: {
  found?: Order; items: CatalogueItem[]; list: ListOf<Order>; requisitions: Requisition[]; rfqs: Rfq[]; vendors: VendorRow[]; onRefused?: () => void; onClose: () => void; onSaved: (alerts: PriceAlert[]) => void
}) {
  const [draft, setDraft] = useState<OrderDraft>(() => orderDraftOf(requisitions.find(row => row.id === found?.requisitionId), found))
  const { busy, error, setError, run } = useWrite(onRefused)
  const set = (patch: Partial<OrderDraft>) => setDraft(current => ({ ...current, ...patch }))
  const setLine = (index: number, patch: Partial<OrderDraft['lines'][number]>) => set({ lines: draft.lines.map((line, i) => (i === index ? { ...line, ...patch } : line)) })
  const picked = useRef('')
  const choose = async (id: string) => {
    picked.current = id
    setError('')
    const requisition = requisitions.find(row => row.id === id)
    setDraft(orderDraftOf(requisition, undefined, undefined, items))
    // A quote request already decided for it brings the vendor and the quoted rates.
    const rfq = rfqs.find(row => row.requisitionId === id && row.status === 'awarded')
    if (!requisition || !rfq) return
    const result = await callFn<{ quotes: Quote[] }>('procRfqGet', { id: rfq.id })
    // A later choice has the form now.
    if (picked.current !== id) return
    if (!result.ok) return setError(result.error)
    const quote = result.data.quotes.find(row => row.id === rfq.selection?.quoteId)
    if (quote) setDraft({ ...orderDraftOf(requisition, undefined, quote, items), rfqId: rfq.id })
  }
  const save = async () => {
    const built = orderPayload(draft)
    if (built.error) return setError(built.error)
    const saved = await run<{ priceAlerts?: PriceAlert[] }>('procOrderSave', { ...built.data, ...(found ? { id: found.id, version: found.version } : {}) })
    if (saved) onSaved(saved.priceAlerts ?? [])
  }
  const approved = requisitions.filter(row => row.status === 'approved' || row.id === found?.requisitionId)
  return (
    <Dialog title={found ? `Amend ${found.number}` : 'New order'} size="wide" onClose={onClose} busy={busy} footer={close => <><Button onClick={close}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save draft</Button></>}>
      {error && <Banner tone="bad" refusal>{error}</Banner>}
      {found?.status === 'approved' && <Banner tone="warn">A change of vendor, quantity or rate needs approval again.</Banner>}
      {!approved.length && <Banner tone="warn">An order needs an approved requisition. There is none yet.</Banner>}
      <Field label="Requisition" required>
        <select value={draft.requisitionId} disabled={!!found} onChange={event => void choose(event.target.value)}>
          <option value="">Choose…</option>
          {found && !approved.some(row => row.id === found.requisitionId) && <option value={found.requisitionId}>The requisition of {found.number}</option>}
          {approved.map(row => <option key={row.id} value={row.id}>{row.number}: {labelOf(list.projects, row.projectId)}, {row.lines.map(line => line.name).join(', ')}</option>)}
        </select>
      </Field>
      <Field label="Vendor" required hint={draft.rfqId ? 'The vendor chosen in the quote request' : undefined}>
        <select value={draft.vendorId} onChange={event => set({ vendorId: event.target.value, rfqId: '' })}>
          <option value="">Choose…</option>
          {vendors.filter(row => !row.archived || row.id === draft.vendorId).map(row => <option key={row.id} value={row.id}>{row.name}{row.kycState !== 'approved' ? ' (KYC not checked)' : ''}</option>)}
        </select>
      </Field>
      {draft.lines.map((line, index) => (
        <Panel key={line.itemId} title={`${line.name} (${labelOf(list.settings.units, line.unitId)})`}>
          <div className="proc-trio">
            <Field label="Quantity" hint="Blank leaves it out"><input inputMode="decimal" value={line.qty} onChange={event => setLine(index, { qty: event.target.value })} /></Field>
            <Field label="Rate (₹)" required><input inputMode="decimal" value={line.rate} onChange={event => setLine(index, { rate: event.target.value })} /></Field>
            <Field label="GST (%)" required><input inputMode="decimal" value={line.gst} onChange={event => setLine(index, { gst: event.target.value })} /></Field>
          </div>
        </Panel>
      ))}
      <Field label="Delivery due" required><input type="date" value={draft.deliveryDate} onChange={event => set({ deliveryDate: event.target.value })} /></Field>
      <Field label="Terms"><textarea rows={3} maxLength={2000} value={draft.terms} onChange={event => set({ terms: event.target.value })} /></Field>
    </Dialog>
  )
}
