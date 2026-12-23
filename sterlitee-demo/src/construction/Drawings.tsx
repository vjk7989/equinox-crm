import { useRef, useState } from 'react'
import { fmtDate } from '../data/util'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { Panel } from '../ui/Panel'
import { conCall, newId, type Drawing, type SiteData } from './conClient'
import { useMerged } from './merge'
import { villaName } from './Snags'
import { Select, useMask, useSend } from './siteUi'

type Props = { site: SiteData; projectId: string; refresh: () => void }
const TYPES = ['application/pdf', 'image/jpeg', 'image/png']

export function Drawings(props: Props) {
  const { site } = props
  const [unitId, setUnitId] = useState('')
  const [archived, setArchived] = useState(false)
  const [adding, setAdding] = useState(false)
  const [done, setDone] = useState('')
  const shown = (site.drawings ?? []).filter(row => row.archived === archived && (!unitId || row.unitId === unitId))
  return (<>
    {done && <Banner tone="good" refusal>{done}</Banner>}
    {site.canManage && !adding && <Button variant="primary" onClick={() => { setDone(''); setAdding(true) }}>New drawing</Button>}
    {adding && <DrawingForm {...props} onDone={message => { setDone(message); setAdding(false) }} />}
    <Select label="Villa" required value={unitId} items={site.units ?? []} blank="All" onChange={setUnitId} />
    <label className="hr-check"><input type="checkbox" checked={archived} onChange={event => setArchived(event.target.checked)} />Show archived</label>
    {!shown.length && <p className="muted">No drawings.</p>}
    {shown.map(row => <DrawingCard key={row.id} {...props} drawing={row} say={setDone} />)}
  </>)
}

function DrawingForm({ site, projectId, refresh, drawing, onDone }: Props & { drawing?: Drawing; onDone: (message: string) => void }) {
  // Laid over the newest copy, so only what was changed here differs from what another person saved.
  const { value: fields, set: setFields } = useMerged({ unitId: drawing?.unitId ?? '', number: drawing?.number ?? '', title: drawing?.title ?? '' })
  // One id for this form, so a send after a lost reply does not make a second drawing.
  const requestId = useRef(newId())
  const { busy, error, send } = useSend(refresh)
  const save = () => send(async () => {
    await conCall('conDrawingSave', { ...fields, projectId, requestId: requestId.current, ...(drawing ? { id: drawing.id, rev: drawing.rev, archived: drawing.archived } : {}) })
    onDone('Drawing saved.')
    refresh()
  })
  return (<Panel title={drawing ? 'Edit drawing' : 'New drawing'}>
    <Select label="Villa" required value={fields.unitId} items={site.units ?? []} blank="Common works" onChange={unitId => setFields({ ...fields, unitId })} />
    <Field label="Title" required><input maxLength={200} value={fields.title} onChange={event => setFields({ ...fields, title: event.target.value })} /></Field>
    <Field label="Drawing number"><input maxLength={60} value={fields.number} onChange={event => setFields({ ...fields, number: event.target.value })} /></Field>
    {error && <Banner tone="bad" refusal>{error}</Banner>}
    <Button variant="primary" busy={busy} disabled={!fields.title.trim()} onClick={() => { void save() }}>Save drawing</Button>
    <Button disabled={busy} onClick={() => onDone('')}>Cancel</Button>
  </Panel>)
}

