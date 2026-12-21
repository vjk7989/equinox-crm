import { COLOR_NAMES, type ConfigItem } from '../../functions/src/crm/listsLib'
import { Chip } from '../ui'
import { MULTI_FILTER_SEPARATOR } from './columns'

type TagChipsProps = { ids: readonly string[]; items: readonly ConfigItem[] }

// Chips take the colour of their list item; an id the list no longer knows shows as itself in gray.
export function TagChips({ ids, items }: TagChipsProps) {
  if (ids.length === 0) return null
  return (
    <span className="tag-chips">
      {ids.map(id => {
        const item = items.find(entry => entry.id === id)
        return <Chip key={id} v={item?.label ?? id} color={item?.color && (COLOR_NAMES as readonly string[]).includes(item.color) ? item.color : 'gray'} />
      })}
    </span>
  )
}

export const NO_TAGS_HINT = 'No tags yet'

type TagFilterProps = { label: string; items: readonly ConfigItem[]; value: string; onChange: (value: string) => void }

// "Has any of": the picked ids travel as one string joined by MULTI_FILTER_SEPARATOR (see columns.ts).
export function TagFilter({ label, items, value, onChange }: TagFilterProps) {
  const picked = value.split(MULTI_FILTER_SEPARATOR).filter(Boolean)
  const toggle = (id: string) => onChange((picked.includes(id) ? picked.filter(item => item !== id) : [...picked, id]).join(MULTI_FILTER_SEPARATOR))
  const shown = items.filter(item => item.active || picked.includes(item.id))
  return (
    <span className="sel" role="group" aria-label={label}>
      <span>{label}</span>
      {shown.length === 0 && <span className="muted" aria-disabled="true">{NO_TAGS_HINT}</span>}
      {shown.map(item => (
        <label key={item.id} className="hr-check"><input type="checkbox" checked={picked.includes(item.id)} onChange={() => toggle(item.id)} />{item.label}</label>
      ))}
    </span>
  )
}
