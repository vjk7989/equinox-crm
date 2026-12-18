import { Plus, Trash2 } from 'lucide-react'
import { LIST_MODULES, MAX_CUSTOM_LISTS, newCustomId, type CustomList, type ListModule } from '../../../functions/src/crm/listsLib'
import { ListEditor, listErrors } from './ListEditor'
import { useListsSection } from './ListSections'
import { SectionFrame, type SectionProps } from './section'

const MODULE_LABELS: Record<ListModule, string> = { leads: 'Leads', deals: 'Deals', inventory: 'Inventory', visits: 'Site visits', collections: 'Collections', general: 'General' }

export function CustomListsSection(props: SectionProps) {
  const { draft, setDraft, dirty, save, reset } = useListsSection(props, ['custom'])
  const lists = draft.custom ?? {}
  const change = (next: Record<string, CustomList>) => setDraft({ ...draft, custom: next })
  const patch = (id: string, part: Partial<CustomList>) => change({ ...lists, [id]: { ...lists[id], ...part } })
  // A list may have every item hidden, so the "keep one shown" rule of other lists does not apply here.
  const errors = Object.values(lists).flatMap(list => [...(list.label.trim() ? [] : ['List name required']), ...listErrors(list.label.trim() || 'Unnamed list', list.items).filter(error => !error.endsWith('keep at least one item shown'))])
  const usedBy = (id: string) => props.settings.fields.filter(def => def.listId === id).map(def => def.label)
  return (
    <SectionFrame title="Custom lists" hint="Your own pick-lists (for example loss reasons or funding sources). Use them as the choices of a dropdown field under Fields & forms." dirty={dirty} errors={[...new Set(errors)]} onSave={save} onReset={reset}>
      {Object.entries(lists).map(([id, list]) => (
        <div key={id}>
          <div className="cset-row">
            <input aria-label="List name" value={list.label} maxLength={60} onChange={event => patch(id, { label: event.target.value })} />
            <select aria-label="Used in" value={list.module} onChange={event => patch(id, { module: event.target.value as ListModule })}>{LIST_MODULES.map(name => <option key={name} value={name}>{MODULE_LABELS[name]}</option>)}</select>
            {usedBy(id).length > 0 && <span className="hr-muted cset-tag">Used by: {usedBy(id).join(', ')}</span>}
            <button className="ico" aria-label={`Delete list ${list.label}`} disabled={usedBy(id).length > 0} title={usedBy(id).length ? 'Remove or change the fields that use this list first' : undefined} onClick={() => change(Object.fromEntries(Object.entries(lists).filter(([key]) => key !== id)))}><Trash2 size={14} /></button>
          </div>
          <ListEditor items={list.items} noun="Item" withColor blank={itemId => ({ id: itemId, label: '', active: true })} onChange={items => patch(id, { items })} />
        </div>
      ))}
      <div className="hr-actions"><button className="btn" disabled={Object.keys(lists).length >= MAX_CUSTOM_LISTS} onClick={() => change({ ...lists, [newCustomId(Object.keys(lists))]: { label: '', module: 'general', items: [] } })}><Plus size={14} />Add list</button></div>
    </SectionFrame>
  )
}
