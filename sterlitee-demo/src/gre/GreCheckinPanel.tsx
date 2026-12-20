import { useEffect, useState } from 'react'
import { collection, getDocs, limit, orderBy, query, where } from 'firebase/firestore'
import type { QueryConstraint } from 'firebase/firestore'
import { getDownloadURL, ref } from 'firebase/storage'
import { db, storage } from '../firebase'

type Row = Record<string, any> & { entryId: string }
const CATEGORY: Record<string, string> = { direct: 'Direct', cpCustomer: 'CP Customer', cp: 'Channel Partner' }
const KYC: [string, string][] = [
  ['mobile', 'Mobile'], ['email', 'Email'], ['profession', 'Profession'], ['organisation', 'Organisation'], ['location', 'Location'],
  ['purpose', 'Purpose'], ['budget', 'Budget'], ['configuration', 'Configuration'], ['possession', 'Possession'], ['source', 'Heard about'],
]

export function Portrait({ row }: { row: Row }) {
  const [url, setUrl] = useState<string | null>(null)
  const taken = row.photo?.status === 'taken'
  useEffect(() => {
    if (!taken) return
    let live = true
    getDownloadURL(ref(storage, `gre-portraits/${row.entryId}/portrait.jpg`)).then(u => live && setUrl(u), () => live && setUrl(null))
    return () => { live = false }
  }, [taken, row.entryId])
  if (taken && url) return <img src={url} alt="Visitor portrait" style={{ width: 72, height: 90, objectFit: 'cover', borderRadius: 6 }} />
  return <span className="muted">{row.photo?.status === 'declined' ? 'Declined by visitor' : 'No photo'}</span>
}

// Staff view of the desk check-ins linked to a lead or visit. Renders nothing when empty or when the read is denied.
export function GreCheckinPanel({ field, id, ownOnlyEmail }: { field: 'leadId' | 'visitId'; id: string; ownOnlyEmail?: string }) {
  const [rows, setRows] = useState<Row[]>([])
  useEffect(() => {
    let live = true
    const filters: QueryConstraint[] = [where(field, '==', id)]
    if (ownOnlyEmail) filters.push(where('execEmail', '==', ownOnlyEmail))
    getDocs(query(collection(db, 'gre_checkins'), ...filters, orderBy('createdAt', 'desc'), limit(5)))
      .then(snap => live && setRows(snap.docs.map(d => ({ ...d.data(), entryId: d.id }) as Row)), () => live && setRows([]))
    return () => { live = false }
  }, [field, id, ownOnlyEmail])
  if (!rows.length) return null
  return (
    <div className="card" style={{ padding: 12, marginTop: 12 }}>
      <b>Welcome desk check-ins</b>
      {rows.map(row => (
        <div key={row.entryId} style={{ display: 'flex', gap: 12, flexWrap: 'wrap', padding: '8px 0', borderTop: '1px solid var(--kline, currentColor)' }}>
          <Portrait row={row} />
          <div style={{ flex: 1, minWidth: 200 }}>
            <div><b>{row.date} {row.time}</b> · {Object.prototype.hasOwnProperty.call(CATEGORY, row.category) ? CATEGORY[row.category] : row.category} · Host: {row.host?.name ?? '-'} · Consent: {row.consent?.given ? 'given' : 'no'}</div>
            <div style={{ fontSize: 13 }}>
              {KYC.filter(([key]) => row[key]).map(([key, label]) => <span key={key} style={{ marginRight: 12 }}>{label}: {String(row[key])}</span>)}
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}
