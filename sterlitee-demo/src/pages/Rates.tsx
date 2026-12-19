import { useContext, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { DEFAULT_LABELS, LABEL_KEYS, excelRound, labelOf, type FarRow, type LabelKey, type PriceLine, type Rates } from '../crm/pricing'
import { DEFAULT_SCHEDULE, FIXED_ROW_KEYS, type FixedRowKey, type FixedRowText } from '../crm/paymentSchedule'
import type { RatesDoc } from '../crm/rates'
import { CrmContext } from '../crm/context'
import { PriceHistoryPanel } from '../crm/PriceHistoryPanel'
import '../inventory.css'

type Scalar = Exclude<{ [K in keyof Rates]: Rates[K] extends number ? K : never }[keyof Rates], undefined>
type RatesPageProps = { value: RatesDoc; onSave: (rates: Rates) => void | Promise<unknown> }

// The label of each field is rates.labels['field.<key>'], so the admin can reword it.
const SCALARS: { key: Scalar; gst?: boolean }[] = [
  { key: 'baseRate' },
  { key: 'constructionRate' },
  { key: 'clubhouse' },
  { key: 'infraRate' },
  { key: 'bescomRate' },
  { key: 'gstConstruction', gst: true },
  { key: 'gstAdditional', gst: true },
  { key: 'legal' },
  { key: 'maintenanceRate' },
  { key: 'maintenanceMonths' },
  { key: 'corpusRate' },
  { key: 'gstMaintenance', gst: true },
  { key: 'fallbackFactor' },
]
const fieldLabel = (rates: Rates, key: Scalar) => labelOf(rates, `field.${key}` as LabelKey)

const FIXED_ROW_TITLES: Record<FixedRowKey, string> = { booking: 'Booking advance row', ats: 'ATS row', saleDeed: 'Sale deed row', atb: 'ATB header row', beforePossession: 'Before possession row' }
const BASIS_TEXT: Record<PriceLine['basis'], string> = { 'plot-sqft': '₹ per sq ft of villa area', 'bua-sqft': '₹ per sq ft of BUA', fixed: 'Fixed amount' }

const BLANK: Rates = {
  baseRate: 0, constructionRate: 0, clubhouse: 0, infraRate: 0, bescomRate: 0, gstConstruction: 0, gstAdditional: 0, legal: 0,
  maintenanceRate: 0, maintenanceMonths: 12, corpusRate: 0, gstMaintenance: 0, fallbackFactor: 0, far: [], sizes: [], plc: [],
}

const key = (dimension: string, facing: string) => `${dimension.trim().toLowerCase()}|${facing.trim().toLowerCase()}`

// FAR is the factor the sheet derived the BUA from: BUA / (width x depth).
function farOf(row: FarRow): string {
  const sides = row.dimension.match(/[\d.]+/g)?.map(Number) ?? []
  return sides.length === 2 && sides[0] * sides[1] > 0 ? (row.bua / (sides[0] * sides[1])).toFixed(3) : '—'
}

function validate(rates: Rates): string[] {
  const errors: string[] = []
  for (const { key: name, gst } of SCALARS) {
    const label = fieldLabel(rates, name)
    const number = rates[name]
    if (!Number.isFinite(number) || number < 0) errors.push(`${label} must be 0 or more`)
    else if (gst && number >= 1) errors.push(`${label} must be below 1 (use 0.18 for 18%)`)
  }
  if (!Number.isInteger(rates.maintenanceMonths) || rates.maintenanceMonths <= 0) errors.push('Maintenance months must be a whole number above 0')
  const seen = new Set<string>()
  for (const row of rates.far) {
    if (!row.dimension.trim() || !row.facing.trim()) errors.push('Every FAR row needs a dimension and facing')
    else if (seen.has(key(row.dimension, row.facing))) errors.push(`Duplicate FAR row: ${row.dimension} ${row.facing}`)
    seen.add(key(row.dimension, row.facing))
    if (!(row.bua > 0)) errors.push(`BUA for ${row.dimension} ${row.facing} must be above 0`)
  }
  const sizes = new Set<string>()
  for (const row of rates.sizes) {
    if (!row.dimension.trim()) errors.push('Every standard size needs a dimension')
    else if (sizes.has(row.dimension.trim().toLowerCase())) errors.push(`Duplicate size: ${row.dimension}`)
    sizes.add(row.dimension.trim().toLowerCase())
    if (!(row.plotArea > 0)) errors.push(`Villa area for ${row.dimension} must be above 0`)
  }
  const types = new Set<string>()
  for (const row of rates.plc) {
    if (!row.type.trim()) errors.push('Every PLC type needs a name')
    else if (types.has(row.type.trim().toLowerCase())) errors.push(`Duplicate PLC type: ${row.type}`)
    types.add(row.type.trim().toLowerCase())
    if (!Number.isFinite(row.rate) || row.rate < 0) errors.push(`PLC rate for ${row.type} must be 0 or more`)
  }
  for (const [title, lines] of [['Premium', rates.premiums], ['Charge', rates.charges]] as const) {
    for (const line of lines ?? []) {
      const name = line.label.trim() || `${title} line`
      if (!line.label.trim()) errors.push(`Every ${title.toLowerCase()} needs a name`)
      if (!Number.isFinite(line.amount) || line.amount < 0) errors.push(`${title} amount for ${name} must be 0 or more`)
      if (line.gstRate !== undefined && !(Number.isFinite(line.gstRate) && line.gstRate >= 0 && line.gstRate < 1)) errors.push(`GST rate for ${name} must be 0 or more and below 1`)
    }
  }
  const days = rates.costSheetTemplate?.validityDays
  if (days !== undefined && !(Number.isInteger(days) && days >= 1 && days <= 3650)) errors.push('Cost sheet validity must be a whole number of days from 1 to 3650')
  return errors
}

const toNumber = (text: string) => (text.trim() === '' ? NaN : Number(text))
// The store rejects undefined fields, so cleared optional values are removed before saving.
function withoutUndefined<TValue>(value: TValue): TValue {
  if (Array.isArray(value)) return value.map(withoutUndefined) as TValue
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, withoutUndefined(item)])) as TValue
  return value
}
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

