import { useEffect, useMemo, useState } from 'react'
import { canEditPricing, type Role } from '../auth/roles'
import { getDownloadURL, ref } from 'firebase/storage'
import { storage } from '../firebase'
import { CalendarCheck, CheckCircle2, Hourglass, Layers, LayoutGrid, List, Map as MapIcon } from 'lucide-react'
import type { Unit } from '../data'
import { inr } from '../data/util'
import { CUSTOM_ID, DEFAULT_LISTS, labelOf, type UnitStatusItem } from '../../functions/src/crm/listsLib'
import { isBuaEstimated, priceVilla, type Rates } from '../crm/pricing'
import { unitPricingInput } from '../crm/unitPricing'
import { villaTypeDefaults } from '../../functions/src/crm/villaTypesLib'
import { useCrmSettings } from '../crm/crmSettings'
import { tagIds } from '../crm/inventoryReports'
import { auth } from '../firebase'
import { Chip } from '../ui'
import { isPlaceholder, layoutTiles, mapSize, trackFill } from './siteMapSvg'
import { InventoryReports } from './inventory/InventoryReports'
import { VillaTypeAssign } from './inventory/VillaTypeAssign'
import { VillaControls, type TrackField } from './inventory/VillaControls'
import { useUnitEvents } from './inventory/useUnitEvents'
import '../inventory.css'

export { unitPricingInput }

// Built-in statuses keep their styled pills; ones an admin adds use the shared chip colours.
export const StatusPill = ({ status, label, color }: { status: string; label?: string; color?: string }) =>
  CUSTOM_ID.test(status)
    ? <Chip v={label ?? status} color={color ?? 'gray'} />
    : <span className={'inv-pill s-' + status.toLowerCase().replace(/\s+/g, '')}><i />{label ?? status}</span>

