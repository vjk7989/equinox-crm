import { useCallback, useEffect, useMemo, useState } from 'react'
import { collection, getDocs } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { Download, RefreshCw } from 'lucide-react'
import { db, functions } from '../firebase'
import { useCrmSettings } from '../crm/crmSettings'
import { toCsv, type CsvColumn } from '../crm/csvExport'
import { idsWhere, type Lists } from '../../functions/src/crm/listsLib'
import { istDay, summarize, type AdDeal, type AdLead, type AdLevel, type AdRange, type AdStat, type AdSummaryRow } from '../../functions/src/metaAdsLib'
import { inr } from '../data/util'
import { SkeletonRows } from '../ui'
import { EmptyState } from '../ui/EmptyState'
import '../styles/pages.css'
import { LoadError } from '../ui/LoadError'

type Row = Record<string, any>
export type AdsTotals = Omit<AdSummaryRow, 'id' | 'name'>

// Last 30 India days including today.
export const defaultRange = (now = new Date()): AdRange => ({ from: istDay(new Date(now.getTime() - 29 * 86_400_000)), to: istDay(now) })

// Done visits per lead id, where done is any visit status the admin marked state "done".
export function countDoneVisits(visits: Row[], lists: Lists): Map<string, number> {
  const done = idsWhere(lists.visitStatuses, item => item.state === 'done')
  const counts = new Map<string, number>()
  for (const visit of visits) {
    if (visit.leadId && done.includes(visit.status)) counts.set(visit.leadId, (counts.get(visit.leadId) ?? 0) + 1)
  }
  return counts
}

// Deals at a stage flagged countsAsBooking.
export function bookingDeals(deals: Row[], lists: Lists): AdDeal[] {
  const counting = idsWhere(lists.dealStages, stage => stage.countsAsBooking)
  return deals.filter(deal => counting.includes(deal.stage)).map(deal => ({ leadId: deal.leadId }))
}

// Firestore returns a Timestamp; older docs may hold an ISO string or epoch ms.
export function toIso(value: unknown): string {
  if (typeof value === 'string') return value
  const raw = value as { toDate?: () => Date; seconds?: unknown } | null
  let when: Date | null = null
  if (typeof value === 'number') when = new Date(value)
  else if (raw && typeof raw.toDate === 'function') when = raw.toDate()
  else if (raw && typeof raw.seconds === 'number') when = new Date(raw.seconds * 1000)
  return when && Number.isFinite(when.getTime()) ? when.toISOString() : ''
}

export function withVisits(leads: Row[], visits: Map<string, number>): AdLead[] {
  return leads.map(lead => ({ id: lead.id, created: toIso(lead.created), attribution: lead.attribution, siteVisits: visits.get(lead.id) ?? 0 }))
}

export function totalsOf(rows: AdSummaryRow[]): AdsTotals {
  const sum = (key: 'spend' | 'metaLeads' | 'crmLeads' | 'siteVisits' | 'bookings') => rows.reduce((total, row) => total + row[key], 0)
  const spend = sum('spend')
  const crmLeads = sum('crmLeads')
  const bookings = sum('bookings')
  return { spend, metaLeads: sum('metaLeads'), crmLeads, cpl: crmLeads > 0 ? spend / crmLeads : null, siteVisits: sum('siteVisits'), bookings, costPerBooking: bookings > 0 ? spend / bookings : null }
}

export const fmtInr = (value: number | null): string => (value === null ? '—' : (Math.round(value) < 0 ? '-' : '') + inr(Math.abs(value)))

export function syncMessage(result: { skipped?: unknown; fetched?: number; written?: number }): string {
  return result.skipped ? 'No ad account set' : `Fetched ${result.fetched ?? 0}, wrote ${result.written ?? 0}`
}

export const columns: CsvColumn<AdSummaryRow>[] = [
  { header: 'Name', value: row => row.name || row.id }, { header: 'Spend (INR)', value: row => Math.round(row.spend * 100) / 100 }, { header: 'Meta leads', value: row => row.metaLeads },
  { header: 'CRM leads', value: row => row.crmLeads }, { header: 'CPL', value: row => row.cpl === null ? '' : Math.round(row.cpl) }, { header: 'Site visits', value: row => row.siteVisits },
  { header: 'Bookings', value: row => row.bookings }, { header: 'Cost per booking', value: row => row.costPerBooking === null ? '' : Math.round(row.costPerBooking) },
]

const readAll = async (name: string): Promise<Row[]> => (await getDocs(collection(db, name))).docs.map(item => ({ ...item.data(), id: item.id }))

