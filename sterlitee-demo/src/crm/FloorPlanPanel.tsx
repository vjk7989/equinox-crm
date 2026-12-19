import { useEffect, useState } from 'react'
import { getDownloadURL, ref } from 'firebase/storage'
import { storage } from '../firebase'
import type { VillaType } from '../../functions/src/crm/villaTypesLib'

export type FloorPlanLabels = { bua: string; carpet: string; empty: string; open: string; loading: string; failed: string }
export const DEFAULT_FLOOR_PLAN_LABELS: FloorPlanLabels = { bua: 'BUA', carpet: 'Carpet', empty: 'No villa type assigned', open: 'Open PDF', loading: 'Loading plan…', failed: 'Plan could not be loaded' }
const tap = { minHeight: 44, minWidth: 44 } as const

// Floor plans, areas and specs of one villa type. Labels are props so the admin's wording can be passed in.
export function FloorPlanPanel({ type, labels }: { type: VillaType | null | undefined; labels?: Partial<FloorPlanLabels> }) {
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

  if (!type) return <div className="empty" style={{ padding: 20 }}>{text.empty}</div>
  const url = path ? urls[path] : undefined
  return (
    <div className="floor-plan" style={{ maxWidth: '100%', minWidth: 0 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 8 }}>
        <b>{type.label}</b>
        {type.bua > 0 && <span>{text.bua}: {type.bua} sq ft</span>}
        {type.carpet > 0 && <span>{text.carpet}: {type.carpet} sq ft</span>}
      </div>
      {plans.length > 0 && (
        <div role="tablist" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
          {plans.map((item, i) => (
            <button key={item.path} role="tab" aria-selected={item === plan} className={`btn${item === plan ? ' pri' : ''}`} style={tap} onClick={() => setIndex(i)}>{item.label}</button>
          ))}
        </div>
      )}
      {plan && (
        <div style={{ marginBottom: 8 }}>
          {!url && <span className="muted">{text.loading}</span>}
          {url === 'error' && <span className="muted">{text.failed}</span>}
          {url && url !== 'error' && plan.kind === 'image' && <img src={url} alt={`${type.label} ${plan.label}`} style={{ maxWidth: '100%', height: 'auto', display: 'block' }} />}
          {url && url !== 'error' && plan.kind === 'pdf' && <a className="btn" style={{ ...tap, textDecoration: 'none' }} href={url} target="_blank" rel="noopener noreferrer">{text.open}: {plan.label}</a>}
        </div>
      )}
      {type.specs.length > 0 && (
        <div style={{ overflowWrap: 'anywhere' }}>
          <table className="tbl" style={{ width: '100%', tableLayout: 'fixed' }}>
            <tbody>
              {type.specs.map((spec, i) => (
                <tr key={`${spec.label}-${i}`}><td style={{ whiteSpace: 'normal', width: '40%' }}>{spec.label}</td><td style={{ whiteSpace: 'normal' }}>{spec.value}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