type LinesKey = 'premiums' | 'charges'
const LINES_TEXT: Record<LinesKey, { title: string; add: string; name: string; hint: string }> = {
  premiums: { title: 'Premiums (added to villa pricing A)', add: 'Add premium', name: 'Premium', hint: 'Premiums are picked per villa; "Every villa" ones always apply.' },
  charges: { title: 'Charges (added to additional charges B)', add: 'Add charge', name: 'Charge', hint: 'Charges are picked per villa; "Every villa" ones always apply.' },
}

function LinesPanel({ kind, lines, onChange }: { kind: LinesKey; lines: PriceLine[]; onChange: (lines: PriceLine[]) => void }) {
  const text = LINES_TEXT[kind]
  const patch = (index: number, change: Partial<PriceLine>) => onChange(lines.map((item, at) => (at === index ? { ...item, ...change } : item)))
  return (
    <div className="panel">
      <h3 style={{ margin: '0 0 6px' }}>{text.title}</h3>
      <p className="muted" style={{ margin: '0 0 10px' }}>{text.hint}</p>
      {lines.map((line, index) => (
        <div className="rt-row" key={line.id} style={{ flexWrap: 'wrap' }}>
          <input aria-label={`${text.name} name`} placeholder="Name" value={line.label} onChange={event => patch(index, { label: event.target.value })} />
          <select aria-label={`${text.name} basis`} value={line.basis} onChange={event => patch(index, { basis: event.target.value as PriceLine['basis'] })}>
            {(Object.keys(BASIS_TEXT) as PriceLine['basis'][]).map(basis => <option key={basis} value={basis}>{BASIS_TEXT[basis]}</option>)}
          </select>
          <input aria-label={`${text.name} amount`} inputMode="decimal" placeholder="Amount" value={line.amount || ''} onChange={event => patch(index, { amount: toNumber(event.target.value) || 0 })} />
          <label className="ro"><input type="checkbox" checked={line.taxable} onChange={event => patch(index, { taxable: event.target.checked })} /> Taxable</label>
          {line.taxable && <input aria-label={`${text.name} GST rate`} inputMode="decimal" placeholder="GST (blank = additional-charges rate)" value={line.gstRate ?? ''} onChange={event => patch(index, { gstRate: event.target.value.trim() === '' ? undefined : toNumber(event.target.value) || 0 })} />}
          <label className="ro"><input type="checkbox" checked={Boolean(line.appliesToAll)} onChange={event => patch(index, { appliesToAll: event.target.checked || undefined })} /> Every villa</label>
          <button className="ico" aria-label={`Remove ${text.name.toLowerCase()}`} onClick={() => onChange(lines.filter((_, at) => at !== index))}><Trash2 size={14} /></button>
        </div>
      ))}
      <button className="btn" onClick={() => onChange([...lines, { id: newId(kind === 'premiums' ? 'prem' : 'chg'), label: '', basis: 'fixed', amount: 0, taxable: false }])}><Plus size={14} />{text.add}</button>
    </div>
  )
}

