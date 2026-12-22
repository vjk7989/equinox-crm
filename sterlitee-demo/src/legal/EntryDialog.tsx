import { useEffect, useRef, useState } from 'react'
import type { Item } from '../../functions/src/legal/legalLib'
import { useMaskName } from '../crm/mask'
import type { Staff } from '../crm/staff'
import { fmtDate } from '../data/util'
import { privacyCall as legalCall } from '../privacy/privacyClient'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { AccessDialog } from './AccessDialog'
import { LinkPicker } from './LinkPicker'
import { follow, staffChoices, stepsText, type Case, type Choices, type Entry, type Obligation, type Register } from './legalTypes'

type Props = { kind: 'case' | 'obligation'; entry?: Entry; register: Register; choices: Choices; staff: Staff[]; isAdmin: boolean; onChanged: (id: string) => void; onStale: () => void; onClose: () => void }
const BLANK_HEARING = { hearingId: '', date: '', purpose: '', outcome: '', cancelled: false }

// One obligation or one court case; the two share title, links, owners and archive.
export function EntryDialog({ kind, entry, register, choices, staff, isAdmin, onChanged, onStale, onClose }: Props) {
  const mask = useMaskName()
  const due = entry as Obligation | undefined
  const suit = entry as Case | undefined
  const storedOf = () => ({
    title: entry?.title ?? '', links: entry?.links ?? [], owners: entry?.owners ?? [],
    dueDate: due?.dueDate ?? '', done: due?.status === 'done', outcome: due?.outcome ?? '',
    // A new case starts on a status that can be saved.
    caseNumber: suit?.caseNumber ?? '', court: suit?.court ?? '', status: (kind === 'case' && suit?.status) || register.caseStatuses.find(item => item.active)?.id || 'closed',
  })
  const [draft, setDraft] = useState(() => ({ ...storedOf(), restricted: false }))
  // What is stored, as last read or sent.
  const base = useRef(storedOf())
  useEffect(() => {
    const before = base.current
    const next = (base.current = storedOf())
    setDraft(current => follow(current, before, next))
  }, [entry?.rev])
  const [hearing, setHearing] = useState<typeof BLANK_HEARING | null>(null)
  const [access, setAccess] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')
  // The hearing form and its button replace each other, so whichever appears takes the focus.
  const hadHearing = useRef(false)
  const set = (patch: Partial<typeof draft>) => setDraft(current => ({ ...current, ...patch }))
  const dirty = JSON.stringify(draft) !== JSON.stringify({ ...base.current, restricted: false })
  const manage = register.canManage
  // After a failed change the newest version is read: it may be what someone else saved.
  const run = async (action: () => Promise<void>) => {
    setError('')
    setDone('')
    setBusy(true)
    try { await action() } catch (failure) {
      setError((failure as Error).message)
      onStale()
    } finally { setBusy(false) }
  }
  const call = kind === 'case' ? 'legalCaseSave' : 'legalObligationSave'
  const save = () => run(async () => {
    const { restricted, links, ...fields } = draft
    const own = kind === 'case' ? { caseNumber: fields.caseNumber, court: fields.court, status: fields.status } : { dueDate: fields.dueDate, done: fields.done, outcome: fields.outcome }
    const changedLinks = !entry || JSON.stringify(links) !== JSON.stringify(base.current.links)
    const saved = await legalCall<{ id: string }>(call, { title: fields.title, owners: fields.owners, ...(changedLinks ? { links } : {}), ...own, ...(entry ? { id: entry.id, rev: entry.rev } : { restricted }) })
    base.current = { ...fields, links }
    onChanged(saved.id)
    setDone('Saved.')
  })
  // Only the flag is sent: half-typed changes are not saved along.
  const archive = () => run(async () => {
    await legalCall(call, { id: entry!.id, rev: entry!.rev, archived: !entry!.archived })
    onChanged(entry!.id)
  })
  const saveHearing = () => run(async () => {
    const { hearingId, ...fields } = hearing!
    await legalCall('legalHearingSave', { caseId: entry!.id, rev: entry!.rev, ...(hearingId ? { hearingId } : {}), ...fields })
    setHearing(null)
    onChanged(entry!.id)
  })
  const input = (label: string, key: 'title' | 'caseNumber' | 'court' | 'outcome' | 'dueDate', max?: number, type = 'text') => <>
    <label className="in"><span>{label}</span><input type={type} maxLength={max} value={manage ? draft[key] : mask(draft[key])} readOnly={!manage} onChange={event => set({ [key]: event.target.value })} /></label>
    {manage && max !== undefined && draft[key].length >= max && <p className="muted">{label} holds up to {max} characters.</p>}
  </>
  const people = staffChoices(staff, draft.owners)
  const statuses: Item[] = register.caseStatuses.filter(item => item.active || item.id === draft.status)
  const noun = kind === 'case' ? 'court case' : 'obligation'
  return (<Dialog title={entry ? noun[0].toUpperCase() + noun.slice(1) : `New ${noun}`} onClose={onClose} busy={busy} dirty={dirty || Boolean(hearing)} bodyClass="one legal-wrap"
    footer={requestClose => <>
      {entry && manage && <Button disabled={busy} onClick={() => { void archive() }}>{entry.archived ? 'Restore' : 'Archive'}</Button>}
      <Button disabled={busy} onClick={requestClose}>Back</Button>
      {manage && <Button variant="primary" busy={busy} disabled={!draft.title.trim() || (kind === 'obligation' && !draft.dueDate)} onClick={() => { void save() }}>Save</Button>}
    </>}>
    {input('Title', 'title', 200)}
    {kind === 'obligation' ? <>
      {input('Due date', 'dueDate', undefined, 'date')}
      <p className="muted">{stepsText(register.reminderDays)}</p>
      <label className="hr-check"><input type="checkbox" checked={draft.done} disabled={!manage} onChange={event => set({ done: event.target.checked })} />Done</label>
      {input('Outcome', 'outcome', 1000)}
    </> : <>
      {input('Case number', 'caseNumber', 100)}
      {input('Court', 'court', 200)}
      <label className="in"><span>Status</span><select value={draft.status} disabled={!manage} onChange={event => set({ status: event.target.value })}>{statuses.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
    </>}
    <fieldset><legend>Who is reminded</legend>
      {people.map(person => <label className="hr-check" key={person.id}><input type="checkbox" disabled={!manage} checked={draft.owners.includes(person.id)} onChange={event => set({ owners: event.target.checked ? [...draft.owners, person.id] : draft.owners.filter(email => email !== person.id) })} />{person.label}</label>)}
    </fieldset>
    <LinkPicker links={draft.links} choices={choices} readOnly={!manage} onChange={links => set({ links })} />
    {!entry && <label className="hr-check"><input type="checkbox" checked={draft.restricted} onChange={event => set({ restricted: event.target.checked })} />Restricted</label>}
    {kind === 'case' && suit && <>
      <h4>Hearings</h4>
      <p className="muted">{stepsText(register.hearingDays)}</p>
      {[...(suit.hearings ?? [])].sort((a, b) => a.date.localeCompare(b.date)).map(item => <div className="cset-row" key={item.id}>
        <span>{fmtDate(item.date)}{item.cancelled ? ' · Cancelled' : ''} <small className="muted">{mask([item.purpose, item.outcome].filter(Boolean).join(' · '))}</small></span>
        {manage && <Button size="sm" onClick={() => { hadHearing.current = true; setHearing({ hearingId: item.id, date: item.date, purpose: item.purpose, outcome: item.outcome, cancelled: item.cancelled }) }}>Edit hearing</Button>}
      </div>)}
      {manage && !hearing && <Button size="sm" autoFocus={hadHearing.current} onClick={() => { hadHearing.current = true; setHearing(BLANK_HEARING) }}>Add hearing</Button>}
      {hearing && <fieldset><legend>{hearing.hearingId ? 'Edit hearing' : 'New hearing'}</legend>
        <label className="in"><span>Date</span><input type="date" autoFocus value={hearing.date} onChange={event => setHearing({ ...hearing, date: event.target.value })} /></label>
        <label className="in"><span>Purpose</span><input value={hearing.purpose} maxLength={200} onChange={event => setHearing({ ...hearing, purpose: event.target.value })} /></label>
        <label className="in"><span>Outcome</span><input value={hearing.outcome} maxLength={1000} onChange={event => setHearing({ ...hearing, outcome: event.target.value })} /></label>
        {hearing.hearingId && <label className="hr-check"><input type="checkbox" checked={hearing.cancelled} onChange={event => setHearing({ ...hearing, cancelled: event.target.checked })} />Cancelled</label>}
        <div className="hr-actions"><Button size="sm" disabled={busy || !hearing.date} onClick={() => { void saveHearing() }}>Save hearing</Button><Button size="sm" onClick={() => setHearing(null)}>Cancel hearing edit</Button></div>
      </fieldset>}
    </>}
    {entry && isAdmin && <Button size="sm" onClick={() => setAccess(true)}>Who may see this</Button>}
    {done && <Banner tone="good" refusal>{done}</Banner>}
    {error && <Banner tone="bad" refusal>{error}</Banner>}
    {access && entry && <AccessDialog kind={kind} item={entry} staff={staff} onStale={onStale} onClose={() => setAccess(false)} onSaved={() => { setAccess(false); onChanged(entry.id) }} />}
  </Dialog>)
}
