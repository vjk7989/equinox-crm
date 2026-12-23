import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { lineAmount } from '../../functions/src/procurement/procLib'
import { fmtDate } from '../data/util'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button, IconButton } from '../ui/Button'
import { DataList, type DataColumn } from '../ui/DataList'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { FilterBar } from '../ui/FilterBar'
import { LoadError } from '../ui/LoadError'
import { Panel } from '../ui/Panel'
import { Select } from '../ui/Select'
import { Behind, HistoryList, ReasonDialog } from './parts'
import { blankLine, labelOf, money, personName, qtyText, reqDraftOf, reqPayload, send, STATUS, toPaise, useProcList, useWrite, type CatalogueItem, type LineDraft, type ListOf, type ReqDraft, type Requisition } from './procClient'

export const requisitionColumns = (list: ListOf<Requisition>): DataColumn<Requisition>[] => [
  { key: 'number', header: 'Number', render: row => row.number },
  { key: 'project', header: 'Project', render: row => labelOf(list.projects, row.projectId) },
  { key: 'needed', header: 'Needed by', render: row => fmtDate(row.neededBy) },
  { key: 'by', header: 'Raised by', render: row => personName(list.names, row.createdBy) },
  { key: 'total', header: 'Estimate', render: row => money(row.totalPaise) },
  { key: 'status', header: 'Status', render: row => <Badge tone={STATUS[row.status].tone}>{STATUS[row.status].label}</Badge> },
]

export function RequisitionsTab({ notify }: { notify: (message: string) => void }) {
  const list = useProcList<Requisition>('requisition')
  const items = useProcList<CatalogueItem>('item')
  const [status, setStatus] = useState('all')
  const [openId, setOpenId] = useState('')
  const [editing, setEditing] = useState<Requisition | 'new' | null>(null)
  const data = list.data
  if (list.error && !data) return <LoadError message="Couldn't load requisitions" detail={list.error} onRetry={list.reload} />
  const open = data?.rows.find(row => row.id === openId)
  const rows = (data?.rows ?? []).filter(row => status === 'all' || row.status === status)
  const add = data?.can.request ? { label: 'New requisition', onClick: () => setEditing('new') } : undefined
  const done = (message: string) => { notify(message); setEditing(null); list.reload() }
  return (
    <>
      <FilterBar label="Requisition filters">
        <Select compact label="Status" value={status} onChange={setStatus} options={[{ value: 'all', label: 'All' }, ...Object.entries(STATUS).map(([value, item]) => ({ value, label: item.label }))]} />
        {add && <Button variant="primary" icon={<Plus size={16} />} onClick={add.onClick}>{add.label}</Button>}
      </FilterBar>
      <Behind list={list} />
      {data?.more && <Banner tone="info">Only the newest 500 are listed.</Banner>}
      <DataList label="Requisitions" loading={!data} columns={data ? requisitionColumns(data) : []} rows={rows} rowKey={row => row.id} onOpen={row => setOpenId(row.id)}
        empty={{ message: status === 'all' ? 'No requisitions yet.' : 'No requisitions with this status.', action: add }} />
      {open && data && !editing && <RequisitionDialog requisition={open} list={data} stale={list.stale} onRefused={list.reload} onClose={() => setOpenId('')} onEdit={() => setEditing(open)} onDone={done} />}
      {editing && data && items.data && <RequisitionForm found={editing === 'new' ? undefined : editing} list={data} items={items.data.rows} onRefused={list.reload} onClose={() => setEditing(null)} onSaved={() => done('Saved as a draft')} />}
      {editing && !items.data && items.error && <Banner tone="bad" action={{ label: 'Try again', onClick: items.reload }}>{`Couldn't load the items: ${items.error}`}</Banner>}
    </>
  )
}

export function RequisitionDialog({ requisition, list, stale, onRefused, onClose, onEdit, onDone }: { requisition: Requisition; list: ListOf<Requisition>; stale?: boolean; onRefused?: () => void; onClose: () => void; onEdit: () => void; onDone: (message: string) => void }) {
  const { busy, error, run } = useWrite(onRefused)
  const [cancelling, setCancelling] = useState<number | null>(null)
  const mine = list.can.buy || requisition.createdBy === list.me
  const editable = mine && (requisition.status === 'draft' || requisition.status === 'rejected')
  const submit = async () => {
    if (await run('procRequisitionSubmit', { id: requisition.id, version: requisition.version })) onDone('Sent for approval')
  }
  return (
    <Dialog title={requisition.number} size="wide" onClose={onClose} busy={busy} footer={<>
      {mine && requisition.status !== 'cancelled' && <Button variant="danger" onClick={() => setCancelling(requisition.version)}>Cancel requisition</Button>}
      {editable && <Button onClick={onEdit}>Change</Button>}
      {mine && requisition.status === 'draft' && <Button variant="primary" busy={busy} disabled={stale} onClick={submit}>Send for approval</Button>}
    </>}>
      {error && <Banner tone="bad" refusal>{error}</Banner>}
      {requisition.status === 'rejected' && <Banner tone="bad">Rejected. Change it and send it again.</Banner>}
      <p><Badge tone={STATUS[requisition.status].tone}>{STATUS[requisition.status].label}</Badge> {labelOf(list.projects, requisition.projectId)}, needed by {fmtDate(requisition.neededBy)}, raised by {personName(list.names, requisition.createdBy)}</p>
      {requisition.note && <p>{requisition.note}</p>}
      <Panel title="Items">
        <ul className="proc-list">
          {requisition.lines.map(line => <li key={line.itemId}><span>{line.name}: {qtyText(list.settings.units, line.qty, line.unitId)} at {money(line.estRatePaise)}</span><b>{money(line.amountPaise)}</b></li>)}
          <li><span>Estimate, before GST</span><b>{money(requisition.totalPaise)}</b></li>
        </ul>
      </Panel>
      <Panel title="History"><HistoryList history={requisition.history} names={list.names} /></Panel>
      {cancelling !== null && <ReasonDialog title="Cancel requisition" action="Cancel requisition" danger onRefused={onRefused} onClose={() => setCancelling(null)}
        onSubmit={reason => send('procRequisitionCancel', { id: requisition.id, version: cancelling, reason })} onDone={() => { setCancelling(null); onDone('Requisition cancelled') }} />}
    </Dialog>
  )
}