function DrawingCard({ drawing, say, ...props }: Props & { drawing: Drawing; say: (message: string) => void }) {
  const { site, projectId, refresh } = props
  const mask = useMask()
  const [editing, setEditing] = useState(false)
  const [revision, setRevision] = useState({ label: '', note: '' })
  const [links, setLinks] = useState<Record<number, string>>({})
  const { busy, error, send } = useSend(refresh)
  const [note, setNote] = useState('')
  const [uploading, setUploading] = useState(false)
  const [added, setAdded] = useState('')
  // By chosen file: its request id until it is known to be added, then the name of the revision it became.
  const files = useRef(new Map<string, { requestId: string; label?: string }>())
  const open = (n: number) => send(async () => {
    const { url } = await conCall<{ url: string }>('conFileUrl', { kind: 'drawing', id: drawing.id, n })
    setLinks(old => ({ ...old, [n]: url }))
  })
  const upload = (file: File) => send(async () => {
    if (!TYPES.includes(file.type)) throw new Error('Upload a PDF, JPG or PNG.')
    if (!file.size) throw new Error('That file is empty.')
    const source = `${file.name} ${file.size}`
    const known = files.current.get(source) ?? { requestId: newId() }
    files.current.set(source, known)
    // Said once: a second choice adds it, in case it really is a new drawing of the same name and size.
    if (known.label) files.current.delete(source)
    setNote(known.label ? `That file is already revision ${known.label}. Choose it again to add it once more.` : '')
    if (known.label) return
    setAdded('')
    const before = drawing.revisions.length
    const target = await conCall<{ url: string; path: string; headers: Record<string, string> }>('conUploadUrl', { kind: 'drawing', projectId, type: file.type, size: file.size })
    setUploading(true)
    const put = await fetch(target.url, { method: 'PUT', headers: { ...target.headers, 'Content-Type': file.type }, body: file }).catch(() => null)
    if (!put?.ok) throw new Error('The file was not uploaded.')
    try {
      await conCall('conDrawingRevisionAdd', { id: drawing.id, path: target.path, requestId: known.requestId, ...revision })
    } catch (failure) {
      // The reply may only have been lost: read again before calling it a failure.
      const found = await conCall<SiteData>('conSiteGet', { projectId }).catch(() => null)
      const revisions = found?.drawings?.find(row => row.id === drawing.id)?.revisions ?? []
      if (!revisions.some(row => row.n > before && row.label === (revision.label || String(row.n)) && row.note === revision.note)) throw failure
    }
    known.label = revision.label || String(before + 1)
    setAdded(`Revision ${known.label} added.`)
    setRevision({ label: '', note: '' })
    refresh()
  })
  const archive = () => send(async () => {
    say('')
    await conCall('conDrawingSave', { id: drawing.id, rev: drawing.rev, requestId: newId(), projectId, unitId: drawing.unitId, number: drawing.number, title: drawing.title, archived: !drawing.archived })
    say(drawing.archived ? 'Drawing restored.' : 'Drawing archived.')
    refresh()
  })
  if (editing) return <DrawingForm {...props} drawing={drawing} onDone={message => { say(message); setEditing(false) }} />
  return (<details className="con-card"><summary>{mask(drawing.title)} <small className="muted">{[drawing.number, villaName(site, drawing.unitId)].filter(Boolean).join(' · ')}</small></summary>
    {!drawing.revisions.length && <p className="muted">No file yet.</p>}
    {[...drawing.revisions].reverse().map(row => <div className="cset-row" key={row.n}>
      <span>Revision {row.label} <Badge tone={row.superseded ? 'mute' : drawing.archived ? 'warn' : 'good'}>{row.superseded ? 'Superseded' : drawing.archived ? 'Archived' : 'Current'}</Badge> <small className="muted">{fmtDate(row.at)} · {mask(row.note)}</small></span>
      {links[row.n] ? <a href={links[row.n]} target="_blank" rel="noreferrer">Open file</a> : <Button disabled={busy} onClick={() => { void open(row.n) }}>Get file</Button>}
    </div>)}
    {site.canManage && !drawing.archived && <fieldset><legend>Add a revision</legend>
      <Field label="Revision name"><input maxLength={40} value={revision.label} onChange={event => setRevision({ ...revision, label: event.target.value })} /></Field>
      <Field label="What changed"><input maxLength={500} value={revision.note} onChange={event => setRevision({ ...revision, note: event.target.value })} /></Field>
      <Field label="File (PDF, JPG, PNG)"><input type="file" accept={TYPES.join(',')} disabled={busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void upload(file) }} /></Field>
    </fieldset>}
    {uploading && busy && <p className="muted" role="status">Uploading…</p>}
    {note && <p className="muted">{note}</p>}
    {added && <Banner tone="good" refusal>{added}</Banner>}
    {error && <Banner tone="bad" refusal>{error}</Banner>}
    {site.canManage && <>
      <Button disabled={busy} onClick={() => setEditing(true)}>Edit details</Button>
      <Button disabled={busy} onClick={() => { void archive() }}>{drawing.archived ? 'Restore' : 'Archive'}</Button>
    </>}
  </details>)
}
