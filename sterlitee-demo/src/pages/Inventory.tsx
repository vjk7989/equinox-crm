import { useEffect, useMemo, useState } from 'react'
import { getDownloadURL, ref } from 'firebase/storage'
import { storage } from '../firebase'
import { CalendarCheck, CheckCircle2, Hourglass, Layers, LayoutGrid, List, Map as MapIcon } from 'lucide-react'
import type { Unit } from '../data'
import { inr } from '../data/util'
import { CUSTOM_ID, DEFAULT_LISTS, labelOf, type UnitStatusItem } from '../../functions/src/crm/listsLib'
import { isBuaEstimated, priceVilla, type PricingInput, type Rates } from '../crm/pricing'
import { Chip } from '../ui'
import { isPlaceholder, layoutTiles, mapSize } from './siteMapSvg'
import '../inventory.css'

export const unitPricingInput = (unit: Unit): PricingInput => ({
  plotArea: unit.plotArea,
  facing: unit.facing,
  dimension: unit.dimension,
  buaOverride: unit.buaOverride,
  plc: unit.plc,
  plot1: unit.plot1,
})

// Built-in statuses keep their styled pills; ones an admin adds use the shared chip colours.
export const StatusPill = ({ status, label, color }: { status: string; label?: string; color?: string }) =>
  CUSTOM_ID.test(status)
    ? <Chip v={label ?? status} color={color ?? 'gray'} />
    : <span className={'inv-pill s-' + status.toLowerCase().replace(/\s+/g, '')}><i />{label ?? status}</span>

