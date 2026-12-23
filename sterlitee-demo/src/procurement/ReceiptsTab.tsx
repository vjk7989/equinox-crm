import { useState } from 'react'
import { Plus } from 'lucide-react'
import { allowedMilli, milli, takenOf } from '../../functions/src/procurement/procLib'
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
import { Behind, HistoryList, ReasonDialog } from './parts'
import { GRN_STATUS, labelOf, qtyText, quantity, send, todayIst, useProcList, useWrite, type Grn, type ListOf, type Order } from './procClient'

export function ReceiptsTab({ notify }: { notify: (message: string) => void }) {
  const list = useProcList<Grn>('grn')
  const orders = useProcList<Order>('order')
  const [openId, setOpenId] = useState('')
  const [editing, setEditing] = useState<Grn | 'new' | null>(null)
  const data = list.data
  if (list.error && !data) return <LoadError message="Couldn't load goods receipts" detail={list.error} onRetry={list.reload} />
  const open = data?.rows.find(row => row.id === openId)
  const columns: DataColumn<Grn>[] = data ? [
    { key: 'number', header: 'Number', render: row => row.number },
    { key: 'order', header: 'Order', render: row => row.orderNumber },
    { key: 'vendor', header: 'Vendor', render: row => row.vendorName },
    { key: 'store', header: 'Store', render: row => labelOf(data.settings.stores, row.storeId) },
    { key: 'on', header: 'Received', render: row => fmtDate(row.receivedOn) },
    { key: 'status', header: 'Status', render: row => <><Badge tone={GRN_STATUS[row.status].tone}>{GRN_STATUS[row.status].label}</Badge>{!!row.billId && <Badge tone="info">Billed</Badge>}</> },
  ] : []
  const add = data?.can.store ? { label: 'Receive goods', onClick: () => setEditing('new') } : undefined
  const done = (message: string) => { notify(message); setEditing(null); list.reload(); orders.reload() }
  return (
    <>
      {add && <FilterBar label="Receipt actions"><Button variant="primary" icon={<Plus size={16} />} onClick={add.onClick}>{add.label}</Button></FilterBar>}
      <Behind list={list} />
      {data?.more && <Banner tone="info">Only the newest 500 are listed.</Banner>}
      <DataList label="Goods receipts" loading={!data} columns={columns} rows={data?.rows ?? []} rowKey={row => row.id} onOpen={row => setOpenId(row.id)} empty={{ message: 'No goods received yet.', action: add }} />
      {open && data && !editing && <ReceiptDialog grn={open} list={data} stale={list.stale} onRefused={list.reload} onClose={() => setOpenId('')} onEdit={() => setEditing(open)} onDone={done} />}
      {editing && orders.error && <Banner tone="bad" action={{ label: 'Try again', onClick: orders.reload }}>{orders.error}</Banner>}
      {editing && data && orders.data && <ReceiptForm found={editing === 'new' ? undefined : editing} list={data} orders={orders.data.rows} onRefused={() => { list.reload(); orders.reload() }} onClose={() => setEditing(null)} onSaved={() => done('Receipt saved. Inspect it to put the goods into stock.')} />}
    </>
  )
}

