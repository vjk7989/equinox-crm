import { freshDefaultLists, sanitizeLists, type ConfigItem, type Lists } from '../../../functions/src/crm/listsLib'
import { DEFAULT_INVENTORY_CONTROLS, MAP_TRACKS, sanitizeInventoryControls, type MapTrack } from '../../../functions/src/crm/unitControlsLib'
import { ListEditor, listErrors } from './ListEditor'
import { SectionFrame, useDraft, type SectionProps } from './section'

type ListKey = 'agreementStatuses' | 'registrationStatuses' | 'constructionStatuses' | 'restrictionTypes' | 'ownerParties'
const LISTS: { name: ListKey; title: string; noun: string }[] = [
  { name: 'agreementStatuses', title: 'Agreement statuses', noun: 'Status' },
  { name: 'registrationStatuses', title: 'Registration statuses', noun: 'Status' },
  { name: 'constructionStatuses', title: 'Construction statuses', noun: 'Status' },
  { name: 'restrictionTypes', title: 'Restriction types', noun: 'Type' },
  { name: 'ownerParties', title: 'Owner parties', noun: 'Party' },
]
const TRACK_LABELS: Record<MapTrack, string> = { sales: 'Sales status', agreement: 'Agreement status', registration: 'Registration status', construction: 'Construction status' }

// Numbers are held as text while typing so a field can be empty on the way to a new value.
type Draft = { blockHours: string; extendHours: string; maxExtensions: string; velocityPerMonth: string; blockRoles: string[]; mapTrack: MapTrack; lists: Pick<Lists, ListKey> }

const pick = (lists: Lists): Pick<Lists, ListKey> => Object.fromEntries(LISTS.map(item => [item.name, lists[item.name]])) as Pick<Lists, ListKey>
const draftOf = (settings: SectionProps['settings']): Draft => {
  const c = settings.inventoryControls
  return { blockHours: String(c.blockHours), extendHours: String(c.extendHours), maxExtensions: String(c.maxExtensions), velocityPerMonth: String(c.velocityPerMonth), blockRoles: c.blockRoles, mapTrack: c.mapTrack, lists: pick(settings.lists) }
}
const whole = (value: string, min: number) => /^\d+$/.test(value.trim()) && Number(value) >= min

export function InventoryControlsSection({ settings, save, notify, roles }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(draftOf(settings))
  const errors = [
    ...(whole(draft.blockHours, 1) ? [] : ['Block hours must be a whole number of 1 or more']),
    ...(whole(draft.extendHours, 1) ? [] : ['Extension hours must be a whole number of 1 or more']),
    ...(whole(draft.maxExtensions, 0) ? [] : ['Extensions allowed must be a whole number, 0 or more']),
    ...(whole(draft.velocityPerMonth, 0) ? [] : ['Sales target must be a whole number, 0 or more']),
    ...LISTS.flatMap(item => listErrors(item.title, draft.lists[item.name])),
  ]
  const commit = () => {
    const controls = sanitizeInventoryControls({ blockHours: Number(draft.blockHours), extendHours: Number(draft.extendHours), maxExtensions: Number(draft.maxExtensions), velocityPerMonth: Number(draft.velocityPerMonth), blockRoles: draft.blockRoles.filter(id => roles.some(role => role.id === id)), mapTrack: draft.mapTrack })
    save(current => ({ ...current, inventoryControls: controls, lists: sanitizeLists({ ...current.lists, ...draft.lists }) }))
    notify('Saved')
  }
  const reset = () => setDraft(draftOf({ ...settings, inventoryControls: DEFAULT_INVENTORY_CONTROLS, lists: { ...settings.lists, ...pick(freshDefaultLists()) } }))
  const text = (key: 'blockHours' | 'extendHours' | 'maxExtensions' | 'velocityPerMonth', label: string, hint: string) => (
    <label className="cset-field"><span>{label}</span>
      <input inputMode="numeric" value={draft[key]} onChange={event => setDraft({ ...draft, [key]: event.target.value })} />
      <span className="hr-muted">{hint}</span>
    </label>
  )
  const toggleRole = (id: string, on: boolean) => setDraft({ ...draft, blockRoles: on ? [...draft.blockRoles, id] : draft.blockRoles.filter(role => role !== id) })
  return (
    <SectionFrame title="Villa controls" hint="How long a villa can be blocked for a buyer, who can block, the sales target and the map colours, plus the status lists for agreement, registration and construction, restriction types and owner parties." dirty={dirty} errors={errors} onSave={commit} onReset={reset}>
      <div>
        <h3>Blocking</h3>
        {text('blockHours', 'Block lasts (hours)', 'A blocked villa returns to available after this time.')}
        {text('extendHours', 'Each extension adds (hours)', '')}
        {text('maxExtensions', 'Extensions allowed per block', '0 means a block cannot be extended.')}
        <p className="hr-muted">Who can block a villa. Admin always can.</p>
        <div className="hr-checks">
          {roles.filter(role => role.id !== 'admin').map(role => (
            <label key={role.id} className="hr-check"><input type="checkbox" checked={draft.blockRoles.includes(role.id)} onChange={event => toggleRole(role.id, event.target.checked)} />{role.label}</label>
          ))}
        </div>
      </div>
      <div>
        <h3>Reports and map</h3>
        {text('velocityPerMonth', 'Villas to sell per month', 'The target the inventory report compares sales against.')}
        <label className="cset-field"><span>Site map colours show</span>
          <select value={draft.mapTrack} onChange={event => setDraft({ ...draft, mapTrack: event.target.value as MapTrack })}>{MAP_TRACKS.map(track => <option key={track} value={track}>{TRACK_LABELS[track]}</option>)}</select>
        </label>
      </div>
      {LISTS.map(item => (
        <div key={item.name}>
          <h3>{item.title}</h3>
          <ListEditor items={draft.lists[item.name]} noun={item.noun} withColor blank={id => ({ id, label: '', active: true } as ConfigItem)} onChange={items => setDraft({ ...draft, lists: { ...draft.lists, [item.name]: items } })} />
        </div>
      ))}
    </SectionFrame>
  )
}