type SortKey = 'plot-asc' | 'plot-desc' | 'cost-asc' | 'cost-desc'
type View = 'grid' | 'table' | 'map'
function PlaceholderMap({ units, statuses, onOpen }: { units: Unit[]; statuses: UnitStatusItem[]; onOpen: (id: string) => void }) {
  const tiles = layoutTiles(units, statuses)
  const size = mapSize(tiles.length)
  return (
    <div>
      <p className="muted">Placeholder layout — upload the real site plan in Settings → CRM Settings → System</p>
      <svg role="group" aria-label="Placeholder site layout" viewBox={`0 0 ${size.width} ${size.height}`} style={{ maxWidth: '100%', height: 'auto' }}>
        {tiles.map(tile => (
          <g key={tile.id} role="button" tabIndex={0} aria-label={`Villa ${tile.label}, ${labelOf(statuses, tile.status)}`} style={{ cursor: 'pointer' }} onClick={() => onOpen(tile.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') onOpen(tile.id) }}>
            <rect x={tile.x} y={tile.y} width={tile.width} height={tile.height} rx={6} fill={tile.fill} />
            <text x={tile.x + tile.width / 2} y={tile.y + tile.height / 2 + 5} textAnchor="middle" fontSize={14} fontWeight={600} fill="#fff">{tile.label}</text>
          </g>
        ))}
      </svg>
    </div>
  )
}

type InventoryProps = { units: Unit[]; rates: Rates | null; onOpen: (id: string) => void; statuses?: UnitStatusItem[]; siteMapPath?: string }

const firstPlot = (unit: Unit) => parseInt(unit.unitNo, 10) || 0
const unique = <TValue extends string | number>(values: TValue[]) => [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

export function Inventory({ units, rates, onOpen, statuses = DEFAULT_LISTS.unitStatuses, siteMapPath = '' }: InventoryProps) {
  const [mapUrl, setMapUrl] = useState('')
  const [mapError, setMapError] = useState(false)
  const [view, setView] = useState<View>('grid')
  const [availability, setAvailability] = useState('')
  const [facing, setFacing] = useState('')
  const [area, setArea] = useState('')
  const [sort, setSort] = useState<SortKey>('plot-asc')
  const [selected, setSelected] = useState('')

  const sheets = useMemo(() => new Map(units.map(unit => [unit.id, rates ? priceVilla(unitPricingInput(unit), rates) : null])), [units, rates])
  const cost = (unit: Unit) => sheets.get(unit.id)?.grandTotal ?? Infinity
  const count = (status: string) => units.filter(unit => unit.status === status).length

  const shown = useMemo(() => {
    const rows = units.filter(unit => (!availability || unit.status === availability) && (!facing || unit.facing === facing) && (!area || String(unit.plotArea) === area))
    const order: Record<SortKey, (a: Unit, b: Unit) => number> = {
      'plot-asc': (a, b) => firstPlot(a) - firstPlot(b),
      'plot-desc': (a, b) => firstPlot(b) - firstPlot(a),
      'cost-asc': (a, b) => (cost(a) === cost(b) ? 0 : cost(a) - cost(b)),
      'cost-desc': (a, b) => (cost(a) === cost(b) ? 0 : cost(b) === Infinity ? -1 : cost(a) === Infinity ? 1 : cost(b) - cost(a)),
    }
    return [...rows].sort(order[sort])
  }, [units, availability, facing, area, sort, sheets])

  useEffect(() => {
    setMapUrl('')
    setMapError(false)
    if (!siteMapPath) return
    let live = true
    getDownloadURL(ref(storage, siteMapPath)).then(url => { if (live) setMapUrl(url) }, () => { if (live) setMapError(true) })
    return () => { live = false }
  }, [siteMapPath])

  const open = (id: string) => {
    setSelected(id)
    onOpen(id)
  }

  // Tiles follow the admin's list: the statuses flagged for a tile, in list order. The built-in four keep their look.
  const TILE_STYLE: Record<string, { cls: string; icon: JSX.Element; label?: string }> = {
    Available: { cls: 't-avail', icon: <CheckCircle2 size={26} /> },
    Hold: { cls: 't-hold', icon: <Hourglass size={26} />, label: 'On Hold' },
    Booked: { cls: 't-book', icon: <CalendarCheck size={26} /> },
    Sold: { cls: 't-sold', icon: <CheckCircle2 size={26} /> },
  }
  const kpis = [
    { cls: 't-total', icon: <Layers size={26} />, value: units.length, label: 'Total Villas' },
    ...statuses.filter(item => item.tile && item.active).map(item => {
      const style = TILE_STYLE[item.id] ?? { cls: 't-sold', icon: <CheckCircle2 size={26} /> }
      return { cls: style.cls, icon: style.icon, value: count(item.id), label: style.label && item.label === item.id ? style.label : item.label }
    }),
  ]

  return (
    <div className="inv">
      <div className="inv-kpis">
        {kpis.map(kpi => (
          <div className={'inv-kpi ' + kpi.cls} key={kpi.label}>{kpi.icon}<div><b>{kpi.value}</b><span>{kpi.label}</span></div></div>
        ))}
      </div>
      {!rates && <div className="inv-banner warn">Rates not set. Costs are hidden until an admin sets the rates.</div>}
      <div className="inv-head">
        <div><h2>Villa Inventory</h2><p>Sterlitee Regal Park</p></div>
        <div className="inv-toggle">
          <button className={view === 'grid' ? 'on' : ''} onClick={() => setView('grid')}><LayoutGrid size={16} />Grid</button>
          <button className={view === 'table' ? 'on' : ''} onClick={() => setView('table')}><List size={16} />Table</button>
          <button className={view === 'map' ? 'on' : ''} onClick={() => setView('map')}><MapIcon size={16} />Site map</button>
        </div>
      </div>
      <div className="inv-filters">
        <select aria-label="Availability" value={availability} onChange={event => setAvailability(event.target.value)}>
          <option value="">Availability: All</option>
          {unique(units.map(unit => unit.status)).map(status => <option key={status} value={status}>{labelOf(statuses, status)}</option>)}
        </select>
        <select aria-label="Facing" value={facing} onChange={event => setFacing(event.target.value)}>
          <option value="">Facing: All</option>
          {unique(units.map(unit => unit.facing)).map(item => <option key={item} value={item}>{item}</option>)}
        </select>
        <select aria-label="Villa area" value={area} onChange={event => setArea(event.target.value)}>
          <option value="">Villa Area: All</option>
          {unique(units.map(unit => unit.plotArea)).map(item => <option key={item} value={String(item)}>{item} sq ft</option>)}
        </select>
        <select aria-label="Sort" value={sort} onChange={event => setSort(event.target.value as SortKey)}>
          <option value="plot-asc">Sort: Villa No. (low to high)</option>
          <option value="plot-desc">Sort: Villa No. (high to low)</option>
          <option value="cost-asc">Sort: Total cost (low to high)</option>
          <option value="cost-desc">Sort: Total cost (high to low)</option>
        </select>
      </div>
      {view === 'map' ? (siteMapPath ? (mapError ? <p className="inv-empty">The site map could not be loaded.</p> : mapUrl ? <img className="inv-map" src={mapUrl} alt="Site map" style={{ maxWidth: '100%', height: 'auto' }} /> : <p className="inv-empty">Loading site map…</p>) : <PlaceholderMap units={units} statuses={statuses} onOpen={open} />)
      : !shown.length ? <p className="inv-empty">No villas match these filters.</p> : view === 'grid' ? (
        <div className="inv-grid">
          {shown.map(unit => (
            <button className={'inv-tile' + (selected === unit.id ? ' sel' : '')} key={unit.id} onClick={() => open(unit.id)}>
              <small>Villa</small><b>{unit.unitNo.replace(/\s*&\s*/, '/')}</b><StatusPill status={unit.status} label={labelOf(statuses, unit.status)} color={statuses.find(item => item.id === unit.status)?.color} />
              <span>{unit.plotArea > 0 ? `${unit.plotArea} sq ft` : '–'} · {unit.facing || '–'}</span>
              <span>{sheets.get(unit.id) ? inr(sheets.get(unit.id)!.grandTotal) : '–'}</span>
              {sheets.get(unit.id) && <small className="muted">Villa cost (A+B) {inr(sheets.get(unit.id)!.totalVillaCost)}</small>}
              {isPlaceholder(unit) && <span className="muted">Placeholder — verify</span>}
              {isBuaEstimated(sheets.get(unit.id)) && <span className="muted">BUA estimated — verify</span>}
            </button>
          ))}
        </div>
      ) : (
        <div className="inv-tbl-wrap">
          <table className="tbl">
            <thead><tr><th>Villa</th><th>Dimension</th><th>Facing</th><th className="num">Villa area</th><th className="num">BUA</th><th>Basis</th><th>PLC</th><th>Status</th><th className="num">Base sale price</th><th className="num">Villa cost (A+B)</th><th className="num">Grand total</th></tr></thead>
            <tbody>
              {shown.map(unit => {
                const sheet = sheets.get(unit.id)
                return (
                  <tr key={unit.id} onClick={() => open(unit.id)}>
                    <td>{unit.unitNo}</td><td>{sheet?.dimension ?? unit.dimension ?? '—'}</td><td>{unit.facing}</td>
                    <td className="num">{unit.plotArea}</td><td className="num">{sheet ? sheet.bua : '—'}</td><td>{sheet?.basis ?? '—'}{isBuaEstimated(sheet) && <small className="muted"> · BUA estimated — verify</small>}</td><td>{unit.plc || '—'}</td>
                    <td><StatusPill status={unit.status} label={labelOf(statuses, unit.status)} color={statuses.find(item => item.id === unit.status)?.color} /></td>
                    <td className="num">{sheet ? inr(sheet.baseSalePrice) : '—'}</td><td className="num">{sheet ? inr(sheet.totalVillaCost) : '—'}</td><td className="num">{sheet ? inr(sheet.grandTotal) : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
