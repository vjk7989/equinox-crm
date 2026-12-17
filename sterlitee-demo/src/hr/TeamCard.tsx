import { useMemo } from 'react'
import { where } from 'firebase/firestore'
import { computeMetrics, periodRange, weightedScore, type KpiData, type KpiDef } from './kpi'
import { todayIst } from './hrUi'
import { useCollection, useEmployees } from './store'
import './../styles/hr.css'

type Row = Record<string, any>
type TargetDoc = { scopeId: string; targets: Record<string, number>; weights?: Record<string, number> }

// Leads handled needs the activity log, which the dashboard does not load, so the team score covers the other three KPIs.
const DEFS: KpiDef[] = [
  { key: 'siteVisits', label: 'Site visits', weight: 1, source: 'auto' },
  { key: 'bookings', label: 'Bookings', weight: 1, source: 'auto' },
  { key: 'collections', label: 'Collections', weight: 1, source: 'auto' },
]

export function TeamCard({ store }: { store: Record<string, Row[]> }) {
  const today = todayIst()
  const employees = useEmployees()
  const presence = useCollection<{ email: string }>('hr_presence', [where('date', '==', today)], today)
  const targets = useCollection<TargetDoc>('hr_kpis', [where('scope', '==', 'employee'), where('period', '==', 'monthly')], 'employee-monthly')
  const active = employees.rows.filter(row => row.status === 'probation' || row.status === 'confirmed' || row.status === 'notice')
  const withLogin = active.filter(row => row.email)
  const present = new Set(presence.rows.map(row => row.email.toLowerCase()))
  const score = useMemo(() => {
    const range = periodRange('monthly', today)
    const scores = targets.rows.flatMap(doc => {
      const employee = employees.rows.find(row => row.id === doc.scopeId)
      if (!employee?.crmName) return []
      const actuals = computeMetrics({ crmName: employee.crmName, email: employee.email ?? '', range, activities: [], visits: (store.visits ?? []) as KpiData['visits'], deals: (store.deals ?? []) as KpiData['deals'], payments: (store.payments ?? []) as KpiData['payments'] })
      const defs = DEFS.map(def => ({ ...def, weight: doc.weights?.[def.key] ?? 1 }))
      return defs.some(def => (doc.targets[def.key] ?? 0) > 0) ? [weightedScore(defs, doc.targets, actuals)] : []
    })
    return scores.length ? Math.round(scores.reduce((sum, value) => sum + value, 0) / scores.length) : null
  }, [targets.rows, employees.rows, store.visits, store.deals, store.payments, today])
  return (
    <div className="panel hr-team">
      <h3>Team performance</h3>
      <div className="hr-stats">
        <div><b>{score === null ? '—' : `${score}%`}</b><span>Monthly KPI attainment</span></div>
        <div><b>{withLogin.filter(row => present.has((row.email ?? '').toLowerCase())).length} / {withLogin.length}</b><span>Present today</span></div>
      </div>
      <span className="hr-muted">KPI covers site visits, bookings and collections against monthly targets.</span>
    </div>
  )
}
