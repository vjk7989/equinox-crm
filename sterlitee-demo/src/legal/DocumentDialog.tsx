import { useEffect, useRef, useState } from 'react'
import { FILE_TYPES, MAX_FILE_BYTES } from '../../functions/src/legal/legalLib'
import { useMaskName } from '../crm/mask'
import type { Staff } from '../crm/staff'
import { fmtDT } from '../data/util'
import { privacyCall as legalCall } from '../privacy/privacyClient'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { AccessDialog } from './AccessDialog'
import { LinkPicker } from './LinkPicker'
import { follow, type Choices, type DocList, type LegalDoc } from './legalTypes'

type Props = { doc?: LegalDoc; list: DocList; choices: Choices; staff: Staff[]; isAdmin: boolean; onChanged: (id: string) => void; onStale: () => void; onClose: () => void }
const storedOf = (doc?: LegalDoc) => ({ title: doc?.title ?? '', typeId: doc?.typeId ?? '', statusId: doc?.statusId ?? '', links: doc?.links ?? [] })
type LogEntry = { action: string; email?: string; version?: number; by: string; at: string }
const LOG_WORDS: Record<string, string> = { open: 'Opened', grant: 'Access given to', remove: 'Access removed from', restrict: 'Made restricted', unrestrict: 'Restriction removed' }

