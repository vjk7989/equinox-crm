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
import { Chip, EmptyState, TopBar } from '../ui'
import { Badge, type BadgeTone } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { FilterBar } from '../ui/FilterBar'
import { Segmented } from '../ui/Segmented'
import { Select } from '../ui/Select'
import { StatTile } from '../ui/StatTile'
import { isPlaceholder, layoutTiles, mapSize, trackFill } from './siteMapSvg'
import { InventoryReports } from './inventory/InventoryReports'
import { VillaTypeAssign } from './inventory/VillaTypeAssign'
import { VillaControls, type TrackField } from './inventory/VillaControls'
import { useUnitEvents } from './inventory/useUnitEvents'
import '../inventory.css'

export { unitPricingInput }

// Built-in statuses keep their styled pills; ones an admin adds use the shared chip colours.
const STATUS_TONE: Record<string, BadgeTone> = { Available: 'good', Hold: 'warn', Booked: 'bad' }
export const StatusPill = ({ status, label, color }: { status: string; label?: string; color?: string }) =>
  CUSTOM_ID.test(status)
    ? <Chip v={label ?? status} color={color ?? 'gray'} />
    : <Badge tone={STATUS_TONE[status] ?? 'mute'}>{label ?? status}</Badge>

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
      <svg role="group" aria-label="Placeholder site layout" className="inv-svg" viewBox={`0 0 ${size.width} ${size.height}`}>
        {tiles.map(tile => (
          <g key={tile.id} role="button" tabIndex={0} aria-label={`Villa ${tile.label}, ${labelOf(statuses, tile.status)}`} onClick={() => onOpen(tile.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') onOpen(tile.id) }}>
            <rect x={tile.x} y={tile.y} width={tile.width} height={tile.height} rx={6} fill={tile.fill} />
            <text x={tile.x + tile.width / 2} y={tile.y + tile.height / 2 + 5} textAnchor="middle" fontSize={14} fontWeight={600} className="inv-svg-label">{tile.label}</text>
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
    Available: { cls: 't-avail', icon: <CheckCircle2 size={18} /> },
    Hold: { cls: 't-hold', icon: <Hourglass size={18} />, label: 'On Hold' },
    Booked: { cls: 't-book', icon: <CalendarCheck size={18} /> },
    Sold: { cls: 't-sold', icon: <CheckCircle2 size={18} /> },
  }
  const kpis = [
    { cls: 't-total', status: '', icon: <Layers size={18} />, value: units.length, label: crm.inventory.totalLabel },
    ...statuses.filter(item => item.tile && item.active).map(item => {
      const style = TILE_STYLE[item.id] ?? { cls: 't-sold', icon: <CheckCircle2 size={18} /> }
      return { cls: style.cls, status: item.id, icon: style.icon, value: count(item.id), label: style.label && item.label === item.id ? style.label : item.label }
    }),
  ]

  return (
    <>
    <TopBar title="Inventory" />
    <div className="inv">
      <div className="stat-grid inv-kpis">
        {kpis.map(kpi => (
          <StatTile key={kpi.label} label={<><span className={'inv-ic ' + kpi.cls}>{kpi.icon}</span>{kpi.label}</>} value={kpi.value} pressed={kpi.status !== '' && availability === kpi.status} onClick={() => setAvailability(availability === kpi.status ? '' : kpi.status)} />
        ))}
      </div>
      {!rates && <Banner tone="warn">Rates not set. Costs are hidden until an admin sets the rates.</Banner>}
      <div className="inv-head">
        <p>{units.find(item => item.project?.trim())?.project || lists.projects.find(item => item.active)?.label || ''}</p>
        <Segmented label="Inventory section" value={tab} onChange={setTab} options={[{ id: 'villas', label: 'Villas' }, ...(actions.assignVillaType ? [{ id: 'assign' as const, label: 'Villa types' }] : []), { id: 'reports', label: 'Reports' }]} />
        {tab === 'villas' && <Segmented label="Villa view" value={view} onChange={setView} options={[{ id: 'grid', label: 'Grid', icon: <LayoutGrid size={16} /> }, { id: 'table', label: 'Table', icon: <List size={16} /> }, { id: 'map', label: 'Site map', icon: <MapIcon size={16} /> }]} />}
      </div>
      {tab === 'reports' && <InventoryReports units={units as never} events={events} lists={lists} rates={rates} types={villaTypes} bookedStatuses={lists.unitStatuses.filter(item => item.locked).map(item => item.id)} unsoldStatuses={lists.unitStatuses.filter(item => item.bookable).map(item => item.id)} velocityPerMonth={crm.inventoryControls.velocityPerMonth} />}
      {tab === 'assign' && actions.assignVillaType && <VillaTypeAssign units={units.map(unit => ({ id: unit.id, label: unit.unitNo, villaTypeId: unit.villaTypeId, bua: unit.buaOverride }))} types={villaTypes} onAssign={actions.assignVillaType} />}
      {tab === 'villas' && <>
      <FilterBar label="Filters">
        <Select label="Availability" hideLabel value={availability} onChange={setAvailability} options={[{ value: '', label: 'Availability: All' }, ...unique(units.map(unit => unit.status)).map(status => ({ value: status, label: labelOf(statuses, status) }))]} />
        <Select label="Facing" hideLabel value={facing} onChange={setFacing} options={[{ value: '', label: 'Facing: All' }, ...unique(units.map(unit => unit.facing)).map(item => ({ value: item, label: item }))]} />
        <Select label="Villa area" hideLabel value={area} onChange={setArea} options={[{ value: '', label: 'Villa Area: All' }, ...unique(units.map(unit => unit.plotArea)).map(item => ({ value: String(item), label: `${item} sq ft` }))]} />
        {unique(units.map(unit => unit.ownerParty ?? '').filter(Boolean)).length > 0 && (
          <Select label="Owner party" hideLabel value={owner} onChange={setOwner} options={[{ value: '', label: 'Owner: All' }, ...unique(units.map(unit => unit.ownerParty ?? '').filter(Boolean)).map(id => ({ value: id, label: labelOf(lists.ownerParties, id) }))]} />
        )}
        {villaTypes.length > 0 && (
          <Select label="Villa type" hideLabel value={typeFilter} onChange={setTypeFilter} options={[{ value: '', label: 'Type: All' }, ...villaTypes.filter(type => type.active).map(type => ({ value: type.id, label: type.label }))]} />
        )}
        {lists.unitTags.some(item => item.active) && (
          <Select label="Tag" hideLabel value={tag} onChange={setTag} options={[{ value: '', label: 'Tag: All' }, ...lists.unitTags.filter(item => item.active).map(item => ({ value: item.id, label: item.label }))]} />
        )}
        <Select label="Sort" hideLabel value={sort} onChange={value => setSort(value as SortKey)} options={[{ value: 'plot-asc', label: 'Sort: Villa No. (low to high)' }, { value: 'plot-desc', label: 'Sort: Villa No. (high to low)' }, { value: 'cost-asc', label: 'Sort: Total cost (low to high)' }, { value: 'cost-desc', label: 'Sort: Total cost (high to low)' }]} />
      </FilterBar>
      {view === 'map' ? (siteMapPath ? (mapError ? <EmptyState message="The site map could not be loaded." /> : mapUrl ? <img className="inv-map" src={mapUrl} alt="Site map" /> : <EmptyState message="Loading site map…" />) : <PlaceholderMap units={units} statuses={statuses} onOpen={open} fillFor={fillFor} />)
      : !shown.length ? <EmptyState message="No villas match these filters." /> : view === 'grid' ? (
        <div className="inv-grid">
          {shown.map(unit => (
            <div className="inv-card" key={unit.id}>
            <button className={'inv-tile' + (selected === unit.id ? ' sel' : '')} onClick={() => open(unit.id)}>
              <small>Villa</small><b>{unit.unitNo.replace(/\s*&\s*/, '/')}</b><StatusPill status={unit.status} label={labelOf(statuses, unit.status)} color={statuses.find(item => item.id === unit.status)?.color} />
              <span>{unit.plotArea > 0 ? `${unit.plotArea} sq ft` : '–'} · {unit.facing || '–'}</span>
              <span>{sheets.get(unit.id) ? inr(sheets.get(unit.id)!.grandTotal) : '–'}</span>
              {sheets.get(unit.id) && <small className="muted">Villa cost (A+B) {inr(sheets.get(unit.id)!.totalVillaCost)}</small>}
              {isPlaceholder(unit) && priceEditor && <Badge tone="warn">Price not confirmed</Badge>}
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
    </>
  )
}