const estimate = (line: LineDraft) => {
  const qty = Number(line.qty)
  const rate = toPaise(line.rate)
  return qty > 0 && rate ? lineAmount(qty, rate) : 0
}

export function RequisitionForm({ found, list, items, onRefused, onClose, onSaved }: { found?: Requisition; list: ListOf<Requisition>; items: CatalogueItem[]; onRefused?: () => void; onClose: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState<ReqDraft>(() => reqDraftOf(found))
  const { busy, error, setError, run } = useWrite(onRefused)
  const set = (patch: Partial<ReqDraft>) => setDraft(current => ({ ...current, ...patch }))
  const setLine = (index: number, patch: Partial<LineDraft>) => set({ lines: draft.lines.map((line, i) => (i === index ? { ...line, ...patch } : line)) })
  // A line's own item is offered even when it is not among the items read.
  const choosable = (line: LineDraft) => {
    const own = found?.lines.find(row => row.itemId === line.itemId && !items.some(item => item.id === row.itemId))
    return [...items.filter(item => item.active || item.id === line.itemId), ...(own ? [{ id: own.itemId, name: own.name, unitId: own.unitId }] : [])].sort((a, b) => a.name.localeCompare(b.name))
  }
  const save = async () => {
    const built = reqPayload(draft)
    if (built.error) return setError(built.error)
    if (await run('procRequisitionSave', { ...built.data, ...(found ? { id: found.id, version: found.version } : {}) })) onSaved()
  }
  return (
    <Dialog title={found ? `Change ${found.number}` : 'New requisition'} size="wide" onClose={onClose} busy={busy} footer={close => <><Button onClick={close}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save draft</Button></>}>
      {error && <Banner tone="bad" refusal>{error}</Banner>}
      {!items.length && <Banner tone="warn">There are no items yet. A buyer adds them under Items.</Banner>}
      <Field label="Project" required hint={found ? 'The project cannot change' : undefined}>
        <select value={draft.projectId} disabled={!!found} onChange={event => set({ projectId: event.target.value })}>
          <option value="">Choose…</option>
          {list.projects.filter(project => project.active || project.id === draft.projectId).map(project => <option key={project.id} value={project.id}>{project.label}</option>)}
        </select>
      </Field>
      <Field label="Needed by" required><input type="date" value={draft.neededBy} onChange={event => set({ neededBy: event.target.value })} /></Field>
      {draft.lines.map((line, index) => (
        <div key={index} className="proc-line">
          <Field label="Item" required>
            <select value={line.itemId} onChange={event => setLine(index, { itemId: event.target.value })}>
              <option value="">Choose…</option>
              {choosable(line).map(item => <option key={item.id} value={item.id}>{item.name} ({labelOf(list.settings.units, item.unitId)})</option>)}
            </select>
          </Field>
          <Field label="Quantity" required><input inputMode="decimal" value={line.qty} onChange={event => setLine(index, { qty: event.target.value })} /></Field>
          <Field label="Estimated rate (₹)" required hint={estimate(line) ? money(estimate(line)) : undefined}><input inputMode="decimal" value={line.rate} onChange={event => setLine(index, { rate: event.target.value })} /></Field>
          <IconButton label={`Remove line ${index + 1}`} icon={<Trash2 size={16} />} disabled={draft.lines.length === 1} onClick={() => set({ lines: draft.lines.filter((_, i) => i !== index) })} />
        </div>
      ))}
      <div className="proc-actions">
        <Button icon={<Plus size={16} />} onClick={() => set({ lines: [...draft.lines, blankLine()] })}>Add item</Button>
        <span>Estimate, before GST: <b>{money(draft.lines.reduce((sum, line) => sum + estimate(line), 0))}</b></span>
      </div>
      <Field label="Note"><textarea rows={3} maxLength={500} value={draft.note} onChange={event => set({ note: event.target.value })} /></Field>
    </Dialog>
  )
}
