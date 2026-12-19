import { GRE_LIST_SEEDS, FIELD_DEFS, LISTED_FIELDS, greItemId, type GreListedField, type GreSettings } from '../../../functions/src/crm/greLib'
import type { ConfigItem, CustomList } from '../../../functions/src/crm/listsLib'
import { ListEditor, listErrors } from './ListEditor'

const SYS_TITLES: Record<string, string> = {
  'sys:budgetRanges': 'Budget ranges (Lead options)', 'sys:sources': 'Lead sources (Lead options)', 'sys:configs': 'Configurations (Lead options)',
  'sys:temperatures': 'Temperatures (Lead options)', 'sys:cities': 'Cities and areas (Lead options)', villaTypes: 'Villa types (Villa types settings)',
}
const blank = (id: string): ConfigItem => ({ id, label: '', active: true })
export const GRE_LIST_IDS = Object.keys(GRE_LIST_SEEDS)
const labelOfField = (key: GreListedField) => FIELD_DEFS.find(entry => entry.key === key)?.label ?? key

// The saved custom list, or the original tablet seed until the admin saves (saving writes it into lists.custom).
export function greCustomDraft(saved: Record<string, CustomList> | undefined): Record<string, CustomList> {
  return Object.fromEntries(GRE_LIST_IDS.map(id => [id, saved?.[id] ?? { label: GRE_LIST_SEEDS[id].label, module: 'general', items: GRE_LIST_SEEDS[id].items.map(label => ({ id: greItemId(label), label, active: true })) }]))
}
const customIdOf = (ref: string) => (ref.startsWith('custom:') ? ref.slice(7) : '')

export function greListErrors(gre: GreSettings, custom: Record<string, CustomList>): string[] {
  const used = new Set(LISTED_FIELDS.map(key => customIdOf(gre.lists[key])).filter(id => custom[id]))
  return [...used].flatMap(id => listErrors(custom[id].label, custom[id].items, { optional: true }))
}

type Props = { gre: GreSettings; onGre: (gre: GreSettings) => void; custom: Record<string, CustomList>; onCustom: (custom: Record<string, CustomList>) => void; savedCustom: Record<string, CustomList> }

export function GreListsPanel({ gre, onGre, custom, onCustom, savedCustom }: Props) {
  const options = [...Object.keys(SYS_TITLES).map(ref => [ref, SYS_TITLES[ref]]), ...Object.entries({ ...savedCustom, ...custom }).map(([id, list]) => [`custom:${id}`, `${list.label || id} (custom list)`])]
  const shown = [...new Set(LISTED_FIELDS.map(key => customIdOf(gre.lists[key])).filter(id => id && custom[id] && GRE_LIST_SEEDS[id]))]
  return (
    <div>
      <h3>Option lists</h3>
      <p className="hr-muted">Choose which list feeds each choice on the desk form.</p>
      <div className="cset-grid">
        {LISTED_FIELDS.map(key => (
          <label key={key}><span>{labelOfField(key)}</span>
            <select aria-label={`${labelOfField(key)} list`} value={gre.lists[key]} onChange={event => onGre({ ...gre, lists: { ...gre.lists, [key]: event.target.value } })}>
              {options.map(([ref, title]) => <option key={ref} value={ref}>{title}</option>)}
            </select>
            {!customIdOf(gre.lists[key]) && <small className="hr-muted">{gre.lists[key] === 'villaTypes' ? 'Edited in Villa types' : 'Edited in Lead options'}</small>}
            {customIdOf(gre.lists[key]) && !GRE_LIST_SEEDS[customIdOf(gre.lists[key])] && <small className="hr-muted">Edited in Custom lists</small>}
          </label>
        ))}
      </div>
      {shown.map(id => (
        <div key={id}>
          <b>{custom[id].label}</b>
          <ListEditor items={custom[id].items} noun="Option" blank={blank} onChange={items => onCustom({ ...custom, [id]: { ...custom[id], items } })} />
        </div>
      ))}
    </div>
  )
}
