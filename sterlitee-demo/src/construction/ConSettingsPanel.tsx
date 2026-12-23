import { useState } from 'react'
import type { Checklist, ConSettings } from '../../functions/src/construction/constructionLib'
import type { Item } from '../../functions/src/legal/legalLib'
import { ListEditor, listErrors } from '../pages/crmSettings/ListEditor'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { Panel } from '../ui/Panel'
import { conCall, type SiteData } from './conClient'
import { useMerged } from './merge'
import { useSend } from './siteUi'

const LISTS = [['activities', 'Activity names', 'Activity'], ['trades', 'Trades', 'Trade'], ['snagTypes', 'Snag kinds', 'Kind'], ['weather', 'Weather', 'Weather']] as const
const NUMBERS = [['correctDays', 'Days a daily report can be corrected', 0], ['alertDays', 'Alert when an activity is this many days late (0 is off)', 0], ['draftDays', 'Days an unsent entry is kept on a phone', 1]] as const
const item = (id: string) => ({ id, label: '', active: true })

export function ConSettingsPanel({ site, roles, refresh }: { site: SiteData; roles: { id: string; label: string }[]; refresh: () => void }) {
  const form = useMerged<ConSettings>(site.settings)
  const [saved, setSaved] = useState(false)
  const { busy, error, send } = useSend(refresh)
  const draft = form.value
  const set = (patch: Partial<ConSettings>) => { setSaved(false); form.set({ ...draft, ...patch }) }
  const errors = [
    ...LISTS.flatMap(([key, title]) => listErrors(title, draft[key])),
    ...listErrors('Checklists', draft.checklists),
    ...draft.checklists.flatMap(list => listErrors(list.label || 'Checklist', list.points)),
    ...NUMBERS.filter(([key, , least]) => !(Number.isInteger(draft[key]) && draft[key] >= least && draft[key] <= 365)).map(([, label, least]) => `${label}: a whole number from ${least} to 365`),
  ]
  const save = () => send(async () => {
    await conCall('conSettingsSave', { ...draft, version: site.version })
    form.settle(draft)
    setSaved(true)
    refresh()
  })
  const ticks = (title: string, key: 'viewRoles' | 'manageRoles') => <fieldset><legend>{title}</legend>
    {[...roles.filter(role => role.id !== 'admin'), ...draft[key].filter(id => !roles.some(role => role.id === id)).map(id => ({ id, label: 'Removed role' }))].map(role => <label className="hr-check" key={role.id}><input type="checkbox" checked={draft[key].includes(role.id)} onChange={event => set({ [key]: event.target.checked ? [...draft[key], role.id] : draft[key].filter(id => id !== role.id) })} />{role.label}</label>)}
  </fieldset>
  return (<Panel title="Construction settings">
    {[...draft.viewRoles, ...draft.manageRoles].some(id => id !== 'admin' && !roles.some(role => role.id === id)) && <Banner tone="warn">A removed role is still ticked. Untick it before saving: a role that no longer exists cannot be saved.</Banner>}
    {ticks('Roles that may see the site pages', 'viewRoles')}
    {ticks('Roles that may enter and change (for example Site engineer)', 'manageRoles')}
    <p className="muted">Roles ticked here also get the Construction page in their menu.</p>
    {NUMBERS.map(([key, label]) => <Field key={key} label={label} required><input type="number" inputMode="numeric" value={Number.isNaN(draft[key]) ? '' : draft[key]} onChange={event => set({ [key]: event.target.value === '' ? NaN : Number(event.target.value) })} /></Field>)}
    {LISTS.map(([key, title, noun]) => <fieldset key={key}><legend>{title}</legend>
      <ListEditor items={draft[key]} noun={noun} blank={item} onChange={(next: Item[]) => set({ [key]: next })} />
    </fieldset>)}
    <fieldset><legend>Checklists</legend>
      <ListEditor items={draft.checklists} noun="Checklist" blank={(id: string): Checklist => ({ ...item(id), points: [] })} onChange={(checklists: Checklist[]) => set({ checklists })} />
    </fieldset>
    {draft.checklists.map(list => <fieldset key={list.id}><legend>Points: {list.label || 'new checklist'}</legend>
      <ListEditor items={list.points} noun="Point" blank={item} onChange={(points: Item[]) => set({ checklists: draft.checklists.map(other => (other.id === list.id ? { ...other, points } : other)) })} />
    </fieldset>)}
    {errors.map((message, index) => <Banner tone="bad" refusal={index === 0} key={message}>{message}</Banner>)}
    {error && <Banner tone="bad" refusal>{error}</Banner>}
    {saved && <Banner tone="good" refusal>Saved</Banner>}
    <Button variant="primary" busy={busy} disabled={errors.length > 0} onClick={() => { void save() }}>Save settings</Button>
  </Panel>)
}
