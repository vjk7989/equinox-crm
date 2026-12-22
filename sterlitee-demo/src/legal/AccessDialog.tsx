import { useEffect, useRef, useState } from 'react'
import { useCrmSettings } from '../crm/crmSettings'
import type { Staff } from '../crm/staff'
import { privacyCall as legalCall } from '../privacy/privacyClient'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { follow, staffChoices } from './legalTypes'

type Item = { id: string; rev?: number; restricted?: boolean; allowed?: string[] }
const storedOf = (item: Item) => ({ restricted: Boolean(item.restricted), allowed: item.allowed ?? [] })

// Admin only: who may see one restricted record.
export function AccessDialog({ kind, item, staff, onSaved, onStale, onClose }: { kind: 'document' | 'case' | 'obligation'; item: Item; staff: (Staff & { roleId?: string })[]; onSaved: () => void; onStale?: () => void; onClose: () => void }) {
  const [draft, setDraft] = useState(() => storedOf(item))
  const { restricted, allowed } = draft
  const base = useRef(storedOf(item))
  useEffect(() => {
    const before = base.current
    const next = (base.current = storedOf(item))
    // Person by person: what was ticked or unticked here is applied to the newest list, so nobody added elsewhere is dropped.
    setDraft(current => ({
      restricted: follow(current, before, next).restricted,
      allowed: [...new Set([...next.allowed, ...current.allowed.filter(email => !before.allowed.includes(email))])].filter(email => current.allowed.includes(email) || !before.allowed.includes(email)),
    }))
  }, [item.rev])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const save = async () => {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    setError('')
    try {
      await legalCall('legalAccessSet', { docId: item.id, kind, rev: item.rev, restricted, allowed })
      onSaved()
    } catch (failure) {
      setError((failure as Error).message)
      setBusy(false)
      sending.current = false
      onStale?.()
    }
  }
  // Only someone whose role has the Legal page can be named; the server checks it again.
  const withPage = (useCrmSettings().permissions as { legalRoles?: string[] }).legalRoles
  const noPage = (email: string) => {
    const role = staff.find(person => person.email === email)?.roleId
    return !!withPage && !!role && role !== 'admin' && !withPage.includes(role)
  }
  const people = staffChoices(staff, allowed)
  return (<Dialog title="Who may see this" onClose={onClose} busy={busy} bodyClass="one legal-wrap"
    footer={requestClose => <><Button disabled={busy} onClick={requestClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => { void save() }}>Save access</Button></>}>
    <label className="hr-check"><input type="checkbox" checked={restricted} onChange={event => setDraft({ ...draft, restricted: event.target.checked })} />Restricted: only admins and the people ticked</label>
    {restricted && <fieldset><legend>People</legend>
      {people.map(person => <label className="hr-check" key={person.id}><input type="checkbox" checked={allowed.includes(person.id)} disabled={noPage(person.id) && !allowed.includes(person.id)} onChange={event => setDraft({ ...draft, allowed: event.target.checked ? [...allowed, person.id] : allowed.filter(email => email !== person.id) })} />{person.label}{noPage(person.id) ? ' (their role does not have the Legal page)' : ''}</label>)}
    </fieldset>}
    {error && <Banner tone="bad" refusal>{error}</Banner>}
  </Dialog>)
}
