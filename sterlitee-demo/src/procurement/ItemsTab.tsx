import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList, type DataColumn } from '../ui/DataList'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { FilterBar } from '../ui/FilterBar'
import { LoadError } from '../ui/LoadError'
import { Behind } from './parts'
import { labelOf, useProcList, useWrite, type CatalogueItem, type ListOf } from './procClient'

export function ItemsTab({ notify }: { notify: (message: string) => void }) {
  const list = useProcList<CatalogueItem>('item')
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<CatalogueItem | 'new' | null>(null)
  const data = list.data
  if (list.error && !data) return <LoadError message="Couldn't load items" detail={list.error} onRetry={list.reload} />
  const columns: DataColumn<CatalogueItem>[] = data ? [
    { key: 'name', header: 'Item', render: row => row.name },
    { key: 'category', header: 'Category', render: row => labelOf(data.settings.categories, row.categoryId) },
    { key: 'unit', header: 'Unit', render: row => labelOf(data.settings.units, row.unitId) },
    { key: 'gst', header: 'GST', render: row => `${row.gstRateBp / 100}%` },
    { key: 'status', header: 'Status', render: row => <Badge tone={row.active ? 'good' : 'mute'}>{row.active ? 'In use' : 'Switched off'}</Badge> },
  ] : []
  const add = data?.can.buy ? { label: 'New item', onClick: () => setEditing('new') } : undefined
  const rows = (data?.rows ?? []).filter(row => row.name.toLowerCase().includes(query.trim().toLowerCase())).sort((a, b) => a.name.localeCompare(b.name))
  return (
    <>
      <FilterBar label="Item filters" search={<Field label="Search items"><input type="search" value={query} onChange={event => setQuery(event.target.value)} /></Field>}>
        {add && <Button variant="primary" icon={<Plus size={16} />} onClick={add.onClick}>{add.label}</Button>}
      </FilterBar>
      <Behind list={list} />
      {data?.more && <Banner tone="info">Only the newest 500 are listed.</Banner>}
      <DataList label="Items" loading={!data} columns={columns} rows={rows} rowKey={row => row.id} onOpen={data?.can.buy ? row => setEditing(row) : undefined}
        empty={{ message: query ? 'No items match.' : 'No items yet.', action: add }} />
      {editing && data && <ItemForm found={editing === 'new' ? undefined : editing} list={data} onRefused={list.reload} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); notify('Item saved'); list.reload() }} />}
    </>
  )
}

export function ItemForm({ found, list, onRefused, onClose, onSaved }: { found?: CatalogueItem; list: ListOf<CatalogueItem>; onRefused?: () => void; onClose: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState({ name: found?.name ?? '', categoryId: found?.categoryId ?? '', unitId: found?.unitId ?? '', gst: String((found?.gstRateBp ?? 1800) / 100), hsn: found?.hsn ?? '', active: found?.active ?? true })
  const { busy, error, setError, run } = useWrite(onRefused)
  const set = (patch: Partial<typeof draft>) => setDraft(current => ({ ...current, ...patch }))
  const save = async () => {
    const { gst, ...rest } = draft
    const percent = Number(gst)
    if (!rest.name.trim() || !rest.categoryId || !rest.unitId) return setError('Give a name, a category and a unit')
    if (!gst.trim() || !(percent >= 0 && percent <= 100)) return setError('GST is 0 to 100 percent')
    if (await run('procItemSave', { ...rest, name: rest.name.trim(), gstRateBp: Math.round(percent * 100), ...(found ? { id: found.id, version: found.version } : {}) })) onSaved()
  }
  const choices = (rows: { id: string; label: string; active: boolean }[], chosen: string) => rows.filter(row => row.active || row.id === chosen).map(row => <option key={row.id} value={row.id}>{row.label}</option>)
  return (
    <Dialog title={found ? 'Change item' : 'New item'} onClose={onClose} busy={busy} footer={close => <><Button onClick={close}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save</Button></>}>
      {error && <Banner tone="bad" refusal>{error}</Banner>}
      <Field label="Name" required><input maxLength={200} value={draft.name} onChange={event => set({ name: event.target.value })} /></Field>
      <Field label="Category" required><select value={draft.categoryId} onChange={event => set({ categoryId: event.target.value })}><option value="">Choose…</option>{choices(list.settings.categories, draft.categoryId)}</select></Field>
      <Field label="Unit" required><select value={draft.unitId} onChange={event => set({ unitId: event.target.value })}><option value="">Choose…</option>{choices(list.settings.units, draft.unitId)}</select></Field>
      <Field label="GST (%)" required><input inputMode="decimal" value={draft.gst} onChange={event => set({ gst: event.target.value })} /></Field>
      <Field label="HSN code"><input maxLength={20} value={draft.hsn} onChange={event => set({ hsn: event.target.value })} /></Field>
      <label className="chk-row"><input type="checkbox" checked={draft.active} onChange={event => set({ active: event.target.checked })} />In use (can be requisitioned)</label>
    </Dialog>
  )
}
