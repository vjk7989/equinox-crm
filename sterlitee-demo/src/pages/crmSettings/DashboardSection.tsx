import { ArrowDown, ArrowUp } from 'lucide-react'
import { DEFAULT_DASHBOARD, DEFAULT_TILE_LABELS, KPI_TILES, orderedTiles, sanitizeDashboard, type DashboardSettings, type KpiTile } from '../../crm/dashboardSettings'
import { SectionFrame, useDraft, type SectionProps } from './section'

const TARGETS: { key: keyof DashboardSettings['targets']; label: string }[] = [{ key: 'bookings', label: 'Bookings per month' }, { key: 'revenue', label: 'Revenue booked per month (Rs.)' }, { key: 'visits', label: 'Site visits per month' }]

export function DashboardSection(props: SectionProps) {
  const { draft, setDraft, dirty } = useDraft<DashboardSettings>(props.settings.dashboard)
  // Rows are listed in display order (hidden tiles last), and moving one rewrites the order numbers.
  const shown = orderedTiles(draft)
  const rows: KpiTile[] = [...shown, ...KPI_TILES.filter(id => !shown.includes(id))]
  const setTile = (id: KpiTile, patch: Partial<DashboardSettings['tiles'][KpiTile]>) => setDraft({ ...draft, tiles: { ...draft.tiles, [id]: { ...draft.tiles[id], ...patch } } })
  const move = (index: number, delta: number) => {
    const next = [...rows]
    ;[next[index], next[index + delta]] = [next[index + delta], next[index]]
    setDraft({ ...draft, tiles: Object.fromEntries(next.map((id, order) => [id, { ...draft.tiles[id], order }])) as DashboardSettings['tiles'] })
  }
  const errors = [
    ...(rows.some(id => !draft.tiles[id].label.trim()) ? ['Every tile needs a name'] : []),
    ...(rows.every(id => !draft.tiles[id].visible) ? ['Show at least one tile'] : []),
    ...(TARGETS.some(target => !(Number.isFinite(draft.targets[target.key]) && draft.targets[target.key] >= 0)) ? ['Targets must be 0 or more'] : []),
  ]
  const save = () => { props.save(current => ({ ...current, dashboard: sanitizeDashboard(draft) })); props.notify('Saved') }
  return (
    <SectionFrame title="Dashboard" hint="Choose and order the number tiles, and set monthly targets (0 turns a target off)." dirty={dirty} errors={errors} onSave={save} onReset={() => setDraft(DEFAULT_DASHBOARD)}>
      <h3>Tiles</h3>
      <div className="cset-list">
        {rows.map((id, index) => (
          <div className={'cset-row' + (draft.tiles[id].visible ? '' : ' off')} key={id}>
            <input aria-label={`${DEFAULT_TILE_LABELS[id]} name`} value={draft.tiles[id].label} maxLength={40} onChange={event => setTile(id, { label: event.target.value })} />
            <label className="hr-check"><input type="checkbox" checked={draft.tiles[id].visible} onChange={event => setTile(id, { visible: event.target.checked })} />Shown</label>
            <span className="cset-move">
              <button className="ico" aria-label="Move up" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={14} /></button>
              <button className="ico" aria-label="Move down" disabled={index === rows.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} /></button>
            </span>
          </div>
        ))}
      </div>
      <h3>Monthly targets</h3>
      <div className="cset-grid">
        {TARGETS.map(target => (
          <label key={target.key}><span>{target.label}</span>
            <input inputMode="decimal" value={draft.targets[target.key] || ''} placeholder="Off" onChange={event => setDraft({ ...draft, targets: { ...draft.targets, [target.key]: Number(event.target.value) || 0 } })} />
          </label>
        ))}
      </div>
    </SectionFrame>
  )
}