export function ReceiptDialog({ grn, list, stale, onRefused, onClose, onEdit, onDone }: { grn: Grn; list: ListOf<Grn>; stale?: boolean; onRefused?: () => void; onClose: () => void; onEdit: () => void; onDone: (message: string) => void }) {
  const [inspecting, setInspecting] = useState(false)
  const [cancelling, setCancelling] = useState<number | null>(null)
  const stores = list.can.store && grn.status !== 'cancelled' && !grn.billId
  return (
    <Dialog title={grn.number} size="wide" onClose={onClose} footer={<>
      {stores && <Button variant="danger" onClick={() => setCancelling(grn.version)}>Cancel receipt</Button>}
      {stores && grn.status === 'received' && <Button onClick={onEdit}>Change</Button>}
      {list.can.store && grn.status === 'received' && <Button variant="primary" disabled={stale} onClick={() => setInspecting(true)}>Inspect</Button>}
    </>}>
      {grn.billId && <Banner tone="info">This receipt is billed, so it cannot be changed or cancelled.</Banner>}
      <p><Badge tone={GRN_STATUS[grn.status].tone}>{GRN_STATUS[grn.status].label}</Badge> {grn.vendorName}, order {grn.orderNumber}, {labelOf(list.settings.stores, grn.storeId)}, received {fmtDate(grn.receivedOn)}{grn.challanNo && `, challan ${grn.challanNo}`}</p>
      {grn.note && <p>{grn.note}</p>}
      <Panel title="Items">
        <ul className="proc-list">
          {grn.lines.map(line => (
            <li key={line.itemId}>
              <span>{line.name}: {qtyText(list.settings.units, line.receivedQty, line.unitId)} received{line.reason && `. ${line.reason}`}</span>
              {grn.status === 'inspected' && <Badge tone={line.acceptedQty < line.receivedQty ? 'warn' : 'good'}>{qtyText(list.settings.units, line.acceptedQty, line.unitId)} accepted</Badge>}
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title="History"><HistoryList history={grn.history} names={list.names} /></Panel>
      {inspecting && <InspectDialog grn={grn} list={list} onRefused={onRefused} onClose={() => setInspecting(false)} onSaved={() => { setInspecting(false); onDone('Inspected. Accepted goods are in stock.') }} />}
      {cancelling !== null && <ReasonDialog title="Cancel receipt" onRefused={onRefused} action="Cancel receipt" danger note={grn.status === 'inspected' ? 'The accepted goods leave stock again.' : undefined} onClose={() => setCancelling(null)}
        onSubmit={reason => send('procGrnCancel', { id: grn.id, version: cancelling, reason })} onDone={() => { setCancelling(null); onDone('Receipt cancelled') }} />}
    </Dialog>
  )
}

export function InspectDialog({ grn: latest, list, onRefused, onClose, onSaved }: { grn: Grn; list: ListOf<Grn>; onRefused?: () => void; onClose: () => void; onSaved: () => void }) {
  // The receipt as this opened: lines read later have nothing typed against them.
  const [grn] = useState(latest)
  const [lines, setLines] = useState(() => grn.lines.map(line => ({ itemId: line.itemId, accepted: String(line.receivedQty), reason: '' })))
  const { busy, error, setError, run } = useWrite(onRefused)
  const set = (index: number, patch: Partial<(typeof lines)[number]>) => setLines(current => current.map((line, i) => (i === index ? { ...line, ...patch } : line)))
  const save = async () => {
    const built = []
    for (const [index, line] of lines.entries()) {
      const { name, receivedQty } = grn.lines[index]
      const accepted = quantity(line.accepted, true)
      if (accepted === null || accepted > receivedQty) return setError(`Accepted ${name} is 0 to ${receivedQty}`)
      if (accepted < receivedQty && !line.reason.trim()) return setError(`Say why some ${name} is rejected`)
      built.push({ itemId: line.itemId, acceptedQty: accepted, reason: line.reason.trim() })
    }
    if (await run('procGrnInspect', { id: grn.id, version: grn.version, lines: built })) onSaved()
  }
  return (
    <Dialog title={`Inspect ${grn.number}`} top onClose={onClose} busy={busy} footer={close => <><Button onClick={close}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save inspection</Button></>}>
      {error && <Banner tone="bad" refusal>{error}</Banner>}
      {grn.lines.map((line, index) => (
        <Panel key={line.itemId} title={`${line.name}: ${qtyText(list.settings.units, line.receivedQty, line.unitId)} received`}>
          <Field label="Accepted" required><input inputMode="decimal" value={lines[index].accepted} onChange={event => set(index, { accepted: event.target.value })} /></Field>
          <Field label="Why any is rejected"><textarea rows={2} maxLength={500} value={lines[index].reason} onChange={event => set(index, { reason: event.target.value })} /></Field>
        </Panel>
      ))}
    </Dialog>
  )
}

export function ReceiptForm({ found, list, orders, onRefused, onClose, onSaved }: { found?: Grn; list: ListOf<Grn>; orders: Order[]; onRefused?: () => void; onClose: () => void; onSaved: () => void }) {
  const [orderId, setOrderId] = useState(found?.orderId ?? '')
  const [storeId, setStoreId] = useState(found?.storeId ?? '')
  const [receivedOn, setReceivedOn] = useState(found?.receivedOn ?? todayIst())
  const [challanNo, setChallanNo] = useState(found?.challanNo ?? '')
  const [note, setNote] = useState(found?.note ?? '')
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries((found?.lines ?? []).map(line => [line.itemId, String(line.receivedQty)])))
  const { busy, error, setError, run } = useWrite(onRefused)
  const order = orders.find(row => row.id === orderId)
  const approved = orders.filter(row => row.status === 'approved' || row.id === found?.orderId)
  // What the order's other receipts already took, counted as the server counts it.
  const taken = takenOf(list.rows.filter(row => row.orderId === orderId && row.id !== found?.id))
  const over = order?.lines.filter(line => {
    const given = quantity(qty[line.itemId] ?? '')
    return given !== null && milli(given) > allowedMilli(line.qty, list.settings) - (taken.get(line.itemId) ?? 0)
  }) ?? []
  const save = async () => {
    if (!order || !storeId || !receivedOn) return setError('Choose the order, the store and the date')
    const lines = []
    for (const line of order.lines.filter(row => qty[row.itemId]?.trim())) {
      const given = quantity(qty[line.itemId])
      if (given === null) return setError(`Give a quantity above zero for ${line.name}`)
      lines.push({ itemId: line.itemId, qty: given })
    }
    if (!lines.length) return setError('Enter what arrived')
    if (await run('procGrnSave', { orderId, storeId, receivedOn, challanNo: challanNo.trim(), note: note.trim(), lines, ...(found ? { id: found.id, version: found.version } : {}) })) onSaved()
  }
  return (
    <Dialog title={found ? `Change ${found.number}` : 'Receive goods'} onClose={onClose} busy={busy} footer={close => <><Button onClick={close}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save receipt</Button></>}>
      {error && <Banner tone="bad" refusal>{error}</Banner>}
      {!approved.length && <Banner tone="warn">Goods are received against an approved order. There is none yet.</Banner>}
      <Field label="Purchase order" required>
        <select value={orderId} disabled={!!found} onChange={event => { setOrderId(event.target.value); setQty({}) }}>
          <option value="">Choose…</option>
          {approved.map(row => <option key={row.id} value={row.id}>{row.number}: {row.vendorName}</option>)}
        </select>
      </Field>
      <Field label="Store" required>
        <select value={storeId} onChange={event => setStoreId(event.target.value)}>
          <option value="">Choose…</option>
          {list.settings.stores.filter(row => row.active || row.id === storeId).map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
        </select>
      </Field>
      <Field label="Received on" required><input type="date" max={todayIst()} value={receivedOn} onChange={event => setReceivedOn(event.target.value)} /></Field>
      <Field label="Challan number"><input maxLength={60} value={challanNo} onChange={event => setChallanNo(event.target.value)} /></Field>
      {order && list.more && <Banner tone="info">Only the newest 500 receipts are read, so what was already received may be higher.</Banner>}
      {order?.lines.map(line => (
        <Field key={line.itemId} label={`${line.name}: how much arrived`} hint={`Ordered ${qtyText(list.settings.units, line.qty, line.unitId)}, already received ${qtyText(list.settings.units, (taken.get(line.itemId) ?? 0) / 1000, line.unitId)}, still to come ${qtyText(list.settings.units, Math.max(0, milli(line.qty) - (taken.get(line.itemId) ?? 0)) / 1000, line.unitId)}`}>
          <input inputMode="decimal" value={qty[line.itemId] ?? ''} onChange={event => setQty(current => ({ ...current, [line.itemId]: event.target.value }))} />
        </Field>
      ))}
      {!!over.length && <Banner tone="warn">More than the order allows: {over.map(line => line.name).join(', ')}. The receipt will be refused.</Banner>}
      <Field label="Note"><textarea rows={2} maxLength={500} value={note} onChange={event => setNote(event.target.value)} /></Field>
    </Dialog>
  )
}
