import { useMemo } from 'react'
import { where } from 'firebase/firestore'
import { useCrm } from '../crm/context'
import { computeMetrics, periodRange, weightedScore, type KpiData, type KpiDef } from './kpi'
import { addDaysTo, outOn, type LeaveRequestLike } from './pulse'
import { sanitizeHrSettings } from './settings'
import { todayIst } from './hrUi'
import { useCollection, useDocument, useEmployees, type RequestRecord } from './store'
import { StatTile } from '../ui/StatTile'
import './../styles/hr.css'

type Row = Record<string, any>
type TargetDoc = { scopeId: string; targets: Record<string, number>; weights?: Record<string, number> }

// Leads handled needs the activity log, which the dashboard does not load, so the team score covers the other three KPIs.
const DEFS: KpiDef[] = [
  { key: 'siteVisits', label: 'Site visits', weight: 1, source: 'auto' },
  { key: 'bookings', label: 'Bookings', weight: 1, source: 'auto' },
  { key: 'collections', label: 'Collections', weight: 1, source: 'auto' },
]
const dayLabel = (date: string) => new Date(date + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })

export function TeamCard({ store }: { store: Record<string, Row[]> }) {
  const { role } = useCrm()
  const today = todayIst()
  const settingsDoc = useDocument<{ doc?: unknown }>('shared_documents', 'hr_settings')
  const settings = useMemo(() => sanitizeHrSettings(settingsDoc.data?.doc), [settingsDoc.data])
  // Each tile family queries its own restricted data only for the roles allowed to see it.
  const tiles = settings.visibility.hrTilesRoles.includes(role.id)
  const celebrate = settings.visibility.celebrationsRoles.includes(role.id)
  const employees = useEmployees(true)
  const presence = useCollection<{ email: string }>('hr_presence', [where('date', '==', today)], today, tiles)
  const approved = useCollection<RequestRecord>('hr_requests', [where('status', '==', 'approved')], 'approved', tiles)
  const pending = useCollection<RequestRecord>('hr_requests', [where('status', '==', 'pending')], 'pending', tiles)
  // Birthdays and anniversaries come from a server-written summary (day and month only), never from the private HR records.
  const celebrations = useDocument<{ items?: { name: string; kind: 'birthday' | 'anniversary'; mmdd: string; years?: number }[] }>('hr_celebrations', 'upcoming', celebrate || role.id === 'admin' || role.id === 'hr')
  const targets = useCollection<TargetDoc>('hr_kpis', [where('scope', '==', 'employee'), where('period', '==', 'monthly')], 'employee-monthly')

  const active = employees.rows.filter(row => row.status === 'probation' || row.status === 'confirmed' || row.status === 'notice')
  const withLogin = active.filter(row => row.email)
  const present = new Set(presence.rows.map(row => row.email.toLowerCase()))
  const nameOf = (email: string) => employees.rows.find(row => (row.email ?? '').toLowerCase() === email)?.name ?? email
  const nextWeek = addDaysTo(today, 7)
  const leave = approved.rows as unknown as LeaveRequestLike[]
  const onLeaveToday = outOn(leave, today, today)
  const outSoon = outOn(leave, addDaysTo(today, 1), nextWeek)
  const upcoming = useMemo(() => (celebrations.data?.items ?? [])
    .map(item => ({ ...item, date: `${today.slice(0, 4)}-${item.mmdd}` >= today ? `${today.slice(0, 4)}-${item.mmdd}` : `${Number(today.slice(0, 4)) + 1}-${item.mmdd}` }))
    .filter(item => item.date <= nextWeek)
    .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name)), [celebrations.data, today, nextWeek])
  const celebration = { birthdays: upcoming.filter(item => item.kind === 'birthday'), anniversaries: upcoming.filter(item => item.kind === 'anniversary') }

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
      <div className="stat-grid">
        <StatTile label="Monthly KPI attainment" value={score === null ? '—' : `${score}%`} />
        {tiles && <StatTile label="Present today" value={`${withLogin.filter(row => present.has((row.email ?? '').toLowerCase())).length} / ${withLogin.length}`} />}
        {tiles && <StatTile label="Pending approvals" value={String(pending.rows.length)} />}
        {tiles && <StatTile label="On leave today" value={String(onLeaveToday.length)} />}
      </div>
      <span className="hr-muted">KPI covers site visits, bookings and collections (before GST) against monthly targets.</span>
      {tiles && outSoon.length > 0 && (
        <div className="hr-pulse"><b>Out in the next 7 days</b>{outSoon.slice(0, 8).map((item, index) => <span key={index}>{nameOf(item.email)}: {dayLabel(item.from)}{item.to !== item.from ? ` to ${dayLabel(item.to)}` : ''}{item.halfDay ? ' (half day)' : ''}</span>)}</div>
      )}
      {(celebrate || role.id === 'admin' || role.id === 'hr') && (celebration.birthdays.length > 0 || celebration.anniversaries.length > 0) && (
        <div className="hr-pulse">
          {celebration.birthdays.length > 0 && <><b>Birthdays</b>{celebration.birthdays.map(item => <span key={item.name + item.date}>{item.name}: {dayLabel(item.date)}</span>)}</>}
          {celebration.anniversaries.length > 0 && <><b>Work anniversaries</b>{celebration.anniversaries.map(item => <span key={item.name + item.date}>{item.name}: {item.years ?? 1} year{item.years === 1 ? '' : 's'} on {dayLabel(item.date)}</span>)}</>}
        </div>
      )}
    </div>
  )
}
