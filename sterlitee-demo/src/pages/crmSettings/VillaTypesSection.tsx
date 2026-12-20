import { useState } from 'react'
import { DEFAULT_VILLA_TYPES, MAX_PLANS, MAX_SPECS, MAX_VILLA_TYPES, sanitizeVillaTypes, typesFromFar, type VillaType } from '../../../functions/src/crm/villaTypesLib'
import { uploadFloorPlan } from '../../crm/floorPlanUpload'
import { ConfirmDialog } from '../../ui/Dialog'
import { SectionFrame, useDraft, type SectionProps } from './section'

const tap = { minHeight: 44 } as const
const num = (value: string) => (value.trim() === '' ? 0 : Number(value))
const shown = (value: number | undefined) => (value ? String(value) : '')

// A stable id from the label; fixed after creation because the plan files live in villa-types/<id>/.
export function newTypeId(label: string, taken: string[]): string {
  const base = label.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34) || 'type'
  let id = base, n = 2
  while (taken.includes(id)) id = `${base.slice(0, 36)}-${n++}`
  return id
}
// A new type gets its id from the name when first saved, until a floor plan is uploaded (files live in villa-types/<id>/). A blank name keeps the generated id.
export function named(types: VillaType[], saved: VillaType[]): VillaType[] {
  const known = new Set(saved.map(type => type.id))
  const ids = types.map(type => type.id)
  return types.map((type, index) => {
    if (known.has(type.id) || type.floorPlans.length > 0 || !type.label.trim()) return type
    const id = newTypeId(type.label.trim(), ids.filter((_, i) => i !== index))
    ids[index] = id
    return { ...type, id }
  })
}
const blank = (id: string, label: string): VillaType => ({ id, label, config: '', bua: 0, carpet: 0, specs: [], floorPlans: [], priceBasis: {}, active: true })

