import { useContext, useState, type ReactNode } from 'react'
import { ArrowLeft, MessageCircle, Printer, X } from 'lucide-react'
import { BOOKED_UNIT_STATUS, DEFAULT_LISTS, labelOf, type UnitStatusItem } from '../../functions/src/crm/listsLib'
import { villaTypeDefaults, type VillaType } from '../../functions/src/crm/villaTypesLib'
import type { Lead, Unit } from '../data'
import { inr } from '../data/util'
import { isBuaEstimated, labelOf as rateLabel, priceVilla, type LabelKey, type RateOverride, type Rates } from '../crm/pricing'
import { fillLabel } from '../crm/paymentSchedule'
import { costSheetSummary, whatsappShareUrl } from '../crm/inventoryActions'
import { useCrmSettings } from '../crm/crmSettings'
import { CrmContext } from '../crm/context'
import { COST_SHEET_TEMPLATE_ID } from '../crm/templates'
import { FloorPlanPanel } from '../crm/FloorPlanPanel'
import { PriceHistoryPanel } from '../crm/PriceHistoryPanel'
import { CostSheetVersions } from '../crm/CostSheetVersions'
import { unitPricingInput, type PricingPatch } from '../crm/unitPricing'
import { StatusPill } from './Inventory'
import { isPlaceholder } from './siteMapSvg'
import '../inventory.css'

type UnitCostSheetProps = {
  unit: Unit
  rates: Rates | null
  leads: Lead[]
  clubCandidates: Unit[]
  canChangeStatus: boolean
  canEditPricing: boolean
  canBook: boolean
  defaultLeadId?: string
  onStatus: (status: string) => void
  onPricing: (patch: PricingPatch) => void
  onBook: (leadId: string) => void
  onClub: (otherId: string) => void
  onBack: () => void
  statuses?: UnitStatusItem[]
}

const Row = ({ label, value, cls }: { label: ReactNode; value: ReactNode; cls?: string }) => (
  <tr className={cls}><td>{label}</td><td className="num">{value}</td></tr>
)

function BookModal({ leads, defaultLeadId, note, onBook, onCancel }: { leads: Lead[]; defaultLeadId?: string; note: string; onBook: (leadId: string) => void; onCancel: () => void }) {
  const [leadId, setLeadId] = useState(defaultLeadId ?? '')
  return (
    <div className="ov" onMouseDown={onCancel}>
      <div className="modal" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h"><span style={{ flex: 1 }}>Book for lead</span><button className="ico" onClick={onCancel}><X size={16} /></button></div>
        <div className="mo-b one">
          <label className="in"><span>Lead</span>
            <select value={leadId} onChange={event => setLeadId(event.target.value)}>
              <option value="">Select a lead</option>
              {leads.map(lead => <option key={lead.id} value={lead.id}>{lead.name} · {lead.phone}</option>)}
            </select>
          </label>
          <p className="muted">{note}</p>
        </div>
        <div className="mo-f"><button className="btn" onClick={onCancel}>Cancel</button><button className="btn pri" disabled={!leadId} onClick={() => onBook(leadId)}>Confirm booking</button></div>
      </div>
    </div>
  )
}

function ClubModal({ candidates, onClub, onCancel }: { candidates: Unit[]; onClub: (otherId: string) => void; onCancel: () => void }) {
  const [otherId, setOtherId] = useState('')
  return (
    <div className="ov" onMouseDown={onCancel}>
      <div className="modal" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h"><span style={{ flex: 1 }}>Club with another villa</span><button className="ico" onClick={onCancel}><X size={16} /></button></div>
        <div className="mo-b one">
          <label className="in"><span>Second villa</span>
            <select value={otherId} onChange={event => setOtherId(event.target.value)}>
              <option value="">Select a villa</option>
              {candidates.map(item => <option key={item.id} value={item.id}>Villa {item.unitNo} · {item.plotArea} sq ft</option>)}
            </select>
          </label>
          <p className="muted">The two villas become one villa. The originals are removed.</p>
        </div>
        <div className="mo-f"><button className="btn" onClick={onCancel}>Cancel</button><button className="btn pri" disabled={!otherId} onClick={() => onClub(otherId)}>Club villas</button></div>
      </div>
    </div>
  )
}

