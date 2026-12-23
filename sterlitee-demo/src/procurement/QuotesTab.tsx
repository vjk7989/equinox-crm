import { useState } from 'react'
import { Plus } from 'lucide-react'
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
import { SkeletonCards } from '../ui/Skeleton'
import { Behind, HistoryList, ReasonDialog } from './parts'
import { labelOf, money, personName, qtyText, quoteDraftOf, quotePayload, RFQ_STATUS, send, useCallable, useProcList, useWrite, type CatalogueItem, type ListOf, type Quote, type QuoteDraft, type Requisition, type Rfq, type VendorRow } from './procClient'

type Notify = (message: string) => void

export function QuotesTab({ notify }: { notify: Notify }) {
  const list = useProcList<Rfq>('rfq')
  const requisitions = useProcList<Requisition>('requisition')
  const vendors = useCallable<{ rows: VendorRow[] }>('procVendorList', {})
  const [openId, setOpenId] = useState('')
  const [asking, setAsking] = useState(false)
  const data = list.data
  if (list.error && !data) return <LoadError message="Couldn't load quote requests" detail={list.error} onRetry={list.reload} />
  const open = data?.rows.find(row => row.id === openId)
  if (open && data) return <Comparison rfq={open} list={data} vendors={vendors.data?.rows ?? []} stale={list.stale} notify={notify} onBack={() => setOpenId('')} onChanged={list.reload} />
  const columns: DataColumn<Rfq>[] = data ? [
    { key: 'number', header: 'Number', render: row => row.number },
    { key: 'project', header: 'Project', render: row => labelOf(data.projects, row.projectId) },
    { key: 'vendors', header: 'Vendors asked', render: row => row.vendorIds.length },
    { key: 'due', header: 'Quotes due', render: row => fmtDate(row.dueDate) },
    { key: 'status', header: 'Status', render: row => <Badge tone={RFQ_STATUS[row.status].tone}>{RFQ_STATUS[row.status].label}</Badge> },
  ] : []
  const add = data?.can.buy ? { label: 'Ask for quotes', onClick: () => setAsking(true) } : undefined
  const loadProblem = requisitions.error || vendors.error
  return (
    <>
      {add && <FilterBar label="Quote request actions"><Button variant="primary" icon={<Plus size={16} />} onClick={add.onClick}>{add.label}</Button></FilterBar>}
      <Behind list={list} />
      {data?.more && <Banner tone="info">Only the newest 500 are listed.</Banner>}
      <DataList label="Quote requests" loading={!data} columns={columns} rows={data?.rows ?? []} rowKey={row => row.id} onOpen={row => setOpenId(row.id)} empty={{ message: 'No quote requests yet.', action: add }} />
      {asking && loadProblem && <Banner tone="bad" action={{ label: 'Try again', onClick: () => { requisitions.reload(); vendors.reload() } }}>{loadProblem}</Banner>}
      {asking && data && requisitions.data && vendors.data && (
        <RfqForm requisitions={requisitions.data.rows.filter(row => row.status === 'approved')} vendors={vendors.data.rows.filter(row => !row.archived)} list={data} onRefused={list.reload}
          onClose={() => setAsking(false)} onSaved={id => { setAsking(false); setOpenId(id); notify('Quote request made'); list.reload() }} />
      )}
    </>
  )
}

export function RfqForm({ requisitions, vendors, list, onRefused, onClose, onSaved }: { requisitions: Requisition[]; vendors: VendorRow[]; list: ListOf<Rfq>; onRefused?: () => void; onClose: () => void; onSaved: (id: string) => void }) {
  const [requisitionId, setRequisitionId] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [chosen, setChosen] = useState<string[]>([])
  const { busy, error, setError, run } = useWrite(onRefused)
  const save = async () => {
    if (!requisitionId || !dueDate || !chosen.length) return setError('Choose a requisition, a due date and at least one vendor')
    const saved = await run<{ id: string }>('procRfqSave', { requisitionId, dueDate, vendorIds: chosen })
    if (saved) onSaved(saved.id)
  }
  return (
    <Dialog title="Ask for quotes" onClose={onClose} busy={busy} footer={close => <><Button onClick={close}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Make request</Button></>}>
      {error && <Banner tone="bad" refusal>{error}</Banner>}
      {!requisitions.length && <Banner tone="warn">Quotes are asked for an approved requisition. There is none yet.</Banner>}
      <Field label="Requisition" required>
        <select value={requisitionId} onChange={event => setRequisitionId(event.target.value)}>
          <option value="">Choose…</option>
          {requisitions.map(row => <option key={row.id} value={row.id}>{row.number}: {labelOf(list.projects, row.projectId)}, {row.lines.map(line => line.name).join(', ')}</option>)}
        </select>
      </Field>
      <Field label="Quotes due by" required><input type="date" value={dueDate} onChange={event => setDueDate(event.target.value)} /></Field>
      <Panel title="Vendors to ask">
        {vendors.map(vendor => (
          <label key={vendor.id} className="chk-row">
            <input type="checkbox" checked={chosen.includes(vendor.id)} onChange={event => setChosen(event.target.checked ? [...chosen, vendor.id] : chosen.filter(id => id !== vendor.id))} />
            {vendor.name}{vendor.kycState !== 'approved' && <Badge tone="warn">KYC not checked</Badge>}
          </label>
        ))}
        {!vendors.length && <p>No vendors yet. Add them under Payables.</p>}
      </Panel>
    </Dialog>
  )
}

