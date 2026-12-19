import { useState } from 'react'
import { DEFAULT_SCHEDULE, DEFAULT_TERMS, sanitizeSchedule, sanitizeTerms, type ConstructionRow, type PaymentScheduleSettings } from '../../crm/paymentSchedule'
import type { Rates } from '../../crm/pricing'
import { SectionFrame, type SectionProps } from './section'

export type Draft = { atsLandPercent: number; construction: ConstructionRow[]; bookingAmount?: number; terms: string }

const toDraft = (schedule: PaymentScheduleSettings, terms: string[]): Draft => ({ ...schedule, construction: schedule.construction.map(row => ({ ...row })), terms: terms.join('\n') })
const num = (value: string) => (value.trim() === '' ? 0 : Number(value))

function problems(draft: Draft): string[] {
  const errors: string[] = []
  const rows = draft.construction
  if (!sanitizeSchedule({ atsLandPercent: draft.atsLandPercent, construction: rows, bookingAmount: draft.bookingAmount })) {
    const lead = rows.slice(0, -1).reduce((sum, row) => sum + row.percent, 0)
    const pre = rows.reduce((sum, row) => sum + row.prePossessionPercent, 0)
    if (rows.length < 2) errors.push('Add at least two construction rows')
    if (rows.some(row => !row.particulars.trim())) errors.push('Every row needs a name')
    if (lead > 100) errors.push(`The rows before the last add up to ${lead}%, more than 100%`)
    if (Math.abs(pre - 100) > 1e-9) errors.push(`Pre-possession shares add up to ${pre}%, they must total 100%`)
    const booking = draft.bookingAmount
    if (booking !== undefined && (typeof booking !== 'number' || !Number.isFinite(booking) || booking < 0)) errors.push('Booking amount must be 0 or more')
    if (!errors.length) errors.push('Percentages must be between 0 and 100')
  }
  const lines = draft.terms.split('\n').map(line => line.trim()).filter(Boolean)
  if (!sanitizeTerms(lines)) errors.push('Terms need at least one line (up to 40, 400 characters each)')
  return errors
}

// The stored rates with only the schedule fields and terms this section edits replaced; fixed rows and every other key survive.
export function withEditedSchedule(rates: Rates, draft: Draft): Rates | null {
  const schedule = sanitizeSchedule({ ...rates.schedule, atsLandPercent: draft.atsLandPercent, construction: draft.construction, bookingAmount: draft.bookingAmount })
  const terms = sanitizeTerms(draft.terms.split('\n').map(line => line.trim()).filter(Boolean))
  return schedule && terms ? { ...rates, schedule, terms } : null
}

export function CostSheetSection({ rates, saveRates, notify }: SectionProps) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(rates?.schedule ?? DEFAULT_SCHEDULE, rates?.terms ?? DEFAULT_TERMS))
  const [dirty, setDirty] = useState(false)
  if (!rates || !saveRates) return <div className="cset-section"><div className="cset-body"><p className="hr-muted">Enter the price list on the Rates page first; the payment schedule and terms are saved with it.</p></div></div>
  const edit = (next: Draft) => { setDraft(next); setDirty(true) }
  const row = (index: number, patch: Partial<ConstructionRow>) => edit({ ...draft, construction: draft.construction.map((item, i) => (i === index ? { ...item, ...patch } : item)) })
  const last = draft.construction.length - 1
  const shownPercent = (index: number) => (index === last ? 100 - draft.construction.slice(0, -1).reduce((sum, item) => sum + item.percent, 0) : draft.construction[index].percent)
  const errors = problems(draft)
  const save = () => {
    const next = withEditedSchedule(rates, draft)
    if (!next) return
    if (saveRates(next)) {
      setDirty(false)
      notify('Saved')
    }
  }
  const reset = () => {
    edit(toDraft(DEFAULT_SCHEDULE, DEFAULT_TERMS))
  }
  return (
    <SectionFrame title="Cost sheet" hint="The payment schedule and the terms printed on the cost sheet. Amounts are always worked out from the rates; the last construction row takes whatever is left." dirty={dirty} errors={errors} onSave={save} onReset={reset}>
      <label className="cset-field"><span>On ATS, share of the land part (%)</span><input type="number" min={0} max={100} value={draft.atsLandPercent} onChange={event => edit({ ...draft, atsLandPercent: num(event.target.value) })} /></label>
      <label className="cset-field"><span>Booking amount (₹, shown on the sheet, not added to totals; 0 shows "As agreed")</span><input type="number" min={0} value={draft.bookingAmount ?? 0} onChange={event => edit({ ...draft, bookingAmount: num(event.target.value) })} /></label>
      <h3>Construction payments</h3>
      <div className="cset-list">
        {draft.construction.map((item, index) => (
          <div className="cset-row" key={index}>
            <input aria-label={`Row ${index + 1} name`} value={item.particulars} maxLength={120} onChange={event => row(index, { particulars: event.target.value })} />
            <input aria-label={`Row ${index + 1} timeline`} value={item.timeline} maxLength={60} placeholder="Timeline" onChange={event => row(index, { timeline: event.target.value })} />
            <label className="cset-field"><span>{index === last ? 'Remaining %' : '%'}</span>
              <input type="number" min={0} max={100} aria-label={`Row ${index + 1} percent`} value={shownPercent(index)} disabled={index === last} onChange={event => row(index, { percent: num(event.target.value) })} /></label>
            <label className="cset-field"><span>Pre-possession share %</span>
              <input type="number" min={0} max={100} aria-label={`Row ${index + 1} pre-possession share`} value={item.prePossessionPercent} onChange={event => row(index, { prePossessionPercent: num(event.target.value) })} /></label>
            <button className="btn" aria-label={`Remove row ${index + 1}`} disabled={draft.construction.length <= 2} onClick={() => edit({ ...draft, construction: draft.construction.filter((_, i) => i !== index) })}>Remove</button>
          </div>
        ))}
        <div><button className="btn" onClick={() => edit({ ...draft, construction: [...draft.construction.slice(0, -1), { particulars: 'New milestone', percent: 0, timeline: 'On Milestone completion', prePossessionPercent: 0 }, draft.construction[last]] })}>Add row</button></div>
      </div>
      <h3>Terms</h3>
      <label className="cset-field" style={{ maxWidth: 'none' }}><span>One term per line. Tokens: {'{maintenanceRate}'} {'{maintenancePeriod}'} {'{constructionRate}'}; a line with only {'{plcList}'} lists the PLC types.</span>
        <textarea rows={12} value={draft.terms} onChange={event => edit({ ...draft, terms: event.target.value })} /></label>
    </SectionFrame>
  )
}
