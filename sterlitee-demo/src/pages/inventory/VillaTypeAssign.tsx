import { useState } from 'react'
import { villaTypeDefaults, type VillaType } from '../../../functions/src/crm/villaTypesLib'

// bua is the villa's current built-up area as the caller prices it today (optional).
export type AssignUnit = { id: string; label?: string; villaTypeId?: string; bua?: number }
export type VillaTypeAssignLabels = { title: string; pick: string; none: string; apply: string; selectAll: string; clear: string; noUnits: string; bua: string; unknown: string }
export const DEFAULT_ASSIGN_LABELS: VillaTypeAssignLabels = { title: 'Villa type', pick: 'Choose a type', none: 'No type (clear)', apply: 'Assign', selectAll: 'Select all', clear: 'Clear selection', noUnits: 'No villas', bua: 'BUA', unknown: 'Unknown type' }
const tap = { minHeight: 44, minWidth: 44 } as const

// Preview of the BUA a villa gets from a type, next to what it has now.
export function buaEffect(unit: AssignUnit, type: VillaType | undefined): { from?: number; to?: number; changed: boolean } {
  const to = type ? villaTypeDefaults(type).buaOverride : undefined
  return { from: unit.bua, to, changed: to !== undefined && to !== unit.bua }
}

export function VillaTypeAssign({ units, types, onAssign, labels, initialSelected }: {
  units: AssignUnit[]
  types: VillaType[]
  onAssign: (ids: string[], typeId: string) => void | Promise<void>
  labels?: Partial<VillaTypeAssignLabels>
  initialSelected?: string[]
}) {
  const text = { ...DEFAULT_ASSIGN_LABELS, ...labels }
  const [picked, setPicked] = useState<string[]>(initialSelected ?? [])
  const [typeId, setTypeId] = useState('')
  const [busy, setBusy] = useState(false)
  const choices = types.filter(type => type.active || type.id === typeId)
  const type = types.find(item => item.id === typeId)
  const toggle = (id: string) => setPicked(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]))
  const ids = units.map(unit => unit.id).filter(id => picked.includes(id))
  const ready = ids.length > 0 && !busy
  const apply = async () => {
    setBusy(true)
    try { await onAssign(ids, typeId === '__none' ? '' : typeId); setPicked([]) } finally { setBusy(false) }
  }
  if (!units.length) return <div className="empty" style={{ padding: 20 }}>{text.noUnits}</div>
  return (
    <div className="villa-type-assign" style={{ maxWidth: '100%', minWidth: 0 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
        <b>{text.title}</b>
        <select aria-label={text.title} value={typeId} style={{ ...tap, flex: '1 1 160px', minWidth: 0 }} onChange={event => setTypeId(event.target.value)}>
          <option value="">{text.pick}</option>
          {choices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          <option value="__none">{text.none}</option>
        </select>
        <button className="btn pri" style={tap} disabled={!ready || typeId === ''} onClick={() => void apply()}>{text.apply} ({ids.length})</button>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
        <button className="btn" style={tap} onClick={() => setPicked(units.map(unit => unit.id))}>{text.selectAll}</button>
        <button className="btn" style={tap} onClick={() => setPicked([])}>{text.clear}</button>
      </div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {units.map(unit => {
          const effect = picked.includes(unit.id) ? buaEffect(unit, type) : null
          return (
            <li key={unit.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minHeight: 44, borderBottom: '1px solid var(--line)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, flex: '1 1 140px', minWidth: 0, cursor: 'pointer' }}>
                <input type="checkbox" checked={picked.includes(unit.id)} onChange={() => toggle(unit.id)} style={{ width: 20, height: 20 }} />
                <span style={{ overflowWrap: 'anywhere' }}>{unit.label ?? unit.id}</span>
              </label>
              <small className="muted">{unit.villaTypeId ? types.find(item => item.id === unit.villaTypeId)?.label ?? text.unknown : ''}</small>
              {effect && effect.to !== undefined && <small data-effect={effect.changed ? 'changed' : 'same'}>{text.bua}: {effect.from ?? '—'} → {effect.to}</small>}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
