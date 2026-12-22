import { useEffect, useRef, useState } from 'react'
import type { Item } from '../../functions/src/legal/legalLib'
import { ListEditor, listErrors } from '../pages/crmSettings/ListEditor'
import { privacyCall as legalCall } from '../privacy/privacyClient'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Panel } from '../ui/Panel'
import { follow, parseSteps, type DocList, type Register } from './legalTypes'

type Draft = { types: Item[]; statuses: Item[]; caseStatuses: Item[]; viewRoles: string[]; manageRoles: string[]; reminderDays: string; hearingDays: string; version: number }
const LISTS = [['types', 'Document types', 'Type'], ['statuses', 'Document statuses', 'Status'], ['caseStatuses', 'Case statuses (Closed is always there)', 'Status']] as const

// Admin only: the legal lists, who may see and change the register, and when to remind.
export function LegalSettingsPanel({ roles }: { roles: { id: string; label: string }[] }) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  // What was sent by the last save; anything changed since then stays when the stored copy is read again.
  const sent = useRef<Draft | null>(null)
  const region = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let current = true
    Promise.all([legalCall<DocList>('legalList', {}), legalCall<Register>('legalRegisterList', { kind: 'case' })]).then(([docs, register]) => {
      const read: Draft = { types: docs.types, statuses: docs.statuses, caseStatuses: register.caseStatuses, viewRoles: docs.viewRoles ?? [], manageRoles: docs.manageRoles ?? [], reminderDays: register.reminderDays.join(', '), hearingDays: register.hearingDays.join(', '), version: docs.version ?? 0 }
      const before = sent.current
      if (current) setDraft(now => (now && before ? follow(now, before, read) : read))
    }, (failure: Error) => { if (current) setError(failure.message) })
    return () => { current = false }
  }, [reload])
  if (!draft) return <div ref={region} tabIndex={-1}>{error ? <Banner tone="bad" action={{ label: 'Try again', onClick: () => { region.current?.focus(); setError(''); setReload(count => count + 1) } }}>{error}</Banner> : <p className="muted">Loading…</p>}</div>
  const set = (patch: Partial<Draft>) => { setSaved(false); setDraft({ ...draft, ...patch }) }
  const reminderDays = parseSteps(draft.reminderDays)
  const hearingDays = parseSteps(draft.hearingDays)
  const errors = [
    ...LISTS.flatMap(([key, title]) => listErrors(title, draft[key])),
    ...(reminderDays && hearingDays ? [] : ['Reminders: up to 6 whole numbers of days, each 0 to 365']),
  ]
  const save = async () => {
    setError('')
    setSaved(false)
    setBusy(true)
    try {
      sent.current = draft
      await legalCall('legalSettingsSave', { ...draft, reminderDays, hearingDays })
      setSaved(true)
      setReload(count => count + 1)
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const ticks = (title: string, key: 'viewRoles' | 'manageRoles') => <fieldset><legend>{title}</legend>
    {[...roles.filter(role => role.id !== 'admin'), ...draft[key].filter(id => !roles.some(role => role.id === id)).map(id => ({ id, label: `${id} (removed role)` }))].map(role => <label className="hr-check" key={role.id}><input type="checkbox" checked={draft[key].includes(role.id)} onChange={event => set({ [key]: event.target.checked ? [...draft[key], role.id] : draft[key].filter(id => id !== role.id) })} />{role.label}</label>)}
  </fieldset>
  const gone = [...draft.viewRoles, ...draft.manageRoles].some(id => !roles.some(role => role.id === id))
  return (<Panel title="Legal settings">
    <p className="muted">Roles ticked here also get the Legal page in their menu.</p>
    {ticks('Roles that may see the register (restricted records stay hidden)', 'viewRoles')}
    {ticks('Roles that may add and change records', 'manageRoles')}
    {gone && <Banner tone="warn">A removed role is still ticked. Untick it and save: that role no longer exists.</Banner>}
    <label className="in"><span>Remind before an obligation is due (days, up to 6; empty is off)</span><input value={draft.reminderDays} onChange={event => set({ reminderDays: event.target.value })} /></label>
    <label className="in"><span>Remind before a hearing (days, up to 6; empty is off)</span><input value={draft.hearingDays} onChange={event => set({ hearingDays: event.target.value })} /></label>
    {LISTS.map(([key, title, noun]) => <fieldset key={key}><legend>{title}</legend>
      <ListEditor items={draft[key]} noun={noun} blank={id => ({ id, label: '', active: true })} onChange={(next: Item[]) => set({ [key]: next })} />
    </fieldset>)}
    {errors.map(message => <Banner tone="bad" key={message}>{message}</Banner>)}
    {error && <Banner tone="bad" refusal>{error}</Banner>}
    {saved && <Banner tone="good" refusal>Saved</Banner>}
    <Button variant="primary" busy={busy} disabled={errors.length > 0} onClick={() => { void save() }}>Save settings</Button>
  </Panel>)
}
