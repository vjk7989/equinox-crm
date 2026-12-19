import { useEffect, useState } from 'react'
import { collection, onSnapshot, query, where } from 'firebase/firestore'
import { db } from '../firebase'
import type { HistoryValue, PriceHistoryEntry } from '../../functions/src/crm/priceHistoryLib'

export const formatHistoryValue = (value: HistoryValue | undefined): string => {
  if (value === null || value === undefined) return '—'
  if (Array.isArray(value)) return value.map(formatHistoryValue).join(', ')
  if (typeof value === 'object') return Object.entries(value).map(([key, item]) => `${key} ${formatHistoryValue(item)}`).join(' · ')
  return String(value)
}

// Dates are shown as the IST calendar day, the business's time zone.
const IST_OFFSET = 5.5 * 3600 * 1000
const when = (ms: number) => {
  const date = new Date(ms + IST_OFFSET)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10)
}

// Newest first. Rows are plain text, so admin-entered reasons cannot inject markup.
export function PriceHistoryList({ entries, empty = 'No price changes recorded yet.' }: { entries: PriceHistoryEntry[]; empty?: string }) {
  if (!entries.length) return <p className="muted">{empty}</p>
  const rows = [...entries].sort((a, b) => b.at - a.at || b.effectiveFrom - a.effectiveFrom)
  return (
    <table className="cs-tbl">
      <thead><tr><th>From</th><th>Field</th><th>Was</th><th>Now</th><th>By</th><th>Reason</th></tr></thead>
      <tbody>
        {rows.map((entry, index) => (
          <tr key={`${entry.at}-${entry.field}-${index}`}>
            <td>{when(entry.effectiveFrom)}</td><td>{entry.field}</td><td>{formatHistoryValue(entry.from)}</td><td>{formatHistoryValue(entry.to)}</td><td>{entry.by || '—'}</td><td>{entry.reason || '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

const MAX_SHOWN = 100

// Live history of one subject ('rates' or a villa id). A hook inside a component, so pages that are rendered without a browser still work.
export function PriceHistoryPanel({ subjectId, title = 'Price history' }: { subjectId: string; title?: string }) {
  const [entries, setEntries] = useState<PriceHistoryEntry[]>([])
  useEffect(() => {
    if (!subjectId) return
    return onSnapshot(query(collection(db, 'price_history'), where('subjectId', '==', subjectId)), snapshot => setEntries(snapshot.docs.map(item => item.data() as PriceHistoryEntry).sort((a, b) => b.at - a.at).slice(0, MAX_SHOWN)), () => setEntries([]))
  }, [subjectId])
  return (
    <div className="panel no-print">
      <h3 style={{ margin: '0 0 10px', fontSize: 14 }}>{title}</h3>
      <PriceHistoryList entries={entries} />
    </div>
  )
}
