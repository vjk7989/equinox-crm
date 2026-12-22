import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { fetchLog, type LogEntry } from '../auth/activityLog'
import { fmtStamp } from '../data/util'
import { EmptyState } from '../ui/EmptyState'
import { Chip } from '../ui'
import { SkeletonRows } from '../ui/Skeleton'
import { StatTile } from '../ui/StatTile'

const PAGE_SIZE = 50
const SUMMARY_LIMIT = 500
const REFRESH_MS = 15000
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export const EVENT_LABELS: Record<string, string> = { login: 'Sign in', logout: 'Sign out', settings_saved: 'Settings saved', export: 'Export', pii_view: 'Phone number revealed', record_deleted: 'Record deleted', record_archived: 'Lead archived', record_restored: 'Lead restored',bulk_update: 'Bulk update' }

type Summary = { lastLogin: Record<string, string>; signInsToday: number; activeToday: number; failed: boolean }

const startOfToday = () => {
  const date = new Date()
  date.setHours(0, 0, 0, 0)
  return date.toISOString()
}

export function useSignInSummary() {
  const [summary, setSummary] = useState<Summary | null>(null)
  const alive = useRef(true)
  const reload = useCallback(async () => {
    const since = startOfToday()
    const logins = await fetchLog({ limit: SUMMARY_LIMIT, event: 'login' })
    if (!alive.current) return
    if (!logins.ok) return setSummary(previous => ({ lastLogin: previous?.lastLogin ?? {}, signInsToday: previous?.signInsToday ?? 0, activeToday: previous?.activeToday ?? 0, failed: true }))
    const lastLogin: Record<string, string> = {}
    for (const row of logins.rows) if (!lastLogin[row.email] || row.at > lastLogin[row.email]) lastLogin[row.email] = row.at
    const today = logins.rows.filter(row => row.at >= since)
    setSummary({ lastLogin, signInsToday: today.length, activeToday: new Set(today.map(row => row.email)).size, failed: false })
  }, [])
  useEffect(() => {
    alive.current = true
    void reload()
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void reload() }, REFRESH_MS)
    return () => { alive.current = false; clearInterval(timer) }
  }, [reload])
  return { summary, reload }
}

export function SignInActivity({ summary, reloadSummary }: { summary: Summary | null; reloadSummary: () => Promise<void> }) {
  const [event, setEvent] = useState('')
  const [search, setSearch] = useState('')
  const [rows, setRows] = useState<LogEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [exhausted, setExhausted] = useState(false)
  const loaded = useRef(0)
  const alive = useRef(true)
  const term = search.trim().toLowerCase()
  const exactEmail = EMAIL_PATTERN.test(term) ? term : ''

  const refresh = useCallback(async () => {
    const result = await fetchLog({ limit: Math.min(Math.max(PAGE_SIZE, loaded.current), SUMMARY_LIMIT), event: event || undefined, email: exactEmail || undefined })
    if (!alive.current) return
    setLoading(false)
    if (!result.ok) return setFailed(true)
    setFailed(false)
    setRows(result.rows)
    loaded.current = result.rows.length
    setExhausted(result.rows.length < PAGE_SIZE)
  }, [event, exactEmail])

  useEffect(() => {
    alive.current = true
    loaded.current = 0
    setLoading(true)
    void refresh()
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh() }, REFRESH_MS)
    return () => { alive.current = false; clearInterval(timer) }
  }, [refresh])

  const loadMore = async () => {
    const last = rows[rows.length - 1]
    if (!last) return
    const result = await fetchLog({ limit: PAGE_SIZE, event: event || undefined, email: exactEmail || undefined, before: last.at })
    if (!result.ok) return setFailed(true)
    setFailed(false)
    const known = new Set(rows.map(row => row.id))
    const next = [...rows, ...result.rows.filter(row => !known.has(row.id))]
    setRows(next)
    loaded.current = next.length
    setExhausted(result.rows.length < PAGE_SIZE)
  }

  const visible = useMemo(() => (term && !exactEmail ? rows.filter(row => `${row.email} ${row.name}`.toLowerCase().includes(term)) : rows), [rows, term, exactEmail])
  const cards = [['Sign-ins today', summary?.signInsToday ?? '—'], ['Active users today', summary?.activeToday ?? '—']]

  return (
    <div className="panel"><div className="ph"><h3>Activity log</h3>
      <div className="acts">
        <div className="search"><input placeholder="Search user or email…" aria-label="Search activity log by user" value={search} onChange={e => setSearch(e.target.value)} /></div>
        <select className="mini" aria-label="Filter by event" value={event} onChange={e => setEvent(e.target.value)}><option value="">All events</option>{Object.entries(EVENT_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
        <button className="ico" aria-label="Refresh activity log" title="Refresh" onClick={() => { void refresh(); void reloadSummary() }}><RefreshCw size={14} /></button>
      </div></div>
      <div className="stat-grid">{cards.map(card => <StatTile key={card[0]} label={summary?.failed ? `${card[0]} (summary unavailable)` : String(card[0])} value={String(card[1])} />)}</div>
      {failed && <div className="note">Could not load the activity log. Check the connection and try again.</div>}
      <div className="scroll"><table className="tbl small"><thead><tr><th>Time</th><th>User</th><th>Role</th><th>Event</th><th>Details</th></tr></thead>
        <tbody>{visible.map(row => <tr key={row.id}><td>{fmtStamp(row.at)}</td><td>{row.name && <b>{row.name}</b>}{row.name && <br />}<small className="muted">{row.email}</small></td><td>{row.role || '—'}</td><td><Chip v={EVENT_LABELS[row.event] ?? row.event} /></td><td>{row.detail || '—'}</td></tr>)}</tbody></table></div>
      {!visible.length && !loading && !failed && <EmptyState message="No activity recorded yet." />}
      {loading && !rows.length && <SkeletonRows rows={6} label="Loading activity" />}
      {!exhausted && rows.length > 0 && <div className="ph"><button className="btn" onClick={() => void loadMore()}>Load more</button></div>}
    </div>
  )
}
