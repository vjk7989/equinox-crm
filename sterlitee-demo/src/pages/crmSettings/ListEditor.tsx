import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { COLOR_NAMES, MAX_ITEMS, MAX_LABEL, newCustomId, type ConfigItem } from '../../../functions/src/crm/listsLib'

type ListEditorProps<TItem extends ConfigItem> = {
  items: TItem[]
  onChange: (items: TItem[]) => void
  // Builds the blank item for an id; the flags of a list live on its own item type.
  blank: (id: string) => TItem
  noun: string
  // Most items the list may hold; defaults to the lists limit.
  max?: number
  withColor?: boolean
  extra?: (item: TItem, update: (patch: Partial<TItem>) => void) => ReactNode
}

// Built-in items keep their ids and cannot be deleted; items the admin added can be. Anything can be hidden, because records may still use it.
export function ListEditor<TItem extends ConfigItem>({ items, onChange, blank, noun, withColor, extra, max = MAX_ITEMS }: ListEditorProps<TItem>) {
  const set = (index: number, patch: Partial<TItem>) => onChange(items.map((item, at) => (at === index ? { ...item, ...patch } : item)))
  const move = (index: number, delta: number) => {
    const next = [...items]
    ;[next[index], next[index + delta]] = [next[index + delta], next[index]]
    onChange(next)
  }
  return (
    <div className="cset-list">
      {items.map((item, index) => (
        <div className={'cset-row' + (item.active ? '' : ' off')} key={item.id}>
          <input aria-label={`${noun} name`} value={item.label} maxLength={MAX_LABEL} onChange={event => set(index, { label: event.target.value } as Partial<TItem>)} />
          {withColor && (
            <select aria-label="Colour" value={item.color ?? ''} onChange={event => set(index, { color: event.target.value || undefined } as Partial<TItem>)}>
              <option value="">No colour</option>{COLOR_NAMES.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          )}
          <label className="hr-check"><input type="checkbox" checked={item.active} onChange={event => set(index, { active: event.target.checked } as Partial<TItem>)} />Shown</label>
          {extra?.(item, patch => set(index, patch))}
          <span className="cset-move">
            <button className="ico" aria-label="Move up" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={14} /></button>
            <button className="ico" aria-label="Move down" disabled={index === items.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} /></button>
          </span>
          {item.system ? <span className="hr-muted cset-tag">Built in</span> : <button className="ico" aria-label={`Delete ${item.label || noun.toLowerCase()}`} onClick={() => onChange(items.filter((_, at) => at !== index))}><Trash2 size={14} /></button>}
        </div>
      ))}
      <div className="hr-actions"><button className="btn" disabled={items.length >= max} onClick={() => onChange([...items, blank(newCustomId(items.map(item => item.id)))])}><Plus size={14} />Add {noun.toLowerCase()}</button>{items.length >= max && <span className="hr-muted">At most {max} items</span>}</div>
    </div>
  )
}

// Names must be filled and unique within a list, otherwise two options look identical in a dropdown.
// optional: the list may be empty or fully hidden (tag lists, like OPTIONAL_LISTS in listsLib).
export function listErrors(title: string, items: ConfigItem[], options: { optional?: boolean } = {}): string[] {
  const errors: string[] = []
  if (items.some(item => !item.label.trim())) errors.push(`${title}: every item needs a name`)
  const names = items.map(item => item.label.replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean)
  if (new Set(names).size !== names.length) errors.push(`${title}: names must be different`)
  if (!options.optional && !items.some(item => item.active)) errors.push(`${title}: keep at least one item shown`)
  return errors
}