export function Comparison({ rfq, list, vendors, stale, notify, onBack, onChanged }: { rfq: Rfq; list: ListOf<Rfq>; vendors: VendorRow[]; stale?: boolean; notify: Notify; onBack: () => void; onChanged: () => void }) {
  const found = useCallable<{ rfq: Rfq; quotes: Quote[] }>('procRfqGet', { id: rfq.id })
  const items = useProcList<CatalogueItem>('item')
  const [entering, setEntering] = useState('')
  const [choosing, setChoosing] = useState<(Quote & { rfqVersion: number }) | null>(null)
  const [cancelling, setCancelling] = useState<number | null>(null)
  const reread = () => { found.reload(); onChanged() }
  const cancel = useWrite(reread)
  const buys = list.can.buy && rfq.status === 'open'
  const changed = (message: string) => { setEntering(''); setChoosing(null); setCancelling(null); notify(message); reread() }
  const quotes = found.data?.quotes ?? []
  const silent = rfq.vendorIds.filter(id => !quotes.some(quote => quote.vendorId === id))
  const nameOf = (id: string) => vendors.find(vendor => vendor.id === id)?.name ?? quotes.find(quote => quote.vendorId === id)?.vendorName ?? 'Vendor'
  const version = found.data?.rfq.version ?? rfq.version
  return (
    <>
      <div className="proc-actions">
        <Button onClick={onBack}>Back to the list</Button>
        {buys && <Button variant="danger" onClick={() => setCancelling(version)}>Cancel request</Button>}
      </div>
      <h3>{rfq.number} <Badge tone={RFQ_STATUS[rfq.status].tone}>{RFQ_STATUS[rfq.status].label}</Badge></h3>
      <p>{labelOf(list.projects, rfq.projectId)}. Quotes due {fmtDate(rfq.dueDate)}. {rfq.lines.map(line => `${line.name}: ${qtyText(list.settings.units, line.qty, line.unitId)}`).join('; ')}</p>
      {rfq.selection && (
        <Banner tone={rfq.selection.totalPaise > rfq.selection.lowestPaise ? 'warn' : 'good'}>
          {nameOf(rfq.selection.vendorId)} chosen by {personName(list.names, rfq.selection.by)} on {fmtDate(rfq.selection.at)} at {money(rfq.selection.totalPaise)}.
          {rfq.selection.totalPaise > rfq.selection.lowestPaise && ` Not the lowest (${money(rfq.selection.lowestPaise)}).`}{rfq.selection.reason && ` Reason: ${rfq.selection.reason}`}
        </Banner>
      )}
      {found.error && <Banner tone="bad" action={{ label: 'Try again', onClick: found.reload }}>{`Couldn't load the quotes: ${found.error}`}</Banner>}
      {!found.data && !found.error && <SkeletonCards cards={3} />}
      {found.data && (
        <div className="proc-cards">
          {quotes.map(quote => (
            <QuoteCard key={quote.id} quote={quote} rfq={rfq} chosen={rfq.selection?.quoteId === quote.id}
              onEdit={buys ? () => setEntering(quote.vendorId) : undefined} onChoose={buys ? () => setChoosing({ ...quote, rfqVersion: version }) : undefined} />
          ))}
          {silent.map(id => (
            <Panel key={id} title={nameOf(id)}>
              <p>No quote yet.</p>
              {buys && <Button onClick={() => setEntering(id)}>Enter quote</Button>}
            </Panel>
          ))}
        </div>
      )}
      <Panel title="History"><HistoryList history={rfq.history} names={list.names} /></Panel>
      <Behind list={found} />
      {entering && !items.data && items.error && <Banner tone="bad" action={{ label: 'Try again', onClick: items.reload }}>{`A quote cannot be entered. Couldn't load the items: ${items.error}`}</Banner>}
      {entering && items.data && <QuoteForm rfq={rfq} vendorId={entering} vendorName={nameOf(entering)} items={items.data.rows} list={list} found={quotes.find(quote => quote.vendorId === entering)}
        onRefused={reread} onClose={() => setEntering('')} onSaved={() => changed('Quote saved')} />}
      {choosing && (
        <ReasonDialog title={`Choose ${choosing.vendorName}`} action="Choose this vendor" optional={choosing.lowest}
          note={choosing.lowest ? `${money(choosing.totalPaise)}, the lowest quote.` : `${money(choosing.totalPaise)} is not the lowest quote. Say why it is chosen.`}
          onRefused={reread} onClose={() => setChoosing(null)} onDone={() => changed('Vendor chosen')} onSubmit={reason => send('procRfqSelect', { id: rfq.id, version: choosing.rfqVersion, quoteId: choosing.id, reason })} />
      )}
      {cancelling !== null && (
        <Dialog title="Cancel request" busy={cancel.busy} onClose={() => setCancelling(null)} footer={close => <><Button onClick={close}>Back</Button><Button variant="danger" busy={cancel.busy} disabled={stale || found.stale} onClick={async () => {
          if (await cancel.run('procRfqSave', { id: rfq.id, version: cancelling, requisitionId: rfq.requisitionId, vendorIds: rfq.vendorIds, dueDate: rfq.dueDate, cancel: true })) changed('Quote request cancelled')
        }}>Cancel request</Button></>}>
          {cancel.error && <Banner tone="bad" refusal>{cancel.error}</Banner>}
          <p>No more quotes can be entered for {rfq.number}.</p>
        </Dialog>
      )}
    </>
  )
}

