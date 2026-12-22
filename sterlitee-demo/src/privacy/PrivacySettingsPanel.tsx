import { useEffect, useRef, useState } from 'react'
import type { PrivacySettings, Rule } from '../../functions/src/privacy/privacyLib'
import { useCrm } from '../crm/context'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { Panel } from '../ui/Panel'
import { privacyCall } from './privacyClient'

type Props = { settings: PrivacySettings; version: number; roles: { id: string; label: string }[]; onSaved: () => void; saved?: boolean }

const lines = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean)

export function PrivacySettingsPanel({ settings, version, roles, onSaved, saved = false }: Props) {
  const { statuses } = useCrm()
  const [draft, setDraft] = useState(() => ({ ...settings, purposes: settings.purposes.join('\n'), channels: settings.channels.join('\n') }))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Adding or removing a rule moves the buttons, so focus goes where the work is.
  const [added, setAdded] = useState('')
  const [removed, setRemoved] = useState(0)
  const form = useRef<HTMLDivElement>(null)
  useEffect(() => { if (removed) form.current?.querySelector<HTMLElement>('[data-add-rule]')?.focus() }, [removed])
  const set = (patch: Partial<typeof draft>) => setDraft(current => ({ ...current, ...patch }))
  const setRule = (index: number, patch: Partial<Rule>) => set({ retention: draft.retention.map((rule, at) => (at === index ? { ...rule, ...patch } : rule)) })
  const badMonths = draft.retention.some(rule => !(Number.isInteger(rule.months) && rule.months >= 1 && rule.months <= 600))
  // A stored id that no longer exists stays visible, so it can be taken off.
  const withGone = (list: { id: string; label: string }[], chosen: string[], what: string) => [...list, ...chosen.filter(id => !list.some(item => item.id === id)).map(id => ({ id, label: `${id} (removed ${what})` }))]
  const save = async () => {
    setError('')
    setBusy(true)
    try {
      await privacyCall('privacySettingsSave', { ...draft, purposes: lines(draft.purposes), channels: lines(draft.channels), version })
      onSaved()
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const addRule = () => { const id = crypto.randomUUID(); setAdded(id); set({ retention: [...draft.retention, { id, label: '', months: 36, statuses: [], enabled: false }] }) }
  return (<Panel title="Privacy settings">
    <div ref={form}>
    <fieldset><legend>Who besides admin may use privacy tools</legend>
      <p>Roles ticked here also get the Privacy page in their menu.</p>
      {withGone(roles, draft.roles, 'role').filter(role => role.id !== 'admin').map(role => <label className="hr-check" key={role.id}><input type="checkbox" checked={draft.roles.includes(role.id)} onChange={event => set({ roles: event.target.checked ? [...draft.roles, role.id] : draft.roles.filter(id => id !== role.id) })} />{role.label}</label>)}
    </fieldset>
    {draft.roles.some(id => !roles.some(role => role.id === id)) && <Banner tone="warn">A removed role is still ticked. Untick it and save: that role no longer exists.</Banner>}
    <label className="hr-check"><input type="checkbox" checked={draft.selfApprove} onChange={event => set({ selfApprove: event.target.checked })} />A person may approve their own erase request</label>
    <Field label="Consent purposes" hint="One per line" required><textarea aria-label="Consent purposes" rows={4} value={draft.purposes} onChange={event => set({ purposes: event.target.value })} /></Field>
    <Field label="Consent channels" hint="One per line" required><textarea aria-label="Consent channels" rows={4} value={draft.channels} onChange={event => set({ channels: event.target.value })} /></Field>
    {draft.retention.map((rule, index) => <fieldset key={rule.id}><legend>Retention rule {index + 1}</legend>
      <label className="hr-check"><input type="checkbox" checked={rule.enabled} onChange={event => setRule(index, { enabled: event.target.checked })} />Switched on</label>
      <label className="in"><span>Name</span><input autoFocus={rule.id === added} value={rule.label} maxLength={80} onChange={event => setRule(index, { label: event.target.value })} /></label>
      <label className="in"><span>Months without contact</span><input type="number" inputMode="numeric" min={1} max={600} value={Number.isNaN(rule.months) ? '' : rule.months} onChange={event => setRule(index, { months: event.target.value === '' ? NaN : Number(event.target.value) })} /></label>
      <details><summary>Lead statuses ({rule.statuses.length ? `${rule.statuses.length} ticked` : 'none ticked: all'})</summary>
        {withGone(statuses, rule.statuses, 'status').map(status => <label className="hr-check" key={status.id}><input type="checkbox" checked={rule.statuses.includes(status.id)} onChange={event => setRule(index, { statuses: event.target.checked ? [...rule.statuses, status.id] : rule.statuses.filter(id => id !== status.id) })} />{status.label}</label>)}
      </details>
      <Button size="sm" onClick={() => { set({ retention: draft.retention.filter((_, at) => at !== index) }); setRemoved(count => count + 1) }}>Remove rule</Button>
    </fieldset>)}
    <Button data-add-rule="" disabled={draft.retention.length >= 20} onClick={addRule}>Add rule</Button>
    {error && <Banner tone="bad" refusal>{error}</Banner>}
    {badMonths && <Banner tone="bad">Months must be a whole number from 1 to 600.</Banner>}
    <Button variant="primary" autoFocus={saved} busy={busy} disabled={badMonths} onClick={() => { void save() }}>Save settings</Button>
    </div>
  </Panel>)
}