const sameIds = (a: string[] | undefined, b: string[]) => (a ?? []).length === b.length && b.every(id => (a ?? []).includes(id))
const sameOverride = (a: RateOverride | undefined, b: RateOverride | undefined) => a?.basis === b?.basis && a?.value === b?.value

// Value of a rate-override pair of inputs; null means the text is not a usable override.
function overrideOf(basis: string, value: string): RateOverride | undefined | null {
  if (!basis) return undefined
  const number = Number(value)
  return (basis === 'sqft' || basis === 'fixed') && value.trim() !== '' && Number.isFinite(number) && number > 0 ? { basis, value: number } : null
}

function OverrideInputs({ label, basis, value, onBasis, onValue }: { label: string; basis: string; value: string; onBasis: (basis: string) => void; onValue: (value: string) => void }) {
  return (
    <>
      <label>{label}
        <select value={basis} onChange={event => onBasis(event.target.value)}>
          <option value="">Rate card</option>
          <option value="sqft">₹ per sq ft</option>
          <option value="fixed">Fixed amount</option>
        </select>
      </label>
      {basis && <label>{label} value<input inputMode="decimal" value={value} onChange={event => onValue(event.target.value)} /></label>}
    </>
  )
}

function PricingEditor({ unit, rates, types, onPricing }: { unit: Unit; rates: Rates | null | undefined; types: VillaType[]; onPricing: (patch: PricingPatch) => void }) {
  const [plotArea, setPlotArea] = useState(String(unit.plotArea))
  const [facing, setFacing] = useState(unit.facing)
  const [buaOverride, setBuaOverride] = useState(String(unit.buaOverride || ''))
  const [dimension, setDimension] = useState(unit.dimension ?? '')
  const [plc, setPlc] = useState(unit.plc ?? '')
  const [villaTypeId, setVillaTypeId] = useState(unit.villaTypeId ?? '')
  const [baseBasis, setBaseBasis] = useState(unit.baseRateOverride?.basis ?? '')
  const [baseValue, setBaseValue] = useState(unit.baseRateOverride ? String(unit.baseRateOverride.value) : '')
  const [buildBasis, setBuildBasis] = useState(unit.constructionRateOverride?.basis ?? '')
  const [buildValue, setBuildValue] = useState(unit.constructionRateOverride ? String(unit.constructionRateOverride.value) : '')
  const [premiumIds, setPremiumIds] = useState(unit.premiumIds ?? [])
  const [chargeIds, setChargeIds] = useState(unit.chargeIds ?? [])
  const [reason, setReason] = useState('')
  const area = Number(plotArea)
  const override = buaOverride.trim() === '' ? 0 : Number(buaOverride)
  const baseRateOverride = overrideOf(baseBasis, baseValue)
  const constructionRateOverride = overrideOf(buildBasis, buildValue)
  // Price-affecting changes beyond the basic inputs need a reason for the price history.
  const priced = villaTypeId !== (unit.villaTypeId ?? '') || !sameOverride(baseRateOverride ?? undefined, unit.baseRateOverride) || !sameOverride(constructionRateOverride ?? undefined, unit.constructionRateOverride)
    || !sameIds(unit.premiumIds, premiumIds) || !sameIds(unit.chargeIds, chargeIds)
  const invalid = !(area > 0) || !Number.isFinite(override) || override < 0 || !facing.trim() || baseRateOverride === null || constructionRateOverride === null || (priced && !reason.trim())
  const toggle = (ids: string[], id: string, set: (ids: string[]) => void) => set(ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id])
  const lines = (title: string, items: NonNullable<Rates['premiums']>, ids: string[], set: (ids: string[]) => void) => items.length > 0 && (
    <fieldset style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px', margin: '0 0 14px', fontSize: 12 }}><legend>{title}</legend>
      {items.map(item => (
        <label key={item.id} style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 44 }}>
          <input type="checkbox" checked={item.appliesToAll || ids.includes(item.id)} disabled={item.appliesToAll} onChange={() => toggle(ids, item.id, set)} />{item.label}
        </label>
      ))}
    </fieldset>
  )
  const save = () => {
    const patch: PricingPatch = { plotArea: area, facing: facing.trim(), buaOverride: override, dimension: dimension.trim() || undefined, plc: plc.trim() || undefined }
    if (villaTypeId !== (unit.villaTypeId ?? '')) patch.villaTypeId = villaTypeId || undefined
    if (!sameOverride(baseRateOverride ?? undefined, unit.baseRateOverride)) patch.baseRateOverride = baseRateOverride ?? undefined
    if (!sameOverride(constructionRateOverride ?? undefined, unit.constructionRateOverride)) patch.constructionRateOverride = constructionRateOverride ?? undefined
    if (!sameIds(unit.premiumIds, premiumIds)) patch.premiumIds = premiumIds
    if (!sameIds(unit.chargeIds, chargeIds)) patch.chargeIds = chargeIds
    if (reason.trim()) patch.pricingReason = reason.trim()
    onPricing(patch)
  }
  return (
    <div className="panel no-print">
      <h3 style={{ margin: '0 0 10px', fontSize: 14 }}>Pricing inputs</h3>
      <div className="cs-edit">
        <label>Villa area (sq ft)<input inputMode="decimal" value={plotArea} onChange={event => setPlotArea(event.target.value)} /></label>
        <label>Facing<input value={facing} onChange={event => setFacing(event.target.value)} /></label>
        <label>BUA override (0 = none)<input inputMode="decimal" value={buaOverride} onChange={event => setBuaOverride(event.target.value)} /></label>
        <label>Dimension (optional)<input value={dimension} onChange={event => setDimension(event.target.value)} /></label>
        <label>PLC type
          <select value={plc} onChange={event => setPlc(event.target.value)}>
            <option value="">None</option>
            {plc && !(rates?.plc ?? []).some(item => item.type.trim().toLowerCase() === plc.trim().toLowerCase()) && <option value={plc}>{plc} (not in PLC table)</option>}
            {(rates?.plc ?? []).map(item => <option key={item.type} value={item.type}>{item.type}</option>)}
          </select>
        </label>
      </div>
      <div className="cs-edit">
        <label>Villa type
          <select value={villaTypeId} onChange={event => setVillaTypeId(event.target.value)}>
            <option value="">None</option>
            {villaTypeId && !types.some(item => item.id === villaTypeId) && <option value={villaTypeId}>{villaTypeId} (type removed)</option>}
            {types.filter(item => item.active || item.id === villaTypeId).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <OverrideInputs label="Base rate" basis={baseBasis} value={baseValue} onBasis={setBaseBasis} onValue={setBaseValue} />
        <OverrideInputs label="Construction rate" basis={buildBasis} value={buildValue} onBasis={setBuildBasis} onValue={setBuildValue} />
      </div>
      {lines('Premiums', rates?.premiums ?? [], premiumIds, setPremiumIds)}
      {lines('Charges', rates?.charges ?? [], chargeIds, setChargeIds)}
      {priced && <div className="cs-edit"><label>Reason for the price change (required)<input value={reason} onChange={event => setReason(event.target.value)} /></label></div>}
      <button className="btn pri" disabled={invalid} onClick={save}>Save pricing</button>
    </div>
  )
}