const NESTED = ['schedule', 'labels', 'costSheetTemplate']
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const asRecord = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {})

// Applies only what the page changed (current vs the snapshot taken when editing began) onto the latest stored rates.
// The schedule, labels and template are merged one level down so edits to different parts of them do not undo each other.
// A key changed both here and elsewhere takes the page's value and is reported as a conflict.
export function mergeRates(base: Rates, current: Rates, latest: Rates | null | undefined): { merged: Rates; conflict: boolean } {
  let conflict = false
  const apply = (from: Record<string, unknown>, now: Record<string, unknown>, stored: Record<string, unknown>, nested: boolean): Record<string, unknown> => {
    const out = { ...stored }
    for (const key of new Set([...Object.keys(from), ...Object.keys(now)])) {
      if (same(from[key], now[key])) continue
      if (nested && NESTED.includes(key) && (now[key] === undefined || asRecord(now[key]) === now[key]) && (from[key] === undefined || asRecord(from[key]) === from[key])) {
        const inner = apply(asRecord(from[key]), asRecord(now[key]), asRecord(stored[key] ?? now[key]), false)
        if (Object.keys(inner).length) out[key] = inner
        else delete out[key]
        continue
      }
      if (!same(from[key], stored[key]) && !same(stored[key], now[key])) conflict = true
      if (now[key] === undefined) delete out[key]
      else out[key] = now[key]
    }
    return out
  }
  return { merged: apply(base, current, asRecord(latest), true) as Rates, conflict }
}

