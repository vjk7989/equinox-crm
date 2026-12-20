import { useState } from 'react'
import { fmtDT } from '../../data/util'
import { Badge } from '../../ui/Badge'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { DataList, type DataColumn } from '../../ui/DataList'
import { FilterBar } from '../../ui/FilterBar'
import { Panel } from '../../ui/Panel'
import { Select } from '../../ui/Select'
import { can, groupDocuments, issueDocument, parseDocument, pdfUrl, useAction, useBookingRows, type DocRow, type PanelProps } from './documentsClient'

type Line = DocRow & { current: boolean }

const COLUMNS: DataColumn<Line>[] = [
  { key: 'number', header: 'Document', render: row => `${row.number} v${row.version}` },
  { key: 'issued', header: 'Issued', render: row => `${fmtDT(row.issuedAt)} · ${row.issuedBy}` },
  {
    key: 'status', header: 'Status',
    render: row => (
      <>
        {row.archived && row.current ? <Badge tone="mute">Archived</Badge> : row.current ? <Badge tone="good">Current</Badge> : <Badge tone="mute">Superseded</Badge>}
        {row.portalVisible && <Badge tone="info" dot={false}>Shown to buyer</Badge>}
        {row.kycWarning && <Badge tone="warn">KYC incomplete</Badge>}
      </>
    ),
  },
  { key: 'pdf', header: 'PDF', render: row => (pdfUrl(row) ? <Button size="sm" href={pdfUrl(row)} target="_blank" rel="noopener noreferrer">Open PDF</Button> : '—') },
]

export function DocumentsPanel({ booking, settings, role }: PanelProps) {
  const templates = settings.bookings.templates.filter(item => !item.hidden)
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? '')
  const { rows, loading, failed } = useBookingRows('crm_documents', String(booking.id ?? ''), parseDocument)
  const { busy, error, run } = useAction()
  const [done, setDone] = useState<{ number: string; kycWarning: boolean } | null>(null)
  const groups = groupDocuments(rows)
  const lines: Line[] = groups.flatMap(group => [{ ...group.current, current: true }, ...group.older.map(row => ({ ...row, current: false }))])
  const missing = groups.filter(group => group.current.kycWarning && group.current.kycMissing.length)
  const issue = async () => {
    setDone(null)
    const result = await run(() => issueDocument(String(booking.id), templateId))
    if (result) setDone({ number: result.number, kycWarning: result.kycWarning })
  }
  return (
    <Panel title="Documents">
      {can(role, settings, 'issueDocument') && booking.status !== 'cancelled' && (
        <FilterBar label="Issue a document">
          <Select label="Document" options={templates.map(item => ({ value: item.id, label: item.label }))} value={templateId} onChange={setTemplateId} />
          <Button variant="primary" busy={busy} busyLabel="Issuing…" disabled={!templateId} onClick={() => void issue()}>Issue document</Button>
        </FilterBar>
      )}
      {error && <Banner tone="bad">{error}</Banner>}
      {done && <Banner tone={done.kycWarning ? 'warn' : 'good'}>{done.number} issued.{done.kycWarning ? ' KYC is incomplete for this buyer; the letter was still issued.' : ''}</Banner>}
      {missing.map(group => <Banner key={group.number} tone="warn">{group.number} was issued with KYC missing: {group.current.kycMissing.join('; ')}</Banner>)}
      <DataList rows={lines} columns={COLUMNS} rowKey={row => row.id} loading={loading} label="Documents"
        error={failed ? { message: 'Could not load documents.', onRetry: () => window.location.reload() } : undefined}
        empty={{ message: 'No documents issued yet.' }} />
    </Panel>
  )
}
