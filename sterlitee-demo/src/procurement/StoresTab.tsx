import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { fmtDate } from '../data/util'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button, IconButton } from '../ui/Button'
import { DataList, type DataColumn } from '../ui/DataList'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { FilterBar } from '../ui/FilterBar'
import { LoadError } from '../ui/LoadError'
import { Segmented } from '../ui/Segmented'
import { Behind, ReasonDialog } from './parts'
import { labelOf, MOVE_KIND, personName, qtyText, quantity, send, todayIst, useProcList, useWrite, type CatalogueItem, type Level, type ListOf, type Move } from './procClient'

type Action = 'issue' | 'transfer' | 'count'

export function StoresTab({ notify }: { notify: (message: string) => void }) {
  const levels = useProcList<Level>('level')
  const moves = useProcList<Move>('move')
  const items = useProcList<CatalogueItem>('item')
  const [view, setView] = useState<'stock' | 'moves'>('stock')
  const [action, setAction] = useState<Action | null>(null)
  const [level, setLevel] = useState<Level | null>(null)
  const [reversing, setReversing] = useState<Move | null>(null)
  const data = levels.data
  if (levels.error && !data) return <LoadError message="Couldn't load stock" detail={levels.error} onRetry={levels.reload} />
  const done = (message: string) => { notify(message); setAction(null); setLevel(null); setReversing(null); levels.reload(); moves.reload() }
  const stockColumns: DataColumn<Level>[] = data ? [
    { key: 'item', header: 'Item', render: row => row.name },
    { key: 'store', header: 'Store', render: row => labelOf(data.settings.stores, row.storeId) },
    { key: 'qty', header: 'In stock', render: row => qtyText(data.settings.units, row.qty, row.unitId) },
    { key: 'reorder', header: 'Reorder at', render: row => (row.reorderQty ? qtyText(data.settings.units, row.reorderQty, row.unitId) : 'Not set') },
    { key: 'low', header: 'Status', render: row => (row.low ? <Badge tone="warn">Reorder now</Badge> : <Badge tone="good">Enough</Badge>) },
  ] : []
  const moveColumns: DataColumn<Move>[] = data ? [
    { key: 'date', header: 'Date', render: row => fmtDate(row.date) },
    { key: 'item', header: 'Item', render: row => row.name },
    { key: 'store', header: 'Store', render: row => labelOf(data.settings.stores, row.storeId) },
    { key: 'qty', header: 'Change', render: row => `${row.qty > 0 ? '+' : ''}${qtyText(data.settings.units, row.qty, row.unitId)}` },
    { key: 'kind', header: 'Kind', render: row => MOVE_KIND[row.kind] },
    { key: 'villa', header: 'Villa', render: row => (row.villaId ? labelOf(moves.data?.villas ?? [], row.villaId) : '') },
    { key: 'note', header: 'Note', render: row => row.note },
    { key: 'by', header: 'By', render: row => personName(data.names, row.by) },
  ] : []
  const reread = () => { levels.reload(); moves.reload() }
  const reversed = new Set((moves.data?.rows ?? []).map(row => row.id))
  const rows = [...(data?.rows ?? [])].sort((a, b) => Number(b.low) - Number(a.low) || a.name.localeCompare(b.name))
  return (
    <>
      <FilterBar label="Store actions">
        <Segmented label="View" options={[{ id: 'stock', label: 'Stock' }, { id: 'moves', label: 'Movements' }]} value={view} onChange={setView} />
        {data?.can.store && <>
          <Button variant="primary" onClick={() => setAction('issue')}>Issue material</Button>
          <Button onClick={() => setAction('transfer')}>Transfer</Button>
          <Button onClick={() => setAction('count')}>Enter a count</Button>
        </>}
      </FilterBar>
      <Behind list={levels} />
      {(view === 'stock' ? data?.more : moves.data?.more) && <Banner tone="info">Only the newest 500 are listed.</Banner>}
      {view === 'stock'
        ? <DataList label="Stock" loading={!data} columns={stockColumns} rows={rows} rowKey={row => row.id} onOpen={data?.can.store ? row => setLevel(row) : undefined} empty={{ message: 'Nothing is in stock yet. Inspected receipts appear here.' }} />
        : <DataList label="Stock movements" loading={!moves.data} error={moves.error ? { message: moves.error, onRetry: moves.reload } : undefined} columns={moveColumns} rows={moves.data?.rows ?? []} rowKey={row => row.id}
            onOpen={data?.can.store ? row => { if (row.kind === 'issue' && !reversed.has(`rev-${row.id}`)) setReversing(row) } : undefined} empty={{ message: 'No movements yet.' }} />}
      {action && !items.data && items.error && <Banner tone="bad" action={{ label: 'Try again', onClick: items.reload }}>{`Couldn't load the items: ${items.error}`}</Banner>}
      {action && data && items.data && <StockForm action={action} list={data} items={items.data.rows} onRefused={reread} onClose={() => setAction(null)} onSaved={done} />}
      {level && data && <ReorderDialog level={level} list={data} onRefused={reread} onClose={() => setLevel(null)} onSaved={() => done('Reorder level saved')} />}
      {reversing && data && <ReasonDialog title={`Reverse issue of ${reversing.name}`} action="Reverse issue" danger note={`${qtyText(data.settings.units, -reversing.qty, reversing.unitId)} goes back into stock.`}
        onRefused={reread} onClose={() => setReversing(null)} onSubmit={reason => send('procStockReverse', { moveId: reversing.id, reason })} onDone={() => done('Issue reversed')} />}
    </>
  )
}

