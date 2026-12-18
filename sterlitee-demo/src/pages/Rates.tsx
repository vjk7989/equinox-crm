import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { excelRound, type FarRow, type Rates } from '../crm/pricing'
import type { RatesDoc } from '../crm/rates'
import '../inventory.css'

type Scalar = Exclude<{ [K in keyof Rates]: Rates[K] extends number ? K : never }[keyof Rates], undefined>
type RatesPageProps = { value: RatesDoc; onSave: (rates: Rates) => void | Promise<unknown> }

const SCALARS: { key: Scalar; label: string; gst?: boolean }[] = [
  { key: 'baseRate', label: 'Base rate (per sq ft BUA)' },
  { key: 'constructionRate', label: 'Construction rate (per sq ft BUA)' },
  { key: 'clubhouse', label: 'Clubhouse charge' },
  { key: 'infraRate', label: 'Infrastructure rate (per sq ft villa)' },
  { key: 'bescomRate', label: 'BESCOM rate (per sq ft BUA)' },
  { key: 'gstConstruction', label: 'GST on construction (e.g. 0.05)', gst: true },
  { key: 'gstAdditional', label: 'GST on additional charges (e.g. 0.18)', gst: true },
  { key: 'legal', label: 'Legal charges' },
  { key: 'maintenanceRate', label: 'Maintenance rate (per sq ft per month)' },
  { key: 'maintenanceMonths', label: 'Maintenance months' },
  { key: 'corpusRate', label: 'Corpus rate (per sq ft BUA)' },
  { key: 'gstMaintenance', label: 'GST on maintenance (e.g. 0.18)', gst: true },
  { key: 'fallbackFactor', label: 'Fallback BUA factor (BUA per sq ft villa)' },
]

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
  for (const { key: name, label, gst } of SCALARS) {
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
  return errors
}

const toNumber = (text: string) => (text.trim() === '' ? NaN : Number(text))

export function RatesPage({ value, onSave }: RatesPageProps) {
  const [draft, setDraft] = useState<Rates>(value.rates ?? BLANK)
  const [text, setText] = useState<Record<string, string>>(() => Object.fromEntries(SCALARS.map(item => [item.key, String((value.rates ?? BLANK)[item.key])])))
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)

  const edit = (patch: Partial<Rates>) => {
    setSaved(false)
    setDraft(current => ({ ...current, ...patch }))
  }
  const current: Rates = { ...draft, ...Object.fromEntries(SCALARS.map(item => [item.key, toNumber(text[item.key])])) }
  const errors = validate(current)

  const save = async () => {
    setBusy(true)
    await onSave(current)
    setBusy(false)
    setSaved(true)
  }

  return (
    <div className="inv">
      <div className="panel">
        <h3 style={{ margin: '0 0 10px' }}>Rates</h3>
        <div className="rt-grid">
          {SCALARS.map(item => (
            <label key={item.key}>{item.label}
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

      {errors.slice(0, 5).map(error => <p className="rt-err" key={error}>{error}</p>)}
      <button className="btn pri" disabled={busy || errors.length > 0} onClick={() => void save()}>{busy ? 'Saving…' : saved ? 'Saved' : 'Save rates'}</button>
    </div>
  )
}