export function UnitCostSheet(props: UnitCostSheetProps) {
  const { unit, rates, leads, clubCandidates, canChangeStatus, canEditPricing, canBook, defaultLeadId, onStatus, onPricing, onBook, onClub, onBack, statuses = DEFAULT_LISTS.unitStatuses } = props
  const [booking, setBooking] = useState(false)
  const [clubbing, setClubbing] = useState(false)
  const types = useCrmSettings().villaTypes
  // The admin's WhatsApp wording for the cost sheet; without the CRM context (or the template) the built-in text is used.
  const templates = useContext(CrmContext)?.templates
  const costSheetBody = Array.isArray(templates) ? templates.find(item => item.id === COST_SHEET_TEMPLATE_ID)?.body : undefined
  const type = types.find(item => item.id === unit.villaTypeId)
  const sheet = rates ? priceVilla(unitPricingInput(unit, type ? villaTypeDefaults(type) : undefined), rates) : null
  const L = (key: LabelKey) => rateLabel(rates, key)
  const template = rates?.costSheetTemplate
  const bookable = canBook && sheet !== null && Boolean(statuses.find(item => item.id === unit.status)?.bookable)

  return (
    <div className="inv">
      <div className="cs-bar no-print">
        <button className="btn" onClick={onBack}><ArrowLeft size={14} />Back</button>
        <span className="sp" />
        {canChangeStatus && (
          <select className="sel" aria-label="Unit status" value={unit.status} onChange={event => onStatus(event.target.value)}>
            {[...statuses.filter(item => item.active || item.id === unit.status)].map(item => <option key={item.id} value={item.id} disabled={item.locked && item.id !== unit.status}>{item.label}</option>)}
          </select>
        )}
        {sheet && <button className="btn" onClick={() => window.print()}><Printer size={14} />Print</button>}
        {sheet && <a className="btn" href={whatsappShareUrl(costSheetSummary(unit, sheet, costSheetBody))} target="_blank" rel="noreferrer"><MessageCircle size={14} />Share on WhatsApp</a>}
        {bookable && <button className="btn pri" onClick={() => setBooking(true)}>Book for lead</button>}
        {canEditPricing && clubCandidates.length > 0 && <button className="btn" onClick={() => setClubbing(true)}>Club with…</button>}
      </div>

      {canEditPricing && <PricingEditor key={unit.id + unit.plotArea + unit.buaOverride} unit={unit} rates={rates} types={types} onPricing={onPricing} />}

      {(canBook || canEditPricing) && <CostSheetVersions unitId={unit.id} canIssue canIssueNow={sheet !== null} />}
      {canEditPricing && <PriceHistoryPanel subjectId={unit.id} title="Price history of this villa" />}

      <div className="cost-sheet">
        <h2>{template?.title ?? L('sheetTitle')} — {L('villaNo')} {unit.unitNo}{isPlaceholder(unit) && <small className="muted"> · {L('placeholderNote')}</small>}{isBuaEstimated(sheet) && <small className="muted"> · {L('estimatedBuaNote')}</small>}</h2>
        <p className="sub">{[unit.project, type?.label].filter(Boolean).map(part => `${part} · `).join('')}<StatusPill status={unit.status} label={labelOf(statuses, unit.status)} color={statuses.find(item => item.id === unit.status)?.color} /></p>
        {unit.villaTypeId && <div className="no-print"><FloorPlanPanel type={type} /></div>}
        {!sheet ? (
          <p className="inv-empty">{rates ? L('noSheetNoBua') : L('noRates')}</p>
        ) : (
          <>
            <table className="cs-tbl"><tbody>
              <Row label={L('dimension')} value={sheet.dimension} />
              <Row label={L('plotArea')} value={unit.plotArea} />
              <Row label={L('facing')} value={unit.facing} />
              <Row label={`${L('bua')} · ${sheet.basis}`} value={sheet.bua} />
              <Row label={L('baseSalePrice')} value={inr(sheet.baseSalePrice)} />
              <Row label={sheet.plcLabel} value={inr(sheet.plc)} />
              {sheet.plcWarning && <tr className="no-print"><td colSpan={2} className="muted">{sheet.plcWarning}</td></tr>}
              {sheet.warnings?.includes('plot-area-missing') && <tr className="no-print"><td colSpan={2} className="muted">{L('warningPlotAreaMissing')}</td></tr>}
              {sheet.premiums?.map(line => <Row key={line.id} label={line.label} value={inr(line.amount)} />)}
              <Row label={L('villaPricing')} value={inr(sheet.villaPricing)} cls="sum" />
              <Row label={L('clubhouse')} value={inr(sheet.clubhouse)} />
              <Row label={L('infra')} value={inr(sheet.infra)} />
              <Row label={L('bescom')} value={inr(sheet.bescom)} />
              {sheet.charges?.map(line => <Row key={line.id} label={line.label} value={inr(line.amount)} />)}
              <Row label={L('additional')} value={inr(sheet.additional)} cls="sum" />
              <Row label={L('totalVillaCost')} value={inr(sheet.totalVillaCost)} cls="sum" />
              <Row label={L('perSqft')} value={inr(sheet.perSqft)} />
            </tbody></table>
            <h3>{L('gstHeading')}</h3>
            <table className="cs-tbl"><tbody>
              <Row label={L('gstConstruction')} value={inr(sheet.gstConstruction)} />
              {sheet.gstPremiums !== undefined && <Row label={L('gstPremiums')} value={inr(sheet.gstPremiums)} />}
              <Row label={L('gstAdditional')} value={inr(sheet.gstAdditional)} />
              <Row label={L('legal')} value={inr(sheet.legal)} />
              <Row label={L('gstLegalTotal')} value={inr(sheet.gstLegalTotal)} cls="sum" />
            </tbody></table>
            <h3>{L('prePossessionHeading')}</h3>
            <table className="cs-tbl"><tbody>
              <Row label={`${L('maintenance')} ${sheet.maintenanceLabel}`} value={inr(sheet.maintenance)} />
              <Row label={L('corpus')} value={inr(sheet.corpus)} />
              <Row label={L('maintenanceGst')} value={inr(sheet.maintenanceGst)} />
              <Row label={L('maintenanceTotal')} value={inr(sheet.maintenanceTotal)} cls="sum" />
              <Row label={L('grandTotal')} value={inr(sheet.grandTotal)} cls="sum" />
            </tbody></table>
            <h3>{L('scheduleHeading')}</h3>
            <table className="cs-tbl stack">
              <thead><tr><th>{L('colParticulars')}</th><th>{L('colPercentage')}</th><th>{L('colTimeline')}</th><th className="num">{L('colAmount')}</th></tr></thead>
              <tbody>
                {sheet.schedule.map((row, index) => row.header ? (
                  <tr className="hdr" key={index}><td colSpan={4}>{row.particulars}</td></tr>
                ) : (
                  <tr key={index}>
                    <td data-label={L('colParticulars')}>{row.particulars}</td><td data-label={L('colPercentage')}>{row.percentage}</td><td data-label={L('colTimeline')}>{row.timeline}</td>
                    <td className="num" data-label={L('colAmount')}>{row.memo ? (row.amount === null ? L('asAgreed') : `${inr(row.amount)} ${L('adjustedInAtbSuffix')}`) : row.amount === null ? L('adjustedInAtb') : inr(row.amount)}</td>
                  </tr>
                ))}
                <tr className="sum"><td data-label={L('total')} colSpan={3}>{L('total')}</td><td className="num">{inr(sheet.grandTotal)}</td></tr>
              </tbody>
            </table>
            <h3>{L('termsHeading')}</h3>
            <ul className="cs-terms">{sheet.terms.map((term, index) => <li key={index} className={/^\d+\./.test(term) ? undefined : 'sub'}>{term}</li>)}</ul>
            {template?.validityDays && <p className="muted">{fillLabel(L('validityNote'), { days: template.validityDays })}</p>}
            {template?.footer && <p className="muted">{template.footer}</p>}
          </>
        )}
      </div>
      {booking && <BookModal leads={leads} defaultLeadId={defaultLeadId} note={`${fillLabel(L('bookingNote'), { booked: labelOf(statuses, BOOKED_UNIT_STATUS) })} ${L('bookingNoteLead')}`} onCancel={() => setBooking(false)} onBook={leadId => { setBooking(false); onBook(leadId) }} />}
      {clubbing && <ClubModal candidates={clubCandidates} onCancel={() => setClubbing(false)} onClub={otherId => { setClubbing(false); onClub(otherId) }} />}
    </div>
  )
}