export function VillaTypesSection({ settings, save, notify, rates }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft<VillaType[]>(settings.villaTypes)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [open, setOpen] = useState('')
  const [removing, setRemoving] = useState('')
  const change = (id: string, patch: Partial<VillaType>) => setDraft(draft.map(type => (type.id === id ? { ...type, ...patch } : type)))
  const errors = [
    ...(draft.length > MAX_VILLA_TYPES ? [`At most ${MAX_VILLA_TYPES} villa types`] : []),
    ...(draft.some(type => !type.label.trim()) ? ['Every villa type needs a name'] : []),
  ]
  const add = () => {
    const id = newTypeId('Villa type', draft.map(type => type.id))
    setDraft([...draft, blank(id, 'New villa type')])
    setOpen(id)
  }
  const fromRates = () => {
    const have = new Set(draft.map(type => type.id))
    const fresh = typesFromFar(rates).filter(type => !have.has(type.id))
    const drafts = fresh.slice(0, Math.max(0, MAX_VILLA_TYPES - draft.length))
    setDraft([...draft, ...drafts])
    notify(drafts.length < fresh.length ? `Added ${drafts.length}; the limit is ${MAX_VILLA_TYPES} types` : drafts.length ? `Added ${drafts.length} from the rate card` : 'Nothing new in the rate card')
  }
  const upload = async (type: VillaType, file: File | undefined) => {
    if (!file) return
    setError('')
    setBusy(type.id)
    try {
      const plan = await uploadFloorPlan(type.id, file, '')
      setDraft(current => current.map(item => (item.id === type.id ? { ...item, floorPlans: [...item.floorPlans, plan] } : item)))
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Upload failed')
    } finally {
      setBusy('')
    }
  }
  const field = (label: string, control: JSX.Element) => <label><span>{label}</span>{control}</label>
  const numberInput = (value: number | undefined, onChange: (value: number) => void) => <input type="number" min={0} inputMode="decimal" value={shown(value)} onChange={event => onChange(num(event.target.value))} />
  return (
    <SectionFrame title="Villa types" hint="Define each villa type once: areas, specifications, floor plans and optional price defaults. Villas pick a type; the type feeds the cost sheet."
      dirty={dirty} errors={[...errors, ...(error ? [error] : [])]}
      onSave={() => { save(current => ({ ...current, villaTypes: sanitizeVillaTypes(named(draft, settings.villaTypes)) })); notify('Saved') }}
      onReset={() => setDraft(DEFAULT_VILLA_TYPES)}>
      {removing && <ConfirmDialog title="Delete this villa type?" body='Villas using it will show "no type". Hiding it (untick Active) is safer.' confirmLabel="Delete villa type" destructive
        onCancel={() => setRemoving('')} onConfirm={() => { setDraft(draft.filter(item => item.id !== removing)); setOpen(''); setRemoving('') }} />}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
        <button className="btn pri" style={tap} disabled={draft.length >= MAX_VILLA_TYPES} onClick={add}>Add villa type</button>
        <button className="btn" style={tap} disabled={!rates} onClick={fromRates}>Start from rate card</button>
      </div>
      {draft.length === 0 && <p className="hr-muted">No villa types yet.</p>}
      {draft.map(type => (
        <div key={type.id} className="cset-field" style={{ maxWidth: '100%', border: '1px solid var(--line)', borderRadius: 6, padding: 8, marginBottom: 8, opacity: type.active ? 1 : 0.7 }}>
          <button className="btn" style={{ ...tap, justifyContent: 'space-between', width: '100%' }} aria-expanded={open === type.id} onClick={() => setOpen(open === type.id ? '' : type.id)}>
            <b style={{ overflowWrap: 'anywhere', textAlign: 'left' }}>{type.label || type.id}</b><span>{type.active ? '' : 'Hidden · '}{type.bua || '—'} sq ft</span>
          </button>
          {open === type.id && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 8 }}>
              <div className="cset-grid">
                {field('Name', <input value={type.label} onChange={event => change(type.id, { label: event.target.value })} />)}
                {field('Configuration (e.g. 3 BHK)', <input value={type.config} onChange={event => change(type.id, { config: event.target.value })} />)}
                {field('Built-up area (sq ft)', numberInput(type.bua, bua => change(type.id, { bua })))}
                {field('Carpet area (sq ft)', numberInput(type.carpet, carpet => change(type.id, { carpet })))}
                {field('Plot area (sq ft)', numberInput(type.plotArea, plotArea => change(type.id, { plotArea: plotArea || undefined })))}
                {field('Dimension', <input value={type.dimension ?? ''} onChange={event => change(type.id, { dimension: event.target.value || undefined })} />)}
                {field('Facing', <input value={type.facing ?? ''} onChange={event => change(type.id, { facing: event.target.value || undefined })} />)}
              </div>
              <label className="hr-check" style={tap}><input type="checkbox" checked={type.active} onChange={event => change(type.id, { active: event.target.checked })} />Active (hidden types cannot be assigned to new villas)</label>
              <h3>Price basis (leave empty to use the rate card)</h3>
              <div className="cset-grid">
                {field('Priced BUA override (sq ft)', numberInput(type.priceBasis.buaOverride, value => change(type.id, { priceBasis: { ...type.priceBasis, buaOverride: value || undefined } })))}
                {field('Base rate (per sq ft)', numberInput(type.priceBasis.baseRate, value => change(type.id, { priceBasis: { ...type.priceBasis, baseRate: value || undefined } })))}
                {field('Construction rate (per sq ft)', numberInput(type.priceBasis.constructionRate, value => change(type.id, { priceBasis: { ...type.priceBasis, constructionRate: value || undefined } })))}
              </div>
              <h3>Specifications</h3>
              {type.specs.map((spec, index) => (
                <div key={index} className="cset-grid">
                  <input aria-label="Specification" placeholder="Item" value={spec.label} onChange={event => change(type.id, { specs: type.specs.map((item, i) => (i === index ? { ...item, label: event.target.value } : item)) })} />
                  <input aria-label="Value" placeholder="Value" value={spec.value} onChange={event => change(type.id, { specs: type.specs.map((item, i) => (i === index ? { ...item, value: event.target.value } : item)) })} />
                  <button className="btn" style={tap} onClick={() => change(type.id, { specs: type.specs.filter((_, i) => i !== index) })}>Remove</button>
                </div>
              ))}
              <div><button className="btn" style={tap} disabled={type.specs.length >= MAX_SPECS} onClick={() => change(type.id, { specs: [...type.specs, { label: '', value: '' }] })}>Add specification</button></div>
              <h3>Floor plans</h3>
              {type.floorPlans.map((plan, index) => (
                <div key={plan.path} className="cset-grid">
                  <input aria-label="Plan label" placeholder="Ground floor" value={plan.label} onChange={event => change(type.id, { floorPlans: type.floorPlans.map((item, i) => (i === index ? { ...item, label: event.target.value } : item)) })} />
                  <span className="hr-muted" style={{ overflowWrap: 'anywhere' }}>{plan.kind === 'pdf' ? 'PDF' : 'Image'} · {plan.path.split('/').pop()}</span>
                  <button className="btn" style={tap} onClick={() => change(type.id, { floorPlans: type.floorPlans.filter((_, i) => i !== index) })}>Remove</button>
                </div>
              ))}
              <label className="btn" style={{ ...tap, alignSelf: 'flex-start', opacity: busy === type.id || type.floorPlans.length >= MAX_PLANS ? 0.5 : 1 }}>
                {busy === type.id ? 'Uploading…' : 'Upload floor plan'}
                <input type="file" accept="image/png,image/jpeg,image/webp,application/pdf" style={{ display: 'none' }} disabled={busy === type.id || type.floorPlans.length >= MAX_PLANS}
                  onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void upload(type, file) }} />
              </label>
              <p className="hr-muted">PNG, JPEG, WebP or PDF, up to 15 MB. Removing a plan only detaches it; the file stays in storage. Upload, then Save.</p>
              <div><button className="btn" style={tap} onClick={() => setRemoving(type.id)}>Delete villa type</button></div>
            </div>
          )}
        </div>
      ))}
    </SectionFrame>
  )
}
