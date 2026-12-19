import { useEffect, useState } from 'react'
import { collection, onSnapshot, query, where } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { getDownloadURL, ref } from 'firebase/storage'
import { db, functions, storage } from '../firebase'

export type CostSheetVersion = { id: string; version: number; issuedAt: number; issuedBy: string; issuedByName?: string; pdfPath: string; grandTotal?: number }

const day = (ms: number) => {
  const date = new Date(ms)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10)
}

export function CostSheetVersionList({ versions, onOpen }: { versions: CostSheetVersion[]; onOpen: (version: CostSheetVersion) => void }) {
  if (!versions.length) return <p className="muted">No cost sheet has been issued for this villa yet.</p>
  return (
    <table className="cs-tbl">
      <thead><tr><th>Version</th><th>Issued</th><th>By</th><th /></tr></thead>
      <tbody>
        {[...versions].sort((a, b) => b.version - a.version).map(item => (
          <tr key={item.id}>
            <td>v{item.version}</td><td>{day(item.issuedAt)}</td><td>{item.issuedByName || item.issuedBy}</td>
            <td><button className="btn" onClick={() => onOpen(item)}>Download PDF</button></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

// Issued versions of one villa's cost sheet, with an "Issue cost sheet" button for staff who may.
export function CostSheetVersions({ unitId, canIssue, canIssueNow = true }: { unitId: string; canIssue: boolean; canIssueNow?: boolean }) {
  const [versions, setVersions] = useState<CostSheetVersion[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => onSnapshot(query(collection(db, 'cost_sheets'), where('unitId', '==', unitId)), snapshot => setVersions(snapshot.docs.map(item => {
    const data = item.data() as Record<string, unknown> & { snapshot?: { sheet?: { grandTotal?: number } } }
    return { id: item.id, version: Number(data.version) || 0, issuedAt: Number(data.issuedAt) || 0, issuedBy: String(data.issuedBy ?? ''), issuedByName: typeof data.issuedByName === 'string' ? data.issuedByName : undefined, pdfPath: String(data.pdfPath ?? ''), grandTotal: data.snapshot?.sheet?.grandTotal }
  })), () => setVersions([])), [unitId])
  const issue = async () => {
    setBusy(true)
    setError('')
    try {
      const response = await httpsCallable(functions, 'issueCostSheet')({ unitId })
      const url = (response.data as { url?: string } | undefined)?.url
      if (url) window.open(url, '_blank', 'noopener')
    } catch (caught) {
      setError((caught as { message?: string })?.message || 'Could not issue the cost sheet')
    }
    setBusy(false)
  }
  const open = (version: CostSheetVersion) => { void getDownloadURL(ref(storage, version.pdfPath)).then(url => window.open(url, '_blank', 'noopener'), () => setError('Could not open the PDF')) }
  return (
    <div className="panel no-print">
      <h3 style={{ margin: '0 0 10px', fontSize: 14 }}>Issued cost sheets</h3>
      {canIssue && <button className="btn pri" disabled={busy || !canIssueNow} onClick={() => void issue()} style={{ marginBottom: 10 }}>{busy ? 'Issuing…' : 'Issue cost sheet'}</button>}
      {error && <p className="rt-err">{error}</p>}
      <CostSheetVersionList versions={versions} onOpen={open} />
    </div>
  )
}
