import { useEffect, useRef, useState } from 'react'
import { useMaskName } from '../crm/mask'
import type { Staff } from '../crm/staff'
import { fmtDate } from '../data/util'
import { privacyCall as legalCall } from '../privacy/privacyClient'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList } from '../ui/DataList'
import { DocumentDialog } from './DocumentDialog'
import { labelIn, type Choices, type DocList } from './legalTypes'

export function DocumentsPanel({ choices, staff, isAdmin }: { choices: Choices; staff: Staff[]; isAdmin: boolean }) {
  const mask = useMaskName()
  const [list, setList] = useState<DocList | null>(null)
  const [error, setError] = useState('')
  // Not being let in is not a fault.
  const [denied, setDenied] = useState(false)
  const [archived, setArchived] = useState(false)
  const [filter, setFilter] = useState({ q: '', typeId: '', statusId: '' })
  const [opened, setOpened] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  // "Try again" and "Archived" are redrawn by their own tap, so focus is given back to them.
  const region = useRef<HTMLDivElement>(null)
  const toggled = useRef(false)
  useEffect(() => {
    let current = true
    setError('')
    setDenied(false)
    legalCall<DocList>('legalList', { archived }).then(result => { if (current) setList(result) }, (failure: Error & { denied?: boolean }) => { if (current) { setError(failure.message); setDenied(failure.denied === true) } })
    return () => { current = false }
  }, [archived, reload])
  const toggle = <label className="hr-check"><input type="checkbox" autoFocus={toggled.current} checked={archived} onChange={event => { toggled.current = true; setList(null); setOpened(null); setArchived(event.target.checked) }} />Archived</label>
  const failed = error && <><Banner tone={denied ? 'info' : 'bad'}>{denied ? `${error.replace(/\.$/, '')}. An admin can add your role under Legal, Settings.` : error}</Banner><Button size="sm" onClick={() => { region.current?.focus(); setReload(count => count + 1) }}>Try again</Button></>
  if (!list) return <div ref={region} tabIndex={-1}>{toggle}{failed || <p className="muted">Loading…</p>}</div>
  const shown = list.docs.filter(doc => (!filter.typeId || doc.typeId === filter.typeId) && (!filter.statusId || doc.statusId === filter.statusId) && mask(doc.title).toLowerCase().includes(filter.q.trim().toLowerCase()))
  const doc = list.docs.find(item => item.id === opened)
  const pick = (label: string, key: 'typeId' | 'statusId', items: DocList['types']) => <label className="sel"><select aria-label={label} value={filter[key]} onChange={event => setFilter({ ...filter, [key]: event.target.value })}><option value="">{label}: all</option>{items.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
  return (<div ref={region} tabIndex={-1}>
    <div className="hr-actions">
      <div className="search"><input aria-label="Search titles" placeholder="Search titles" value={filter.q} onChange={event => setFilter({ ...filter, q: event.target.value })} /></div>
      {pick('Type', 'typeId', list.types)}
      {pick('Status', 'statusId', list.statuses)}
      {toggle}
      {list.canManage && <Button variant="primary" onClick={() => setOpened('')}>New document</Button>}
    </div>
    {failed}
    {list.more && <Banner tone="warn">Only the newest documents are shown.</Banner>}
    <DataList label="Legal documents" empty={{ message: 'No documents.' }} rows={shown} rowKey={item => item.id} onOpen={item => setOpened(item.id)} columns={[
      { key: 'title', header: 'Title', render: item => <>{mask(item.title)}{item.restricted && <small className="muted"> · Restricted</small>}</> },
      { key: 'type', header: 'Type', render: item => labelIn(list.types, item.typeId) },
      { key: 'status', header: 'Status', render: item => labelIn(list.statuses, item.statusId) },
      { key: 'updated', header: 'Updated', render: item => fmtDate(item.updatedAt) },
    ]} />
    {(opened === '' || doc) && <DocumentDialog key={doc?.id ?? 'new'} doc={doc} list={list} choices={choices} staff={staff} isAdmin={isAdmin} onStale={() => setReload(count => count + 1)} onClose={() => setOpened(null)} onChanged={id => { setOpened(id); setReload(count => count + 1) }} />}
  </div>)
}