export function ReorderDialog({ level, list, onRefused, onClose, onSaved }: { level: Level; list: ListOf<Level>; onRefused?: () => void; onClose: () => void; onSaved: () => void }) {
  const [value, setValue] = useState(String(level.reorderQty || ''))
  const { busy, error, setError, run } = useWrite(onRefused)
  const save = async () => {
    const reorderQty = value.trim() ? quantity(value, true) : 0
    if (reorderQty === null) return setError('Give a quantity, or leave it blank to switch the alert off')
    if (await run('procReorderSet', { storeId: level.storeId, itemId: level.itemId, reorderQty, version: level.reorderVersion })) onSaved()
  }
  return (
    <Dialog title={`${level.name}: ${labelOf(list.settings.stores, level.storeId)}`} onClose={onClose} busy={busy} footer={close => <><Button onClick={close}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save</Button></>}>
      {error && <Banner tone="bad" refusal>{error}</Banner>}
      <Field label="Reorder at" hint={`In stock: ${qtyText(list.settings.units, level.qty, level.unitId)}. Blank means no alert.`}><input inputMode="decimal" value={value} onChange={event => setValue(event.target.value)} /></Field>
    </Dialog>
  )
}

const TITLES: Record<Action, string> = { issue: 'Issue material', transfer: 'Transfer between stores', count: 'Enter a count' }