export function RatesPage({ value, onSave }: RatesPageProps) {
  const [draft, setDraft] = useState<Rates>(value.rates ?? BLANK)
  const [text, setText] = useState<Record<string, string>>(() => Object.fromEntries(SCALARS.map(item => [item.key, String((value.rates ?? BLANK)[item.key])])))
  const [validity, setValidity] = useState(String(value.rates?.costSheetTemplate?.validityDays ?? ''))
  const [base, setBase] = useState<Rates>(value.rates ?? BLANK)
  const [conflict, setConflict] = useState(false)
  const [reason, setReason] = useState('')
  const [effective, setEffective] = useState('')
  const by = useContext(CrmContext)?.user?.email ?? ''
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)

  const edit = (patch: Partial<Rates>) => {
    setSaved(false)
    setDraft(current => ({ ...current, ...patch }))
  }
  const validityDays = validity.trim() === '' ? undefined : toNumber(validity)
  const current: Rates = withoutUndefined({ ...draft, ...Object.fromEntries(SCALARS.map(item => [item.key, toNumber(text[item.key])])), costSheetTemplate: draft.costSheetTemplate || validityDays !== undefined ? { ...draft.costSheetTemplate, validityDays } : undefined })
  const fixedRows = draft.schedule?.fixedRows ?? {}
  const editFixed = (key: FixedRowKey, change: FixedRowText) => {
    const row = { ...fixedRows[key], ...change }
    for (const field of Object.keys(row) as (keyof FixedRowText)[]) if (!row[field]) delete row[field]
    const next = { ...fixedRows, [key]: row }
    if (!Object.keys(row).length) delete next[key]
    edit({ schedule: { ...(draft.schedule ?? DEFAULT_SCHEDULE), ...(Object.keys(next).length ? { fixedRows: next } : { fixedRows: undefined }) } })
  }
  const editLabel = (key: LabelKey, label: string) => {
    const labels = { ...draft.labels, [key]: label }
    if (!label.trim()) delete labels[key]
    edit({ labels: Object.keys(labels).length ? labels : undefined })
  }
  const errors = validate(current)

  const save = async () => {
    setBusy(true)
    const { merged, conflict: clash } = mergeRates(base, current, value.rates ?? current)
    const at = Date.now()
    const effectiveFrom = effective ? Date.parse(`${effective}T00:00:00+05:30`) : Number.NaN
    const stamped = { ...merged, lastChange: { by, reason: reason.trim(), at, ...(Number.isFinite(effectiveFrom) ? { effectiveFrom } : {}) } }
    await onSave(stamped)
    setReason('')
    setEffective('')
    setBase(stamped)
    setDraft(stamped)
    setText(Object.fromEntries(SCALARS.map(item => [item.key, String(merged[item.key])])))
    setValidity(String(merged.costSheetTemplate?.validityDays ?? ''))
    setConflict(clash)
    setBusy(false)
    setSaved(true)
  }

  return (
    <div className="inv">
      <div className="panel">
        <h3 style={{ margin: '0 0 10px' }}>Rates</h3>
        <div className="rt-grid">
          {SCALARS.map(item => (
            <label key={item.key}>{fieldLabel(current, item.key)}
              <input inputMode="decimal" value={text[item.key]} onChange={event => { setSaved(false); setText({ ...text, [item.key]: event.target.value }) }} />
            </label>
          ))}
        </div>
      </div>

      <div className="panel">
        <h3 style={{ margin: '0 0 10px' }}>Built-up area (FAR break-up)</h3>
        {draft.far.map((row, index) => (
          <div className="rt-row" key={index}>
            <input aria-label="Dimension" placeholder="30 X 50" value={row.dimension} onChange={event => edit({ far: draft.far.map((item, at) => (at === index ? { ...item, dimension: event.target.value } : item)) })} />
            <input aria-label="Facing" placeholder="East" value={row.facing} onChange={event => edit({ far: draft.far.map((item, at) => (at === index ? { ...item, facing: event.target.value } : item)) })} />
            <input aria-label="BUA" inputMode="decimal" placeholder="BUA" value={row.bua || ''} onChange={event => edit({ far: draft.far.map((item, at) => (at === index ? { ...item, bua: toNumber(event.target.value) || 0 } : item)) })} />
            <span className="ro">FAR {farOf(row)}</span>
            <button className="ico" aria-label="Remove row" onClick={() => edit({ far: draft.far.filter((_, at) => at !== index) })}><Trash2 size={14} /></button>
          </div>
        ))}
        <button className="btn" onClick={() => edit({ far: [...draft.far, { dimension: '', facing: '', bua: 0 }] })}><Plus size={14} />Add FAR row</button>
      </div>

      <div className="panel">
        <h3 style={{ margin: '0 0 10px' }}>Standard villa sizes</h3>
        {draft.sizes.map((row, index) => (
          <div className="rt-row" key={index}>
            <input aria-label="Dimension" placeholder="30 X 50" value={row.dimension} onChange={event => edit({ sizes: draft.sizes.map((item, at) => (at === index ? { ...item, dimension: event.target.value } : item)) })} />
            <input aria-label="Villa area" inputMode="decimal" placeholder="Villa area" value={row.plotArea || ''} onChange={event => edit({ sizes: draft.sizes.map((item, at) => (at === index ? { ...item, plotArea: toNumber(event.target.value) || 0 } : item)) })} />
            <span className="ro">Fallback BUA {Number.isFinite(current.fallbackFactor) ? excelRound(row.plotArea * current.fallbackFactor, 2) : '—'}</span>
            <button className="ico" aria-label="Remove size" onClick={() => edit({ sizes: draft.sizes.filter((_, at) => at !== index) })}><Trash2 size={14} /></button>
          </div>
        ))}
        <button className="btn" onClick={() => edit({ sizes: [...draft.sizes, { dimension: '', plotArea: 0 }] })}><Plus size={14} />Add size</button>
      </div>

      <div className="panel">
        <h3 style={{ margin: '0 0 10px' }}>Preferred location charges (PLC)</h3>
        {draft.plc.map((row, index) => (
          <div className="rt-row" key={index}>
            <input aria-label="PLC type" placeholder="Corner" value={row.type} onChange={event => edit({ plc: draft.plc.map((item, at) => (at === index ? { ...item, type: event.target.value } : item)) })} />
            <input aria-label="PLC rate" inputMode="decimal" placeholder="Rate per sq ft" value={row.rate || ''} onChange={event => edit({ plc: draft.plc.map((item, at) => (at === index ? { ...item, rate: toNumber(event.target.value) || 0 } : item)) })} />
            <button className="ico" aria-label="Remove PLC type" onClick={() => edit({ plc: draft.plc.filter((_, at) => at !== index) })}><Trash2 size={14} /></button>
          </div>
        ))}
        <button className="btn" onClick={() => edit({ plc: [...draft.plc, { type: '', rate: 0 }] })}><Plus size={14} />Add PLC type</button>
      </div>

      <LinesPanel kind="premiums" lines={draft.premiums ?? []} onChange={premiums => edit({ premiums })} />
      <LinesPanel kind="charges" lines={draft.charges ?? []} onChange={charges => edit({ charges })} />

      <div className="panel">
        <h3 style={{ margin: '0 0 10px' }}>Cost sheet template</h3>
        <div className="rt-grid">
          <label>Title (blank = {DEFAULT_LABELS.sheetTitle})<input value={draft.costSheetTemplate?.title ?? ''} onChange={event => edit({ costSheetTemplate: { ...draft.costSheetTemplate, title: event.target.value || undefined } })} /></label>
          <label>Validity in days<input inputMode="numeric" value={validity} onChange={event => { setSaved(false); setValidity(event.target.value) }} /></label>
          <label>Footer text<input value={draft.costSheetTemplate?.footer ?? ''} onChange={event => edit({ costSheetTemplate: { ...draft.costSheetTemplate, footer: event.target.value || undefined } })} /></label>
        </div>
      </div>

      <div className="panel">
        <h3 style={{ margin: '0 0 6px' }}>Payment schedule fixed rows</h3>
        <p className="muted" style={{ margin: '0 0 10px' }}>Wording of the rows that are not construction milestones. Blank keeps the standard wording; amounts never change.</p>
        {FIXED_ROW_KEYS.map(key => (
          <div className="rt-row" key={key} style={{ flexWrap: 'wrap' }}>
            <span className="ro">{FIXED_ROW_TITLES[key]}</span>
            <input aria-label={`${FIXED_ROW_TITLES[key]} particulars`} placeholder="Particulars" value={fixedRows[key]?.particulars ?? ''} onChange={event => editFixed(key, { particulars: event.target.value })} />
            {key !== 'atb' && <input aria-label={`${FIXED_ROW_TITLES[key]} percentage`} placeholder="Percentage" value={fixedRows[key]?.percentage ?? ''} onChange={event => editFixed(key, { percentage: event.target.value })} />}
            {key !== 'atb' && <input aria-label={`${FIXED_ROW_TITLES[key]} timeline`} placeholder="Timeline" value={fixedRows[key]?.timeline ?? ''} onChange={event => editFixed(key, { timeline: event.target.value })} />}
          </div>
        ))}
      </div>

      <details className="panel">
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Cost sheet wording</summary>
        <p className="muted" style={{ margin: '10px 0' }}>Every label on the cost sheet and this page. Blank keeps the standard wording; {'{count}'}, {'{words}'}, {'{booked}'}, {'{days}'} and similar are filled in.</p>
        <div className="rt-grid">
          {LABEL_KEYS.map(key => (
            <label key={key}>{key}<input placeholder={DEFAULT_LABELS[key]} value={draft.labels?.[key] ?? ''} maxLength={120} onChange={event => editLabel(key, event.target.value)} /></label>
          ))}
        </div>
      </details>

      {errors.slice(0, 5).map(error => <p className="rt-err" key={error}>{error}</p>)}
      <div className="panel">
        <h3 style={{ margin: '0 0 10px' }}>Reason for this change</h3>
        <div className="rt-grid">
          <label>Reason (required to save)<input value={reason} maxLength={300} onChange={event => { setSaved(false); setReason(event.target.value) }} /></label>
          <label>Prices apply from (optional)<input type="date" value={effective} onChange={event => { setSaved(false); setEffective(event.target.value) }} /></label>
        </div>
      </div>
      {conflict && <p className="rt-err">Rates were updated elsewhere — your changes were merged.</p>}
      <button className="btn pri" disabled={busy || errors.length > 0 || !reason.trim()} onClick={() => void save()}>{busy ? 'Saving…' : saved ? 'Saved' : 'Save rates'}</button>
      <PriceHistoryPanel subjectId="rates" />
    </div>
  )
}