export function DocumentDialog({ doc, list, choices, staff, isAdmin, onChanged, onStale, onClose }: Props) {
  const mask = useMaskName()
  const [draft, setDraft] = useState(() => ({ ...storedOf(doc), restricted: false }))
  // What is stored, as last read or sent.
  const base = useRef(storedOf(doc))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [access, setAccess] = useState(false)
  const [log, setLog] = useState<LogEntry[] | null>(null)
  const [done, setDone] = useState('')
  const [sending, setSending] = useState('')
  const logHead = useRef<HTMLHeadingElement>(null)
  useEffect(() => { if (log) logHead.current?.focus() }, [log])
  const set = (patch: Partial<typeof draft>) => setDraft(current => ({ ...current, ...patch }))
  const dirty = JSON.stringify(draft) !== JSON.stringify({ ...base.current, restricted: false })
  const manage = list.canManage && !doc?.archived
  // After a failed change, `reread` fetches the newest version: it may be what someone else saved.
  const run = async (action: () => Promise<void>, reread?: () => void) => {
    setError('')
    setDone('')
    setBusy(true)
    try { await action() } catch (failure) {
      setError((failure as Error).message)
      reread?.()
    } finally { setBusy(false) }
  }
  useEffect(() => {
    const before = base.current
    const next = (base.current = storedOf(doc))
    setDraft(current => follow(current, before, next))
  }, [doc?.rev])
  const save = () => run(async () => {
    const { restricted, links, ...fields } = draft
    // Links left out stay as stored, so one whose record has gone does not block a change of title.
    const changedLinks = !doc || JSON.stringify(links) !== JSON.stringify(base.current.links)
    const saved = await legalCall<{ id: string }>('legalSave', { ...fields, ...(changedLinks ? { links } : {}), ...(doc ? { docId: doc.id, rev: doc.rev } : { restricted }) })
    base.current = { ...fields, links }
    onChanged(saved.id)
    setDone('Saved.')
  }, onStale)
  const archive = () => run(async () => {
    await legalCall('legalArchive', { docId: doc!.id, rev: doc!.rev, archived: !doc!.archived })
    onChanged(doc!.id)
  }, onStale)
  const upload = (file: File) => run(async () => {
    if (!(file.type in FILE_TYPES)) throw new Error('Upload a PDF, DOCX, JPG or PNG')
    if (!file.size) throw new Error('That file is empty')
    if (file.size > MAX_FILE_BYTES) throw new Error('File must be 25 MB or smaller')
    setSending(file.name)
    const target = await legalCall<{ url: string; path: string; headers: Record<string, string> }>('legalUploadUrl', { docId: doc!.id, type: file.type, size: file.size })
    const sent = await fetch(target.url, { method: 'PUT', headers: { ...target.headers, 'Content-Type': file.type }, body: file }).catch(() => null)
    if (!sent?.ok) throw new Error('The file was not uploaded. Try again.')
    await legalCall('legalVersionAdd', { docId: doc!.id, path: target.path, name: file.name })
    onChanged(doc!.id)
    setDone(`${file.name} was added.`)
  }).finally(() => setSending(''))
  const open = (version: number) => run(async () => {
    const { url } = await legalCall<{ url: string }>('legalFileUrl', { docId: doc!.id, version })
    location.assign(url)
  })
  const showLog = () => run(async () => setLog((await legalCall<{ entries: LogEntry[] }>('legalAccessLog', { docId: doc!.id })).entries))
  const choice = (label: string, key: 'typeId' | 'statusId', items: DocList['types']) => <label className="in"><span>{label}</span><select value={draft[key]} disabled={!manage} onChange={event => set({ [key]: event.target.value })}>
    <option value="">Choose…</option>
    {items.filter(item => item.active || item.id === draft[key]).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
  </select></label>
  return (<Dialog title={doc ? 'Document' : 'New document'} onClose={onClose} busy={busy} dirty={dirty} bodyClass="one legal-wrap"
    footer={requestClose => <>
      {doc && list.canManage && <Button disabled={busy} onClick={() => { void archive() }}>{doc.archived ? 'Restore' : 'Archive'}</Button>}
      <Button disabled={busy} onClick={requestClose}>Back</Button>
      {manage && <Button variant="primary" busy={busy && !sending} disabled={busy || !draft.title.trim() || !draft.typeId || !draft.statusId} onClick={() => { void save() }}>Save</Button>}
    </>}>
    <label className="in"><span>Title</span><input value={manage ? draft.title : mask(draft.title)} maxLength={200} readOnly={!manage} onChange={event => set({ title: event.target.value })} /></label>
    {choice('Type', 'typeId', list.types)}
    {choice('Status (signature is recorded by hand)', 'statusId', list.statuses)}
    <LinkPicker links={draft.links} choices={choices} readOnly={!manage} onChange={links => set({ links })} />
    {!doc && <label className="hr-check"><input type="checkbox" checked={draft.restricted} onChange={event => set({ restricted: event.target.checked })} />Restricted</label>}
    {doc && <>
      <h4>Files</h4>
      {!doc.versions.length && <p className="muted">No file yet.</p>}
      {[...doc.versions].reverse().map(version => <div className="cset-row" key={version.n}>
        <span>{version.n}. {mask(version.name)} <small className="muted">{fmtDT(version.at)} · {version.by}</small></span>
        <Button size="sm" disabled={busy} onClick={() => { void open(version.n) }}>Open</Button>
      </div>)}
      {manage && <label className="in"><span>Add a new version (PDF, DOCX, JPG, PNG)</span><input type="file" accept={Object.keys(FILE_TYPES).join(',')} disabled={busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void upload(file) }} /></label>}
      {sending && <p role="status">Uploading {mask(sending)}…</p>}
      {isAdmin && <div className="hr-actions">
        <Button size="sm" onClick={() => setAccess(true)}>Who may see this</Button>
        <Button size="sm" disabled={busy} onClick={() => { void showLog() }}>Access log</Button>
      </div>}
      {log && <h4 ref={logHead} tabIndex={-1}>Access log</h4>}
      {log?.map((entry, index) => <p key={index}><small>{fmtDT(entry.at)} · {entry.by} · {LOG_WORDS[entry.action] ?? entry.action}{entry.email ? ` ${entry.email}` : ''}{entry.version ? ` version ${entry.version}` : ''}</small></p>)}
      {log && !log.length && <p className="muted">Nothing logged.</p>}
    </>}
    {done && <Banner tone="good" refusal>{done}</Banner>}
    {error && <Banner tone="bad" refusal>{error}</Banner>}
    {access && doc && <AccessDialog kind="document" item={doc} staff={staff} onStale={onStale} onClose={() => setAccess(false)} onSaved={() => { setAccess(false); onChanged(doc.id) }} />}
  </Dialog>)
}