export function MetaAds() {
  const { lists } = useCrmSettings()
  const [range, setRange] = useState<AdRange>(() => defaultRange())
  const [level, setLevel] = useState<AdLevel>('campaign')
  const [data, setData] = useState<{ stats: Row[]; leads: Row[]; visits: Row[]; deals: Row[] }>({ stats: [], leads: [], visits: [], deals: [] })
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [syncing, setSyncing] = useState(false)
  const [note, setNote] = useState('')
  const load = useCallback(() => {
    setState('loading')
    return Promise.all(['meta_ad_stats', 'crm_leads', 'crm_visits', 'crm_deals'].map(readAll))
      .then(([stats, leads, visits, deals]) => { setData({ stats, leads, visits, deals }); setState('ready') })
      .catch(() => setState('error'))
  }, [])
  useEffect(() => { void load() }, [load])
  const rows = useMemo(
    () => summarize(data.stats as AdStat[], withVisits(data.leads, countDoneVisits(data.visits, lists)), bookingDeals(data.deals, lists), range, level).sort((a, b) => b.spend - a.spend),
    [data, lists, range, level],
  )
  const totals = useMemo(() => totalsOf(rows), [rows])
  const syncNow = async () => {
    setSyncing(true)
    try {
      const result = await httpsCallable<unknown, { skipped?: unknown; fetched?: number; written?: number }>(functions, 'metaAdsSyncNow')()
      setNote(syncMessage(result.data))
      await load()
    } catch { setNote('Sync failed. Try again in a moment.') } finally { setSyncing(false) }
  }
  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob(['\uFEFF' + toCsv(columns, rows)], { type: 'text/csv;charset=utf-8' }))
    const link = Object.assign(document.createElement('a'), { href: url, download: `meta-ads-${level}-${range.from}_${range.to}.csv` })
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }
  return (<>
    <div className="pad">
      <div className="cl-filters">
        <button className="btn" disabled={syncing} onClick={syncNow}><RefreshCw size={14} />{syncing ? 'Syncing…' : 'Sync now'}</button>
        <button className="btn" disabled={!rows.length} onClick={exportCsv}><Download size={14} />CSV</button>
        <label className="in"><span>From</span><input type="date" value={range.from} onChange={event => setRange({ ...range, from: event.target.value })} /></label>
        <label className="in"><span>To</span><input type="date" value={range.to} onChange={event => setRange({ ...range, to: event.target.value })} /></label>
        <label className="in"><span>Level</span><select value={level} onChange={event => setLevel(event.target.value as AdLevel)}><option value="campaign">Campaign</option><option value="adset">Ad set</option><option value="ad">Ad</option></select></label>
      </div>
      {note && <p className="muted" role="status">{note}</p>}
      {state === 'loading' && <SkeletonRows label="Loading ad stats" />}
      {state === 'error' && <LoadError message="Couldn't load the ad stats." onRetry={() => void load()} />}
      {state === 'ready' && !rows.length && <EmptyState message="No ad data in this range. Use Sync now to fetch it from Meta." />}
      {state === 'ready' && rows.length > 0 && (
        <><div className="tbl-wrap wa-table">
          <table className="tbl small">
            <thead><tr><th>Name</th><th>Spend</th><th>Meta leads</th><th>CRM leads</th><th>CPL</th><th>Site visits</th><th>Bookings</th><th>Cost per booking</th></tr></thead>
            <tbody>{rows.map(row => (
              <tr key={row.id}><td>{row.name || row.id}</td><td>{fmtInr(row.spend)}</td><td>{row.metaLeads}</td><td>{row.crmLeads}</td><td>{fmtInr(row.cpl)}</td><td>{row.siteVisits}</td><td>{row.bookings}</td><td>{fmtInr(row.costPerBooking)}</td></tr>
            ))}</tbody>
            <tfoot><tr><th>Total</th><th>{fmtInr(totals.spend)}</th><th>{totals.metaLeads}</th><th>{totals.crmLeads}</th><th>{fmtInr(totals.cpl)}</th><th>{totals.siteVisits}</th><th>{totals.bookings}</th><th>{fmtInr(totals.costPerBooking)}</th></tr></tfoot>
          </table>
        </div>
        <ul className="rc-list wa-cards">
          {rows.map(row => (
            <li key={row.id} className="rc">
              <div className="rc-h"><b>{row.name || row.id}</b></div>
              <div className="ap-amt">{fmtInr(row.spend)}<small>spend · CPL {fmtInr(row.cpl)}</small></div>
              <div className="rc-m"><span>Meta leads {row.metaLeads}</span><span>CRM leads {row.crmLeads}</span><span>Site visits {row.siteVisits}</span><span>Bookings {row.bookings}</span><span>Cost per booking {fmtInr(row.costPerBooking)}</span></div>
            </li>
          ))}
          <li className="rc"><div className="rc-h"><b>Total</b></div><div className="ap-amt">{fmtInr(totals.spend)}<small>spend · CPL {fmtInr(totals.cpl)}</small></div>
            <div className="rc-m"><span>Meta leads {totals.metaLeads}</span><span>CRM leads {totals.crmLeads}</span><span>Site visits {totals.siteVisits}</span><span>Bookings {totals.bookings}</span><span>Cost per booking {fmtInr(totals.costPerBooking)}</span></div></li>
        </ul></>
      )}
    </div>
  </>)
}
