import { useState, type ReactNode } from 'react'
import { ArrowLeft, MessageCircle, Printer, X } from 'lucide-react'
import { DEFAULT_LISTS, labelOf, type UnitStatusItem } from '../../functions/src/crm/listsLib'
import type { Lead, Unit } from '../data'
import { inr } from '../data/util'
import { isBuaEstimated, priceVilla, type Rates } from '../crm/pricing'
import { costSheetSummary, whatsappShareUrl, type PricingPatch } from '../crm/inventoryActions'
import { StatusPill, unitPricingInput } from './Inventory'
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

function BookModal({ leads, defaultLeadId, onBook, onCancel }: { leads: Lead[]; defaultLeadId?: string; onBook: (leadId: string) => void; onCancel: () => void }) {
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
          <p className="muted">Booking marks the villa Booked, creates the deal at the total villa cost and moves the lead to Sold.</p>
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

function PricingEditor({ unit, rates, onPricing }: { unit: Unit; rates: Rates | null | undefined; onPricing: (patch: PricingPatch) => void }) {
  const [plotArea, setPlotArea] = useState(String(unit.plotArea))
  const [facing, setFacing] = useState(unit.facing)
  const [buaOverride, setBuaOverride] = useState(String(unit.buaOverride || ''))
  const [dimension, setDimension] = useState(unit.dimension ?? '')
  const [plc, setPlc] = useState(unit.plc ?? '')
  const area = Number(plotArea)
  const override = buaOverride.trim() === '' ? 0 : Number(buaOverride)
  const invalid = !(area > 0) || !Number.isFinite(override) || override < 0 || !facing.trim()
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
      <button
        className="btn pri"
        disabled={invalid}
        onClick={() => onPricing({ plotArea: area, facing: facing.trim(), buaOverride: override, dimension: dimension.trim() || undefined, plc: plc.trim() || undefined })}
      >Save pricing</button>
    </div>
  )
}

export function UnitCostSheet(props: UnitCostSheetProps) {
  const { unit, rates, leads, clubCandidates, canChangeStatus, canEditPricing, canBook, defaultLeadId, onStatus, onPricing, onBook, onClub, onBack, statuses = DEFAULT_LISTS.unitStatuses } = props
  const [booking, setBooking] = useState(false)
  const [clubbing, setClubbing] = useState(false)
  const sheet = rates ? priceVilla(unitPricingInput(unit), rates) : null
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
        {sheet && <a className="btn" href={whatsappShareUrl(costSheetSummary(unit, sheet))} target="_blank" rel="noreferrer"><MessageCircle size={14} />Share on WhatsApp</a>}
        {bookable && <button className="btn pri" onClick={() => setBooking(true)}>Book for lead</button>}
        {canEditPricing && clubCandidates.length > 0 && <button className="btn" onClick={() => setClubbing(true)}>Club with…</button>}
      </div>

      {canEditPricing && <PricingEditor key={unit.id + unit.plotArea + unit.buaOverride} unit={unit} rates={rates} onPricing={onPricing} />}

      <div className="cost-sheet">
        <h2>Villa Cost Sheet — Villa No. {unit.unitNo}{isPlaceholder(unit) && <small className="muted"> · Placeholder — verify</small>}{isBuaEstimated(sheet) && <small className="muted"> · BUA estimated — verify</small>}</h2>
        <p className="sub">Sterlitee Regal Park · <StatusPill status={unit.status} label={labelOf(statuses, unit.status)} color={statuses.find(item => item.id === unit.status)?.color} /></p>
        {!sheet ? (
          <p className="inv-empty">{rates ? 'No cost sheet: the built-up area could not be determined.' : 'Rates are not set yet.'}</p>
        ) : (
          <>
            <table className="cs-tbl"><tbody>
              <Row label="Villa dimension" value={sheet.dimension} />
              <Row label="Villa area (sq ft)" value={unit.plotArea} />
              <Row label="Facing" value={unit.facing} />
              <Row label={`Built-up area (sq ft) · ${sheet.basis}`} value={sheet.bua} />
              <Row label="Base sale price" value={inr(sheet.baseSalePrice)} />
              <Row label={sheet.plcLabel} value={inr(sheet.plc)} />
              {sheet.plcWarning && <tr className="no-print"><td colSpan={2} className="muted">{sheet.plcWarning}</td></tr>}
              <Row label="Villa pricing (A)" value={inr(sheet.villaPricing)} cls="sum" />
              <Row label="Clubhouse" value={inr(sheet.clubhouse)} />
              <Row label="Infrastructure" value={inr(sheet.infra)} />
              <Row label="BESCOM / utilities" value={inr(sheet.bescom)} />
              <Row label="Additional charges (B)" value={inr(sheet.additional)} cls="sum" />
              <Row label="Total villa cost (A + B)" value={inr(sheet.totalVillaCost)} cls="sum" />
              <Row label="Per sq ft" value={inr(sheet.perSqft)} />
            </tbody></table>
            <h3>GST and legal</h3>
            <table className="cs-tbl"><tbody>
              <Row label="GST on construction" value={inr(sheet.gstConstruction)} />
              <Row label="GST on additional charges" value={inr(sheet.gstAdditional)} />
              <Row label="Legal charges" value={inr(sheet.legal)} />
              <Row label="Total GST and legal" value={inr(sheet.gstLegalTotal)} cls="sum" />
            </tbody></table>
            <h3>Pre-possession charges</h3>
            <table className="cs-tbl"><tbody>
              <Row label={`Maintenance ${sheet.maintenanceLabel}`} value={inr(sheet.maintenance)} />
              <Row label="Corpus fund" value={inr(sheet.corpus)} />
              <Row label="GST on maintenance" value={inr(sheet.maintenanceGst)} />
              <Row label="Total pre-possession charges" value={inr(sheet.maintenanceTotal)} cls="sum" />
              <Row label="Grand total" value={inr(sheet.grandTotal)} cls="sum" />
            </tbody></table>
            <h3>Payment schedule</h3>
            <table className="cs-tbl stack">
              <thead><tr><th>Particulars</th><th>Percentage</th><th>Timeline</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {sheet.schedule.map((row, index) => row.header ? (
                  <tr className="hdr" key={index}><td colSpan={4}>{row.particulars}</td></tr>
                ) : (
                  <tr key={index}>
                    <td data-label="Particulars">{row.particulars}</td><td data-label="Percentage">{row.percentage}</td><td data-label="Timeline">{row.timeline}</td>
                    <td className="num" data-label="Amount">{row.memo ? (row.amount === null ? 'As agreed' : `${inr(row.amount)} (adjusted in ATB)`) : row.amount === null ? 'Adjusted in ATB' : inr(row.amount)}</td>
                  </tr>
                ))}
                <tr className="sum"><td data-label="Total" colSpan={3}>Total</td><td className="num">{inr(sheet.grandTotal)}</td></tr>
              </tbody>
            </table>
            <h3>Terms and conditions</h3>
            <ul className="cs-terms">{sheet.terms.map((term, index) => <li key={index} className={/^\d+\./.test(term) ? undefined : 'sub'}>{term}</li>)}</ul>
          </>
        )}
      </div>
      {booking && <BookModal leads={leads} defaultLeadId={defaultLeadId} onCancel={() => setBooking(false)} onBook={leadId => { setBooking(false); onBook(leadId) }} />}
      {clubbing && <ClubModal candidates={clubCandidates} onCancel={() => setClubbing(false)} onClub={otherId => { setClubbing(false); onClub(otherId) }} />}
    </div>
  )
}