type SortKey = 'plot-asc' | 'plot-desc' | 'cost-asc' | 'cost-desc'
type View = 'grid' | 'table' | 'map'
type Tab = 'villas' | 'assign' | 'reports'
// Optional write hooks and who is signed in; without them the page is read-only.
export type InventoryActions = { assignVillaType?: (ids: string[], typeId: string) => void | Promise<void>; setTrack?: (unitId: string, field: TrackField, value: string) => void; role?: string; userEmail?: string; canEditPricing?: boolean }
function PlaceholderMap({ units, statuses, onOpen, fillFor }: { units: Unit[]; statuses: UnitStatusItem[]; onOpen: (id: string) => void; fillFor?: (unit: { id: string }) => string | undefined }) {
  const tiles = layoutTiles(units, statuses, undefined, fillFor)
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

type InventoryProps = { units: Unit[]; rates: Rates | null; onOpen: (id: string) => void; statuses?: UnitStatusItem[]; siteMapPath?: string; actions?: InventoryActions }

const firstPlot = (unit: Unit) => parseInt(unit.unitNo, 10) || 0
const unique = <TValue extends string | number>(values: TValue[]) => [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

export function Inventory({ units, rates, onOpen, statuses = DEFAULT_LISTS.unitStatuses, siteMapPath = '', actions = {} }: InventoryProps) {
  const crm = useCrmSettings()
  const { lists, villaTypes } = crm
  const typeOf = (unit: Unit) => villaTypes.find(type => type.id === unit.villaTypeId)
  const [tab, setTab] = useState<Tab>('villas')
  const [owner, setOwner] = useState('')
  const [typeFilter, setTypeFilter] = useState('')
  const [tag, setTag] = useState('')
  const { events } = useUnitEvents(tab === 'reports')
  const userEmail = actions.userEmail ?? auth.currentUser?.email ?? ''
  const mapTrack = crm.inventoryControls.mapTrack
  const trackItems = mapTrack === 'agreement' ? lists.agreementStatuses : mapTrack === 'registration' ? lists.registrationStatuses : mapTrack === 'construction' ? lists.constructionStatuses : null
  const trackField: TrackField | null = mapTrack === 'agreement' ? 'agreementStatus' : mapTrack === 'registration' ? 'registrationStatus' : mapTrack === 'construction' ? 'constructionStatus' : null
  // The map is coloured by the admin's chosen track; the sales track keeps the unit status colours.
  const fillFor = trackItems && trackField ? (unit: { id: string }) => trackFill(units.find(item => item.id === unit.id)?.[trackField], trackItems) : undefined
  const tracks = [{ field: 'agreementStatus' as const, title: 'Agreement', items: lists.agreementStatuses }, { field: 'registrationStatus' as const, title: 'Registration', items: lists.registrationStatuses }, { field: 'constructionStatus' as const, title: 'Construction', items: lists.constructionStatuses }]
  const [mapUrl, setMapUrl] = useState('')
  const [mapError, setMapError] = useState(false)
  const [view, setView] = useState<View>('grid')
  const [availability, setAvailability] = useState('')
  const [facing, setFacing] = useState('')
  const [area, setArea] = useState('')
  const [sort, setSort] = useState<SortKey>('plot-asc')
  const [selected, setSelected] = useState('')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const priceEditor = actions.canEditPricing ?? canEditPricing({ id: actions.role ?? '' } as Role)

  const sheets = useMemo(() => new Map(units.map(unit => [unit.id, rates ? priceVilla(unitPricingInput(unit, villaTypeDefaults(typeOf(unit))), rates) : null])), [units, rates, villaTypes])
  const cost = (unit: Unit) => sheets.get(unit.id)?.grandTotal ?? Infinity
  const count = (status: string) => units.filter(unit => unit.status === status).length

  const shown = useMemo(() => {
    const rows = units.filter(unit => (!availability || unit.status === availability) && (!facing || unit.facing === facing) && (!area || String(unit.plotArea) === area) && (!owner || unit.ownerParty === owner) && (!typeFilter || unit.villaTypeId === typeFilter) && (!tag || tagIds(unit as never).includes(tag)))
    const order: Record<SortKey, (a: Unit, b: Unit) => number> = {
      'plot-asc': (a, b) => firstPlot(a) - firstPlot(b),
      'plot-desc': (a, b) => firstPlot(b) - firstPlot(a),
      'cost-asc': (a, b) => (cost(a) === cost(b) ? 0 : cost(a) - cost(b)),
      'cost-desc': (a, b) => (cost(a) === cost(b) ? 0 : cost(b) === Infinity ? -1 : cost(a) === Infinity ? 1 : cost(b) - cost(a)),
    }
    return [...rows].sort(order[sort])
  }, [units, availability, facing, area, owner, typeFilter, tag, sort, sheets])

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
    { cls: 't-total', status: '', icon: <Layers size={26} />, value: units.length, label: crm.inventory.totalLabel },
    ...statuses.filter(item => item.tile && item.active).map(item => {
      const style = TILE_STYLE[item.id] ?? { cls: 't-sold', icon: <CheckCircle2 size={26} /> }
      return { cls: style.cls, status: item.id, icon: style.icon, value: count(item.id), label: style.label && item.label === item.id ? style.label : item.label }
    }),
  ]

  return (
    <div className="inv">
      <div className="inv-kpis">
        {kpis.map(kpi => (
          <button type="button" className={'inv-kpi ' + kpi.cls + (kpi.status && availability === kpi.status ? ' on' : '')} key={kpi.label} aria-pressed={kpi.status !== '' && availability === kpi.status} onClick={() => setAvailability(availability === kpi.status ? '' : kpi.status)}>{kpi.icon}<div><b>{kpi.value}</b><span>{kpi.label}</span></div></button>
        ))}
      </div>
      {!rates && <div className="inv-banner warn">Rates not set. Costs are hidden until an admin sets the rates.</div>}
      <div className="inv-head">
        <div><h2>Villa Inventory</h2><p>{units.find(item => item.project?.trim())?.project || lists.projects.find(item => item.active)?.label || ''}</p></div>
        <div className="inv-toggle">
          <button className={tab === 'villas' ? 'on' : ''} onClick={() => setTab('villas')}>Villas</button>
          {actions.assignVillaType && <button className={tab === 'assign' ? 'on' : ''} onClick={() => setTab('assign')}>Villa types</button>}
          <button className={tab === 'reports' ? 'on' : ''} onClick={() => setTab('reports')}>Reports</button>
        </div>
        {tab === 'villas' && <div className="inv-toggle">
          <button className={view === 'grid' ? 'on' : ''} onClick={() => setView('grid')}><LayoutGrid size={16} />Grid</button>
          <button className={view === 'table' ? 'on' : ''} onClick={() => setView('table')}><List size={16} />Table</button>
          <button className={view === 'map' ? 'on' : ''} onClick={() => setView('map')}><MapIcon size={16} />Site map</button>
        </div>}
      </div>
      {tab === 'reports' && <InventoryReports units={units as never} events={events} lists={lists} rates={rates} types={villaTypes} bookedStatuses={lists.unitStatuses.filter(item => item.locked).map(item => item.id)} unsoldStatuses={lists.unitStatuses.filter(item => item.bookable).map(item => item.id)} velocityPerMonth={crm.inventoryControls.velocityPerMonth} />}
      {tab === 'assign' && actions.assignVillaType && <VillaTypeAssign units={units.map(unit => ({ id: unit.id, label: unit.unitNo, villaTypeId: unit.villaTypeId, bua: unit.buaOverride }))} types={villaTypes} onAssign={actions.assignVillaType} />}
      {tab === 'villas' && <>
      <button type="button" className="btn inv-filter-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(open => !open)}>Filters ({[availability, facing, area, owner, typeFilter, tag].filter(Boolean).length})</button>
      <div className={'inv-filters' + (filtersOpen ? ' open' : '')}>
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
        {unique(units.map(unit => unit.ownerParty ?? '').filter(Boolean)).length > 0 && (
          <select aria-label="Owner party" value={owner} onChange={event => setOwner(event.target.value)}>
            <option value="">Owner: All</option>
            {unique(units.map(unit => unit.ownerParty ?? '').filter(Boolean)).map(id => <option key={id} value={id}>{labelOf(lists.ownerParties, id)}</option>)}
          </select>
        )}
        {villaTypes.length > 0 && (
          <select aria-label="Villa type" value={typeFilter} onChange={event => setTypeFilter(event.target.value)}>
            <option value="">Type: All</option>
            {villaTypes.filter(type => type.active).map(type => <option key={type.id} value={type.id}>{type.label}</option>)}
          </select>
        )}
        {lists.unitTags.some(item => item.active) && (
          <select aria-label="Tag" value={tag} onChange={event => setTag(event.target.value)}>
            <option value="">Tag: All</option>
            {lists.unitTags.filter(item => item.active).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        )}
        <select aria-label="Sort" value={sort} onChange={event => setSort(event.target.value as SortKey)}>
          <option value="plot-asc">Sort: Villa No. (low to high)</option>
          <option value="plot-desc">Sort: Villa No. (high to low)</option>
          <option value="cost-asc">Sort: Total cost (low to high)</option>
          <option value="cost-desc">Sort: Total cost (high to low)</option>
        </select>
      </div>
      {view === 'map' ? (siteMapPath ? (mapError ? <p className="inv-empty">The site map could not be loaded.</p> : mapUrl ? <img className="inv-map" src={mapUrl} alt="Site map" style={{ maxWidth: '100%', height: 'auto' }} /> : <p className="inv-empty">Loading site map…</p>) : <PlaceholderMap units={units} statuses={statuses} onOpen={open} fillFor={fillFor} />)
      : !shown.length ? <p className="inv-empty">No villas match these filters.</p> : view === 'grid' ? (
        <div className="inv-grid">
          {shown.map(unit => (
            <div className="inv-card" key={unit.id} style={{ minWidth: 0 }}>
            <button className={'inv-tile' + (selected === unit.id ? ' sel' : '')} onClick={() => open(unit.id)}>
              <small>Villa</small><b>{unit.unitNo.replace(/\s*&\s*/, '/')}</b><StatusPill status={unit.status} label={labelOf(statuses, unit.status)} color={statuses.find(item => item.id === unit.status)?.color} />
              <span>{unit.plotArea > 0 ? `${unit.plotArea} sq ft` : '–'} · {unit.facing || '–'}</span>
              <span>{sheets.get(unit.id) ? inr(sheets.get(unit.id)!.grandTotal) : '–'}</span>
              {sheets.get(unit.id) && <small className="muted">Villa cost (A+B) {inr(sheets.get(unit.id)!.totalVillaCost)}</small>}
              {isPlaceholder(unit) && priceEditor && <span className="inv-badge">Price not confirmed</span>}
              {isBuaEstimated(sheets.get(unit.id)) && priceEditor && <span className="muted">BUA estimated — verify</span>}
            </button>
            <VillaControls unit={unit} userEmail={userEmail} role={actions.role ?? ''} tags={lists.unitTags} tracks={tracks} restrictionTypes={lists.restrictionTypes} ownerParties={lists.ownerParties} type={typeOf(unit)} onSetTrack={actions.setTrack} />
            </div>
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
                    <td className="num">{unit.plotArea}</td><td className="num">{sheet ? sheet.bua : '—'}</td><td>{sheet?.basis ?? '—'}{isBuaEstimated(sheet) && priceEditor && <small className="muted"> · BUA estimated — verify</small>}</td><td>{unit.plc || '—'}</td>
                    <td><StatusPill status={unit.status} label={labelOf(statuses, unit.status)} color={statuses.find(item => item.id === unit.status)?.color} /></td>
                    <td className="num">{sheet ? inr(sheet.baseSalePrice) : '—'}</td><td className="num">{sheet ? inr(sheet.totalVillaCost) : '—'}</td><td className="num">{sheet ? inr(sheet.grandTotal) : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      </>}
    </div>
  )
}
