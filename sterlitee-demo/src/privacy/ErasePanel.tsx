import { useEffect, useRef, useState } from 'react'
import { useApprovals } from '../crm/approvalsClient'
import { useMaskName } from '../crm/mask'
import { fmtDate } from '../data/util'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList } from '../ui/DataList'
import { Panel } from '../ui/Panel'
import { ERASE_STATUS, EraseDetail } from './EraseDetail'
import { kindOf } from './eraseText'
import { privacyCall } from './privacyClient'

type Found = { records: { collection: string; id: string; name: string }[]; more: boolean }
type Listed = { id: string; status: string; looked: string; requestedBy: string; requestedAt: string }

export function ErasePanel({ email, roleId }: { email: string; roleId: string }) {
  const mask = useMaskName()
  const [who, setWho] = useState({ phone: '', email: '', name: '' })
  const [found, setFound] = useState<Found | null>(null)
  const [reason, setReason] = useState('')
  const [people, setPeople] = useState<string[]>([])
  const [chosen, setChosen] = useState<string[]>([])
  const [shared, setShared] = useState<Found['records']>([])
  // A notification links to one request: #/privacy/<id>.
  const [opened, setOpened] = useState(() => ({ id: decodeURIComponent((globalThis.location?.hash ?? '').match(/^#\/?privacy\/([^/]+)/)?.[1] ?? ''), times: 0 }))
  const [waiting, setWaiting] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const { rows } = useApprovals(email, roleId)
  // Raised whenever the person typed changes, so an answer about the earlier one is dropped.
  const asked = useRef(0)
  const [requests, setRequests] = useState<Listed[]>([])
  const [listError, setListError] = useState('')
  const [changes, setChanges] = useState(0)
  // A call disables the button that was pressed, so focus is moved to what it brought back.
  const results = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { if (found) results.current?.focus() }, [found])
  useEffect(() => {
    if (!opened.id) return
    heading.current?.scrollIntoView({ block: 'start' })
    heading.current?.focus({ preventScroll: true })
  }, [opened])
  // An approval moving is the sign that the list is out of date.
  const moved = rows.filter(row => row.type === 'privacy-erase').map(row => `${row.id} ${row.status}`).join()
  useEffect(() => {
    let current = true
    privacyCall<{ requests?: Listed[] }>('privacyRequestList').then(result => { if (current) { setRequests(result.requests ?? []); setListError('') } }, (failure: Error) => { if (current) setListError(failure.message) })
    return () => { current = false }
  }, [moved, opened.id, changes])
  const run = async (action: (current: () => boolean) => Promise<void>) => {
    const mine = ++asked.current
    const current = () => mine === asked.current
    setError('')
    setBusy(true)
    try { await action(current) } catch (failure) {
      const { message, people: several } = failure as Error & { people?: string[] }
      const names = several ?? (message.startsWith('Choose from: ') ? message.slice('Choose from: '.length).split('; ') : null)
      if (!current()) return
      if (names) {
        setPeople(names)
        setChosen(ticked => ticked.filter(name => names.includes(name)))
      }
      setError(several ? 'Several people share this number or email. Tick each person to erase.' : message)
      // Shows which records each name covers; the choice still works without it.
      if (several) await privacyCall<Found>('privacyFind', { phone: who.phone, email: who.email, name: '' }).then(result => { if (current()) setShared(result.records ?? []) }, () => {})
    } finally { if (current()) setBusy(false) }
  }
  // Another person's details make the earlier result and choice wrong.
  const set = (patch: Partial<typeof who>) => { asked.current++; setWaiting(''); setBusy(false); setWho({ ...who, ...patch }); setFound(null); setShared([]); setPeople([]); setChosen([]); setError('') }
  const find = () => run(async current => {
    const result = await privacyCall<Found>('privacyFind', who)
    if (current()) setFound(result)
  })
  const request = () => run(async current => {
    // Saved for an admin to check is not a failure: the request is there, and it is opened like any other.
    const made = await privacyCall<{ id: string; told?: string }>('privacyEraseRequest', { phone: who.phone, email: who.email, reason, ...(people.length ? { people: chosen } : {}) })
      .catch((failure: Error & { check?: string }) => { if (!failure.check) throw failure; return { id: failure.check, told: failure.message } })
    setOpened({ id: made.id, times: 0 })
    setChanges(count => count + 1)
    if (!current()) return
    set({ phone: '', email: '', name: '' })
    setReason('')
    setWaiting(made.told ?? '')
  })
  // Records are counted by the name on them.
  const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ')
  const covers = (records: Found['records'], name: string) => {
    const mine = records.filter(record => nameKey(record.name) === nameKey(name))
    const kinds = [...new Set(mine.map(record => kindOf(record.collection)))]
    return mine.length ? `${mine.length} record${mine.length > 1 ? 's' : ''}: ${kinds.map(kind => `${kind} ${mine.filter(record => kindOf(record.collection) === kind).length}`).join(', ')}` : ''
  }
  const ending = (name: string) => { const digits = name.replace(/\D/g, ''); return digits.length >= 6 ? `ending ${digits.slice(-4)}` : '' }
  const repeated = [...new Map((found?.records ?? []).filter(record => record.name).map(record => [nameKey(record.name), record.name])).values()]
    .filter(name => found!.records.filter(record => nameKey(record.name) === nameKey(name)).length > 1)
  return (<>
    <Panel title="Find a person">
      <label className="in"><span>Phone</span><input type="tel" value={who.phone} onChange={event => set({ phone: event.target.value })} /></label>
      <label className="in"><span>Email</span><input type="email" value={who.email} onChange={event => set({ email: event.target.value })} /></label>
      <label className="in"><span>Name</span><input value={who.name} onChange={event => set({ name: event.target.value })} /></label>
      <Button busy={busy} disabled={!who.phone && !who.email && !who.name} onClick={() => { void find() }}>Find</Button>
      <div ref={results} tabIndex={-1}>
      {found && !found.records.length && <p className="muted">No records found.</p>}
      {found?.records.map(record => <p key={record.collection + record.id}>{mask(record.name) || 'No name'} <small className="muted">{kindOf(record.collection)}</small></p>)}
      {repeated.map(name => <Banner tone="warn" key={name}>{mask(name)}: {covers(found!.records, name)}. Records under one name are one person unless their email, other number or booking differs; then you are asked which.</Banner>)}
      {found?.more && <p className="muted">Only the first records are shown.</p>}
      </div>
    </Panel>
    <Panel title="Ask to erase">
      <p className="muted">Uses the phone or email above. Nothing changes until the request is approved; you then see the exact list.</p>
      <label className="in"><span>Reason</span><input value={reason} maxLength={300} onChange={event => setReason(event.target.value)} /></label>
      {people.length > 0 && <fieldset><legend>Who to erase</legend>
        {people.map(name => <label className="hr-check" key={name}><input type="checkbox" checked={chosen.includes(name)} onChange={event => setChosen(event.target.checked ? [...chosen, name] : chosen.filter(other => other !== name))} />{mask(name)}{[ending(name), covers(shared, name)].filter(Boolean).map(part => ` · ${part}`).join('')}</label>)}
      </fieldset>}
      {error && <Banner tone="bad" refusal>{mask(error)}</Banner>}
      {waiting && <Banner tone="info">{waiting}</Banner>}
      <Button variant="primary" busy={busy} disabled={(!who.phone && !who.email) || !reason.trim() || (people.length > 0 && !chosen.length)} onClick={() => { void request() }}>Ask for approval</Button>
    </Panel>
    <Panel title="Erase requests">
      <div ref={list} tabIndex={-1}>
      {listError && <Banner tone="bad" action={{ label: 'Retry', onClick: () => { list.current?.focus(); setChanges(count => count + 1) } }}>{listError}</Banner>}
      {!requests.length && !opened.id && !listError && <p className="muted">No requests.</p>}
      {requests.length > 0 && <DataList label="Erase requests" empty={{ message: 'No requests.' }} rows={requests} rowKey={row => row.id} columns={[
        { key: 'who', header: 'Person', render: row => row.looked },
        { key: 'by', header: 'Asked by', render: row => mask(row.requestedBy) },
        { key: 'at', header: 'Asked on', render: row => (row.requestedAt ? fmtDate(row.requestedAt) : '') },
        { key: 'status', header: 'Status', render: row => ERASE_STATUS[row.status] ?? row.status },
        { key: 'open', header: 'Action', render: row => <Button size="sm" onClick={() => setOpened(last => ({ id: row.id, times: last.times + 1 }))}>Open</Button> },
      ]} />}
      </div>
      {opened.id && <div className="privacy-detail">
        <h3 ref={heading} tabIndex={-1}>Request details</h3>
        <EraseDetail key={`${opened.id} ${opened.times}`} id={opened.id} canRun onChange={() => setChanges(count => count + 1)} />
      </div>}
    </Panel>
  </>)
}
