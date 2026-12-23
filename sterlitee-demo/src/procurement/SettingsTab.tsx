import { useState } from 'react'
import { Plus } from 'lucide-react'
import { sanitizeProcSettings, type Item, type ProcSettings } from '../../functions/src/procurement/procLib'
import { ROLES } from '../auth/roles'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { EmptyState } from '../ui/EmptyState'
import { Field } from '../ui/Field'
import { LoadError } from '../ui/LoadError'
import { Panel } from '../ui/Panel'
import { SkeletonRows } from '../ui/Skeleton'
import { Behind } from './parts'
import { useProcList, useWrite, type CatalogueItem, type ListOf } from './procClient'

const LISTS = [['units', 'Units'], ['categories', 'Categories'], ['stores', 'Stores'], ['kycDocs', 'Vendor documents']] as const
const ROLE_SETS = [['requestRoles', 'Who raises requisitions'], ['buyRoles', 'Who buys (quotes, orders, vendors)'], ['storeRoles', 'Who receives and issues goods'], ['viewRoles', 'Who may only look']] as const
const PERCENTS = [['qtyTolerancePct', 'Quantity allowed over the requisition or order (%)'], ['amountTolerancePct', 'Amount allowed over, and under on bills (%)'], ['priceAlertPct', 'Point out a price rise above (%)']] as const

export function SettingsTab({ notify }: { notify: (message: string) => void }) {
  const list = useProcList<CatalogueItem>('item')
  // The settings as the form opened them. Only a save or Reload starts it again, so typed text survives a refusal.
  const [opened, setOpened] = useState<ListOf<unknown> | null>(null)
  if (!opened && list.data && !list.stale) setOpened(list.data)
  const restart = () => { setOpened(null); list.reload() }
  if (list.error && !list.data) return <LoadError message="Couldn't load the settings" detail={list.error} onRetry={list.reload} />
  if (!list.data) return <SkeletonRows />
  if (!list.data.isAdmin) return <EmptyState message="Only an admin changes the purchase settings." />
  if (!opened) return <><Behind list={list} /><SkeletonRows /></>
  return <><Behind list={list} /><SettingsForm list={opened} onSaved={() => { notify('Settings saved'); restart() }} onReload={restart} /></>
}

export function SettingsForm({ list, onSaved, onReload }: { list: ListOf<unknown>; onSaved: () => void; onReload: () => void }) {
  const [draft, setDraft] = useState<ProcSettings>(list.settings)
  const [percents, setPercents] = useState(() => Object.fromEntries(PERCENTS.map(([key]) => [key, String(list.settings[key])])))
  const { busy, error, setError, run } = useWrite()
  const set = (patch: Partial<ProcSettings>) => setDraft(current => ({ ...current, ...patch }))
  const roles = [...new Map([...ROLES, ...(list.roles ?? [])].map(role => [role.id, role.label]))].filter(([id]) => id !== 'admin')
  const toggle = <T extends string>(chosen: T[], id: T, on: boolean) => (on ? [...chosen, id] : chosen.filter(value => value !== id))
  const save = async () => {
    const numbers: Record<string, number> = {}
    for (const [key, label] of PERCENTS) {
      const value = Number(percents[key])
      if (!percents[key].trim() || !(value >= 0 && value <= 100)) return setError(`${label}: 0 to 100`)
      numbers[key] = value
    }
    if (LISTS.some(([key]) => draft[key].some(row => !row.label.trim()))) return setError('Every list entry needs a name')
    // The server drops an entry whose name matches another's, so say so here instead of reporting it saved.
    const kept = sanitizeProcSettings(draft)
    const clash = LISTS.find(([key]) => kept[key].length < draft[key].length)
    if (clash) return setError(`${clash[1]}: two entries have the same name, or a name has no letters or digits`)
    if (await run('procSettingsSave', { ...draft, ...numbers, version: list.version })) onSaved()
  }
  const setRow = (key: (typeof LISTS)[number][0], index: number, patch: Partial<Item>) => set({ [key]: draft[key].map((row, i) => (i === index ? { ...row, ...patch } : row)) })
  return (
    <>
      {error && <Banner tone="bad" refusal action={{ label: 'Reload', onClick: onReload }}>{error}</Banner>}
      <div className="proc-cards">
        {ROLE_SETS.map(([key, title]) => (
          <Panel key={key} title={title}>
            {roles.map(([id, label]) => <label key={id} className="chk-row"><input type="checkbox" checked={draft[key].includes(id)} onChange={event => set({ [key]: toggle(draft[key], id, event.target.checked) })} />{label}</label>)}
          </Panel>
        ))}
        <p className="muted">Roles ticked here also get the Purchase page in their menu.</p>
        {LISTS.map(([key, title]) => (
          <Panel key={key} title={title} actions={<Button size="sm" icon={<Plus size={16} />} onClick={() => set({ [key]: [...draft[key], { id: '', label: '', active: true }] })}>Add</Button>}>
            {draft[key].map((row, index) => (
              <div key={index} className="proc-entry">
                <Field label={`Name ${index + 1}`} required><input maxLength={60} value={row.label} onChange={event => setRow(key, index, { label: event.target.value })} /></Field>
                <label className="chk-row"><input type="checkbox" checked={row.active} onChange={event => setRow(key, index, { active: event.target.checked })} />In use</label>
              </div>
            ))}
          </Panel>
        ))}
        <Panel title="Limits">
          {PERCENTS.map(([key, label]) => <Field key={key} label={label} required><input inputMode="decimal" value={percents[key]} onChange={event => setPercents(current => ({ ...current, [key]: event.target.value }))} /></Field>)}
        </Panel>
        <Panel title="Checks">
          <label className="chk-row"><input type="checkbox" checked={draft.requireVendorKyc} onChange={event => set({ requireVendorKyc: event.target.checked })} />New orders need a checked vendor</label>
          <label className="chk-row"><input type="checkbox" checked={draft.holdDuplicates} onChange={event => set({ holdDuplicates: event.target.checked })} />Hold a bill with the same vendor, date and total as another</label>
          {(['bill', 'expense'] as const).map(kind => (
            <label key={kind} className="chk-row"><input type="checkbox" checked={draft.poRequiredKinds.includes(kind)} onChange={event => set({ poRequiredKinds: toggle(draft.poRequiredKinds, kind, event.target.checked) })} />{kind === 'bill' ? 'A vendor bill' : 'An expense'} needs a purchase order</label>
          ))}
        </Panel>
      </div>
      <div className="proc-actions"><Button variant="primary" busy={busy} onClick={save}>Save settings</Button></div>
    </>
  )
}
