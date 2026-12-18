import { useEffect, useState } from 'react'
import { doc, onSnapshot } from 'firebase/firestore'
import { db } from '../firebase'
import type { Kpi, StageCount } from './dashboardKpis'

export type DashboardSummary = { kpis: Kpi[]; stageCounts: StageCount[]; updatedAt: string; reconciledAt: string }

export const SUMMARY_MAX_AGE_MS = 24 * 60 * 60 * 1000
const SKEW_MS = 5 * 60 * 1000

// The server keeps this document fresh; one that is missing, malformed or a day old is ignored so the page falls back to live figures.
export function usableSummary(raw: unknown, now: number): DashboardSummary | null {
  const body = (typeof raw === 'object' && raw !== null ? (raw as { doc?: unknown }).doc : null) as Partial<DashboardSummary> | null
  if (!body || !Array.isArray(body.kpis) || !Array.isArray(body.stageCounts)) return null
  const stamps = [body.updatedAt, body.reconciledAt].map(value => (typeof value === 'string' ? Date.parse(value) : Number.NaN)).filter(value => !Number.isNaN(value))
  const age = now - Math.max(...stamps)
  // A stamp well in the future means a wrong clock, so it is not trusted either.
  if (!stamps.length || age > SUMMARY_MAX_AGE_MS || age < -SKEW_MS) return null
  return { kpis: body.kpis, stageCounts: body.stageCounts, updatedAt: String(body.updatedAt ?? ''), reconciledAt: String(body.reconciledAt ?? '') }
}

export const updatedLabel = (summary: DashboardSummary) => {
  const stamp = Math.max(...[summary.updatedAt, summary.reconciledAt].map(value => Date.parse(value)).filter(value => !Number.isNaN(value)))
  return 'Updated ' + new Date(stamp).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })
}

export function useDashboardSummary(): DashboardSummary | null {
  const [summary, setSummary] = useState<DashboardSummary | null>(null)
  useEffect(() => onSnapshot(doc(db, 'shared_documents', 'dashboard_summary'), snapshot => setSummary(usableSummary(snapshot.data(), Date.now())), () => setSummary(null)), [])
  return summary
}