export function StockForm({ action, list, items, onRefused, onClose, onSaved }: { action: Action; list: ListOf<Level>; items: CatalogueItem[]; onRefused?: () => void; onClose: () => void; onSaved: (message: string) => void }) {
  // One key for this form: sending it again cannot change stock twice.
  const [retryKey] = useState(() => crypto.randomUUID())
  const [storeId, setStoreId] = useState('')
  const [toStoreId, setToStoreId] = useState('')
  const [projectId, setProjectId] = useState('')
  const [villaId, setVillaId] = useState('')
  const [issuedTo, setIssuedTo] = useState('')
  const [date, setDate] = useState(todayIst())
  const [note, setNote] = useState('')
  const [lines, setLines] = useState([{ itemId: '', qty: '' }])
  // The system quantity as it stood when the item was picked: what the counter saw, and what a retry repeats.
  const [expected, setExpected] = useState(0)
  const { busy, error, setError, run } = useWrite(onRefused)
  const held = list.rows.filter(row => row.storeId === storeId)
  const setLine = (index: number, patch: Partial<(typeof lines)[number]>) => setLines(current => current.map((line, i) => (i === index ? { ...line, ...patch } : line)))
  const counting = action === 'count'
  const levelOf = (itemId: string) => held.find(row => row.itemId === itemId)
  const build = (): { error: string; name?: string; data?: Record<string, unknown> } => {
    if (!storeId || lines.some(line => !line.itemId)) return { error: 'Choose the store and the item' }
    if (counting) {
      const countedQty = quantity(lines[0].qty, true)
      if (countedQty === null) return { error: 'Give the counted quantity' }
      if (!note.trim()) return { error: 'Give a reason' }
      return { error: '', name: 'procStockAdjust', data: { storeId, itemId: lines[0].itemId, countedQty, expectedQty: expected, reason: note.trim() } }
    }
    const moved = lines.map(line => ({ itemId: line.itemId, qty: quantity(line.qty) }))
    if (moved.some(line => line.qty === null)) return { error: 'Give a quantity above zero for every item' }
    if (action === 'transfer') return toStoreId ? { error: '', name: 'procStockTransfer', data: { fromStoreId: storeId, toStoreId, date, note: note.trim(), lines: moved } } : { error: 'Choose where it goes' }
    if (!projectId || !issuedTo.trim()) return { error: 'Choose the project and say who received it' }
    return { error: '', name: 'procStockIssue', data: { storeId, projectId, ...(villaId ? { villaId } : {}), issuedTo: issuedTo.trim(), date, note: note.trim(), lines: moved } }
  }
  const save = async () => {
    const built = build()
    if (built.error) return setError(built.error)
    if (await run(built.name!, { ...built.data, retryKey })) onSaved(counting ? 'Count saved' : action === 'transfer' ? 'Transferred' : 'Issued')
  }
  const storeSelect = (label: string, value: string, change: (id: string) => void, except = '') => (
    <Field label={label} required>
      <select value={value} onChange={event => change(event.target.value)}>
        <option value="">Choose…</option>
        {list.settings.stores.filter(row => row.id !== except && (row.active || label !== 'To store')).map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
      </select>
    </Field>
  )
  const choices = counting ? items.map(item => ({ id: item.id, label: item.name })) : held.map(row => ({ id: row.itemId, label: `${row.name} (${qtyText(list.settings.units, row.qty, row.unitId)})` }))
  return (
    <Dialog title={TITLES[action]} size="wide" onClose={onClose} busy={busy} footer={close => <><Button onClick={close}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save</Button></>}>
      {error && <Banner tone="bad" refusal>{error}</Banner>}
      {storeSelect(action === 'transfer' ? 'From store' : 'Store', storeId, id => { setStoreId(id); setLines([{ itemId: '', qty: '' }]); if (id === toStoreId) setToStoreId('') })}
      {action === 'transfer' && storeSelect('To store', toStoreId, setToStoreId, storeId)}
      {action === 'issue' && <>
        <Field label="Project" required>
          <select value={projectId} onChange={event => { setProjectId(event.target.value); setVillaId('') }}>
            <option value="">Choose…</option>
            {list.projects.filter(row => row.active).map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
          </select>
        </Field>
        <Field label="Villa" hint="Blank when it is for the project as a whole">
          <select value={villaId} onChange={event => setVillaId(event.target.value)}>
            <option value="">No one villa</option>
            {(list.villas ?? []).filter(row => row.projectId === projectId).map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
          </select>
        </Field>
        <Field label="Issued to" required><input maxLength={100} value={issuedTo} onChange={event => setIssuedTo(event.target.value)} /></Field>
      </>}
      {!counting && <Field label="Date" required><input type="date" max={todayIst()} value={date} onChange={event => setDate(event.target.value)} /></Field>}
      {lines.map((line, index) => (
        <div key={index} className="proc-line">
          <Field label="Item" required>
            <select value={line.itemId} onChange={event => { setLine(index, { itemId: event.target.value }); if (counting) setExpected(levelOf(event.target.value)?.qty ?? 0) }}>
              <option value="">Choose…</option>
              {choices.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
            </select>
          </Field>
          <Field label={counting ? 'Counted' : 'Quantity'} required hint={counting && line.itemId && (levelOf(line.itemId) || !list.more) ? `System shows ${expected}` : undefined}><input inputMode="decimal" value={line.qty} onChange={event => setLine(index, { qty: event.target.value })} /></Field>
          {!counting && <IconButton label={`Remove line ${index + 1}`} icon={<Trash2 size={16} />} disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, i) => i !== index))} />}
        </div>
      ))}
      {!counting && <Button icon={<Plus size={16} />} onClick={() => setLines([...lines, { itemId: '', qty: '' }])}>Add item</Button>}
      <Field label={counting ? 'Reason' : 'Note'} required={counting}><textarea rows={2} maxLength={500} value={note} onChange={event => setNote(event.target.value)} /></Field>
    </Dialog>
  )
}
