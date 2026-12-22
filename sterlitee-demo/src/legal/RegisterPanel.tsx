import { useEffect, useRef, useState } from 'react'
import { useMaskName } from '../crm/mask'
import type { Staff } from '../crm/staff'
import { fmtDate } from '../data/util'
import { privacyCall as legalCall } from '../privacy/privacyClient'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList } from '../ui/DataList'
import { EntryDialog } from './EntryDialog'
import { labelIn, type Case, type Choices, type Entry, type Obligation, type Register } from './legalTypes'

// The next date that matters: an obligation's due date, a case's next hearing still to come.
export const nextDate = (entry: Entry, today: string) => 'dueDate' in entry
  ? (entry as Obligation).dueDate
  : ((entry as Case).hearings ?? []).filter(item => !item.cancelled && item.date >= today).map(item => item.date).sort()[0] ?? ''

export function RegisterPanel({ kind, choices, staff, isAdmin, today }: { kind: 'case' | 'obligation'; choices: Choices; staff: Staff[]; isAdmin: boolean; today: string }) {
  const mask = useMaskName()
  const [register, setRegister] = useState<Register | null>(null)
  const [error, setError] = useState('')
  // Not being let in is not a fault.
  const [denied, setDenied] = useState(false)
  const [archived, setArchived] = useState(false)
  const [opened, setOpened] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  // "Try again" and "Archived" are redrawn by their own tap, so focus is given back to them.
  const region = useRef<HTMLDivElement>(null)
  const toggled = useRef(false)
  useEffect(() => {
    let current = true
    setError('')
    setDenied(false)
    legalCall<Register>('legalRegisterList', { kind, archived }).then(result => { if (current) setRegister(result) }, (failure: Error & { denied?: boolean }) => { if (current) { setError(failure.message); setDenied(failure.denied === true) } })
    return () => { current = false }
  }, [kind, archived, reload])
  const toggle = <label className="hr-check"><input type="checkbox" autoFocus={toggled.current} checked={archived} onChange={event => { toggled.current = true; setRegister(null); setOpened(null); setArchived(event.target.checked) }} />Archived</label>
  const failed = error && <><Banner tone={denied ? 'info' : 'bad'}>{denied ? `${error.replace(/\.$/, '')}. An admin can add your role under Legal, Settings.` : error}</Banner><Button size="sm" onClick={() => { region.current?.focus(); setReload(count => count + 1) }}>Try again</Button></>
  if (!register) return <div ref={region} tabIndex={-1}>{toggle}{failed || <p className="muted">Loading…</p>}</div>
  const entry = register.items.find(item => item.id === opened)
  // Soonest first; without a date last.
  const rows = [...register.items].sort((a, b) => (nextDate(a, today) || '9999').localeCompare(nextDate(b, today) || '9999'))
  const state = (item: Entry) => {
    if (kind === 'case') return labelIn(register.caseStatuses, (item as Case).status)
    const { status, dueDate } = item as Obligation
    return status === 'done' ? 'Done' : dueDate < today ? 'Overdue' : 'Open'
  }
  return (<div ref={region} tabIndex={-1}>
    <div className="hr-actions">
      {toggle}
      {register.canManage && <Button variant="primary" onClick={() => setOpened('')}>{kind === 'case' ? 'New case' : 'New obligation'}</Button>}
    </div>
    {failed}
    {register.more && <Banner tone="warn">Only the newest records are shown.</Banner>}
    <DataList label={kind === 'case' ? 'Court cases' : 'Obligations'} empty={{ message: 'Nothing here.' }} rows={rows} rowKey={item => item.id} onOpen={item => setOpened(item.id)} columns={[
      { key: 'title', header: 'Title', render: item => <>{mask(item.title)}{item.restricted && <small className="muted"> · Restricted</small>}</> },
      { key: 'date', header: kind === 'case' ? 'Next hearing' : 'Due', render: item => (nextDate(item, today) ? fmtDate(nextDate(item, today)) : 'No date') },
      { key: 'state', header: 'Status', render: state },
    ]} />
    {(opened === '' || entry) && <EntryDialog key={entry?.id ?? 'new'} kind={kind} entry={entry} register={register} choices={choices} staff={staff} isAdmin={isAdmin} onStale={() => setReload(count => count + 1)} onClose={() => setOpened(null)} onChanged={id => { setOpened(id); setReload(count => count + 1) }} />}
  </div>)
}
