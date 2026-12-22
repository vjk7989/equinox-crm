import { PhoneText } from '../crm/mask'
import { useEffect, useState } from 'react'
import { collection, getDocs, limit, orderBy, query, where } from 'firebase/firestore'
import type { QueryConstraint } from 'firebase/firestore'
import { getDownloadURL, ref } from 'firebase/storage'
import './greCheckin.css'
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
  if (taken && url) return <img src={url} alt="Visitor portrait" className="gd-portrait-img" />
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
    <div className="card gd-checkins">
      <b>Welcome desk check-ins</b>
      {rows.map(row => (
        <div key={row.entryId} className="gd-checkin-row">
          <Portrait row={row} />
          <div className="gd-checkin-body">
            <div><b>{row.date} {row.time}</b> · {Object.prototype.hasOwnProperty.call(CATEGORY, row.category) ? CATEGORY[row.category] : row.category} · Host: {row.host?.name ?? '-'} · Consent: {row.consent?.given ? 'given' : 'no'}</div>
            <div className="gd-checkin-kyc">
              {KYC.filter(([key]) => row[key]).map(([key, label]) => <span key={key}>{label}: {key === 'mobile' ? <PhoneText value={row[key]} /> : String(row[key])}</span>)}
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}