export function QuoteCard({ quote, rfq, chosen, onEdit, onChoose }: { quote: Quote; rfq: Rfq; chosen: boolean; onEdit?: () => void; onChoose?: () => void }) {
  return (
    <Panel title={quote.vendorName}>
      <div className="proc-actions">
        {chosen && <Badge tone="good">Chosen</Badge>}
        {quote.lowest && <Badge tone="good">Lowest</Badge>}
        {quote.late && <Badge tone="warn">Late</Badge>}
      </div>
      <p className="proc-total">{money(quote.totalPaise)} <small>with GST</small></p>
      <ul className="proc-list">
        {quote.lines.map(line => <li key={line.itemId}><span>{rfq.lines.find(row => row.itemId === line.itemId)?.name ?? line.itemId} at {money(line.ratePaise)}, GST {line.gstRateBp / 100}%</span><b>{money(line.amountPaise)}</b></li>)}
      </ul>
      <p>Received {fmtDate(quote.receivedOn)}{quote.deliveryDays ? `, delivery in ${quote.deliveryDays} days` : ''}</p>
      {quote.note && <p>{quote.note}</p>}
      <div className="proc-actions">
        {onEdit && <Button onClick={onEdit}>Change quote</Button>}
        {onChoose && <Button variant="primary" onClick={onChoose}>Choose</Button>}
      </div>
    </Panel>
  )
}

export function QuoteForm({ rfq, vendorId, vendorName, items, list, found, onRefused, onClose, onSaved }: {
  rfq: Rfq; vendorId: string; vendorName: string; items: CatalogueItem[]; list: ListOf<Rfq>; found?: Quote; onRefused?: () => void; onClose: () => void; onSaved: () => void
}) {
  // The quote as the form opened it: a newer one read meanwhile is never overwritten unseen.
  const [opened] = useState(found)
  const [draft, setDraft] = useState<QuoteDraft>(() => quoteDraftOf(rfq, items, opened))
  const { busy, error, setError, run } = useWrite(onRefused)
  const setLine = (index: number, patch: Partial<QuoteDraft['lines'][number]>) => setDraft(current => ({ ...current, lines: current.lines.map((line, i) => (i === index ? { ...line, ...patch } : line)) }))
  const save = async () => {
    const built = quotePayload(draft, rfq)
    if (built.error) return setError(built.error)
    if (await run('procQuoteSave', { ...built.data, rfqId: rfq.id, vendorId, ...(opened ? { version: opened.version } : {}) })) onSaved()
  }
  return (
    <Dialog title={`Quote from ${vendorName}`} size="wide" onClose={onClose} busy={busy} footer={close => <><Button onClick={close}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save quote</Button></>}>
      {error && <Banner tone="bad" refusal>{error}</Banner>}
      {rfq.lines.map((line, index) => (
        <Panel key={line.itemId} title={`${line.name}, ${qtyText(list.settings.units, line.qty, line.unitId)}`}>
          <div className="proc-pair">
            <Field label="Rate (₹)" required><input inputMode="decimal" value={draft.lines[index].rate} onChange={event => setLine(index, { rate: event.target.value })} /></Field>
            <Field label="GST (%)" required><input inputMode="decimal" value={draft.lines[index].gst} onChange={event => setLine(index, { gst: event.target.value })} /></Field>
          </div>
        </Panel>
      ))}
      <Field label="Delivery in (days)"><input inputMode="numeric" value={draft.deliveryDays} onChange={event => setDraft({ ...draft, deliveryDays: event.target.value })} /></Field>
      <Field label="Note"><textarea rows={3} maxLength={500} value={draft.note} onChange={event => setDraft({ ...draft, note: event.target.value })} /></Field>
    </Dialog>
  )
}
