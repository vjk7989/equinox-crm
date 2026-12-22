import { useEffect, useState } from 'react'
import { logAudit } from '../../auth/activityLog'
import { downloadPermitted } from '../../crm/csvExport'
import { OneAtATime } from '../../crm/OneAtATime'
import { collection, getDocs, limit, orderBy, query, where } from 'firebase/firestore'
import { checkinCsv } from '../../../functions/src/crm/greCheckinLib'
import { newCustomId, sanitizeLists } from '../../../functions/src/crm/listsLib'
import { db } from '../../firebase'
import { Portrait } from '../../gre/GreCheckinPanel'
import { type SectionProps } from './section'

type Row = Record<string, any> & { entryId: string }
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const CATEGORY: Record<string, string> = { direct: 'Direct', cpCustomer: 'CP Customer', cp: 'Channel Partner' }
const MAX_ROWS = 500

export const registerFilename = (from: string, to: string) => `gre-checkins-${from}${to === from ? '' : `-to-${to}`}.csv`

export function GreRegisterSection(props: SectionProps) {
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(today)
  const [rows, setRows] = useState<Row[]>([])
  const [partners, setPartners] = useState<Row[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    setError('')
    getDocs(query(collection(db, 'gre_checkins'), where('date', '>=', from), where('date', '<=', to), orderBy('date', 'desc'), limit(MAX_ROWS)))
      .then(snap => live && setRows(snap.docs.map(item => ({ ...item.data(), entryId: item.id }) as Row).sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))), () => live && (setRows([]), setError('Could not load check-ins')))
    return () => { live = false }
  }, [from, to])
  useEffect(() => {
    let live = true
    getDocs(query(collection(db, 'crm_channel_partners'), limit(200))).then(snap => live && setPartners(snap.docs.map(item => ({ ...item.data(), entryId: item.id }) as Row)), () => undefined)
    return () => { live = false }
  }, [])
  // Visitor phones: admin only, and like every export it needs a permit, which logs it and supplies the watermark.
  const download = () => downloadPermitted('gre-register', registerFilename(from, to), checkinCsv(rows), rows.length).then(refusal => {
    if (refusal) return props.notify(refusal)
    logAudit('export', `gre-register ${rows.length} rows`)
  })
  const listed = (company: string) => props.settings.lists.channelPartners.some(item => item.label.trim().toLowerCase() === company.trim().toLowerCase())
  const addPartner = (company: string) => {
    props.save(current => ({ ...current, lists: sanitizeLists({ ...current.lists, channelPartners: [...current.lists.channelPartners, { id: newCustomId(current.lists.channelPartners.map(item => item.id)), label: company.trim(), active: true }] }) }))
    props.notify('Added to channel partner list')
  }
  return (
    <div className="cset-section">
      <div className="cset-head"><h2>GRE check-ins</h2><p className="hr-muted">Every visitor registered at the welcome desk. Visible to admins only.</p></div>
      <div className="cset-body">
        <div className="cset-grid">
          <label><span>From</span><input type="date" value={from} max={to} onChange={event => event.target.value && setFrom(event.target.value)} /></label>
          <label><span>To</span><input type="date" value={to} min={from} onChange={event => event.target.value && setTo(event.target.value)} /></label>
          <OneAtATime><button className="btn" disabled={!rows.length} onClick={download}>Download CSV</button></OneAtATime>
        </div>
        {error && <span className="cset-error">{error}</span>}
        {rows.length >= MAX_ROWS && <p className="hr-muted">Showing the latest {MAX_ROWS}. Narrow the dates for the rest.</p>}
        <div className="tbl-wrap"><table className="cset-table">
          <thead><tr><th>Photo</th><th>Entry</th><th>Date</th><th>Category</th><th>Name</th><th>Mobile</th><th>Host</th><th>Lead</th></tr></thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.entryId}>
                <td><Portrait row={row} /></td><td>{row.entryId}</td><td>{row.date} {row.time}</td>
                <td>{Object.prototype.hasOwnProperty.call(CATEGORY, row.category) ? CATEGORY[row.category] : row.category}</td>
                <td>{row.name}</td><td>{row.mobile}</td><td>{row.host?.name ?? ''}</td><td>{row.leadOutcome ?? ''}</td>
              </tr>
            ))}
            {!rows.length && !error && <tr><td colSpan={8} className="hr-muted">No check-ins in this period.</td></tr>}
          </tbody>
        </table></div>
        <h3>Partners seen at desk</h3>
        {partners.length === 0 && <p className="hr-muted">No partners yet.</p>}
        {partners.map(partner => (
          <div key={partner.entryId} className="cset-row">
            <span>{partner.company || partner.name} · {partner.phone} · {partner.visitCount ?? 0} visits</span>
            {partner.company?.trim() && (partner.inCpList || listed(partner.company))
              ? <span className="hr-muted cset-tag">In channel partner list</span>
              : <button className="btn" disabled={!partner.company?.trim()} onClick={() => addPartner(partner.company)}>Add to channel partner list</button>}
          </div>
        ))}
      </div>
    </div>
  )
}
