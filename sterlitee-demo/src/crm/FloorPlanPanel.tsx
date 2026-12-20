import { useEffect, useState } from 'react'
import { getDownloadURL, ref } from 'firebase/storage'
import { storage } from '../firebase'
import type { VillaType } from '../../functions/src/crm/villaTypesLib'
import { EmptyState } from '../ui/EmptyState'

export type FloorPlanLabels = { bua: string; carpet: string; empty: string; open: string; loading: string; failed: string }
export const DEFAULT_FLOOR_PLAN_LABELS: FloorPlanLabels = { bua: 'BUA', carpet: 'Carpet', empty: 'No villa type assigned', open: 'Open PDF', loading: 'Loading plan…', failed: 'Plan could not be loaded' }

// Floor plans, areas and specs of one villa type. Labels are props so the admin's wording can be passed in.
export function FloorPlanPanel({ type, labels, admin = false }: { type: VillaType | null | undefined; labels?: Partial<FloorPlanLabels>; admin?: boolean }) {
  const text = { ...DEFAULT_FLOOR_PLAN_LABELS, ...labels }
  const [index, setIndex] = useState(0)
  const [urls, setUrls] = useState<Record<string, string | 'error'>>({})
  const plans = type?.floorPlans ?? []
  const plan = plans[Math.min(index, plans.length - 1)]
  const path = plan?.path
  useEffect(() => {
    if (!path || urls[path]) return
    let live = true
    getDownloadURL(ref(storage, path)).then(url => live && setUrls(prev => ({ ...prev, [path]: url })), () => live && setUrls(prev => ({ ...prev, [path]: 'error' })))
    return () => { live = false }
  }, [path, urls])

  if (!type) {
    return (
      <div className="fp-empty">
        <EmptyState message={`${text.empty}. Floor plans and areas come from the villa type, so choose one for this villa first.`}
          action={admin ? { label: 'Open Villa types in Settings', onClick: () => { location.hash = '#/settings/crm/villa-types' } } : undefined} />
      </div>
    )
  }
  const url = path ? urls[path] : undefined
  return (
    <div className="floor-plan">
      <div className="fp-head">
        <b>{type.label}</b>
        {type.bua > 0 && <span>{text.bua}: {type.bua} sq ft</span>}
        {type.carpet > 0 && <span>{text.carpet}: {type.carpet} sq ft</span>}
      </div>
      {plans.length > 0 && (
        <div role="tablist" className="fp-tabs">
          {plans.map((item, i) => (
            <button key={item.path} role="tab" aria-selected={item === plan} className={`btn${item === plan ? ' pri' : ''}`} onClick={() => setIndex(i)}>{item.label}</button>
          ))}
        </div>
      )}
      {plan && (
        <div className="fp-view">
          {!url && <span className="muted">{text.loading}</span>}
          {url === 'error' && <span className="muted">{text.failed}</span>}
          {url && url !== 'error' && plan.kind === 'image' && <img src={url} alt={`${type.label} ${plan.label}`} />}
          {url && url !== 'error' && plan.kind === 'pdf' && <a className="btn fp-pdf" href={url} target="_blank" rel="noopener noreferrer">{text.open}: {plan.label}</a>}
        </div>
      )}
      {type.specs.length > 0 && (
        <div className="fp-specs">
          <table className="tbl">
            <tbody>
              {type.specs.map((spec, i) => (
                <tr key={`${spec.label}-${i}`}><td>{spec.label}</td><td>{spec.value}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
