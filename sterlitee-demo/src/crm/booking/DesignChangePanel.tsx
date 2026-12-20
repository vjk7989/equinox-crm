import { useState } from 'react'
import { fmtDT, inr } from '../../data/util'
import { Badge } from '../../ui/Badge'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { DataList, type DataColumn } from '../../ui/DataList'
import { Field } from '../../ui/Field'
import { Panel } from '../../ui/Panel'
import { DESIGN_STATUS_LABEL, designChangeQuote, designChangeRequest, designChangeRespond, parseDesignChange, quoteError, type DesignRow } from '../serviceClient'
import { can, useAction, useBookingRows, type PanelProps } from './documentsClient'

const TONE: Record<string, 'info' | 'good' | 'bad' | 'warn'> = { requested: 'info', quoted: 'warn', 'buyer-approved': 'good', demanded: 'good', rejected: 'bad' }

export function DesignChangePanel({ booking, settings, role }: PanelProps) {
  const bookingId = String(booking.id ?? '')
  const { rows, loading, failed } = useBookingRows('crm_design_changes', bookingId, parseDesignChange)
  const { busy, error, run } = useAction()
  const [description, setDescription] = useState('')
  const [quotes, setQuotes] = useState<Record<string, string>>({})
  const [shown, setShown] = useState('')
  const mayQuote = can(role, settings, 'issueDocument')
  const mayRespond = can(role, settings, 'confirm')
  const live = booking.status !== 'cancelled'
  const request = async () => { if (await run(() => designChangeRequest(bookingId, description))) setDescription('') }
  const columns: DataColumn<DesignRow>[] = [
    { key: 'request', header: 'Change', render: row => <>{row.request}<br />{fmtDT(row.requestedAt)} · {row.requestedBy}</> },
    { key: 'status', header: 'Status', render: row => <Badge tone={TONE[row.status] ?? 'mute'}>{DESIGN_STATUS_LABEL[row.status] ?? row.status}</Badge> },
    { key: 'quote', header: 'Quote', render: row => (row.quotePaise === null ? '—' : inr(row.quotePaise / 100)) },
    {
      key: 'act', header: 'Actions',
      render: row => row.status === 'requested' && mayQuote && live ? (
        <>
          <Field label="Quote (₹)" error={shown === row.id ? quoteError(quotes[row.id] ?? '') : undefined}><input inputMode="numeric" value={quotes[row.id] ?? ''} onChange={event => setQuotes({ ...quotes, [row.id]: event.target.value })} /></Field>
          <Button size="sm" variant="primary" busy={busy} onClick={() => { setShown(row.id); if (!quoteError(quotes[row.id] ?? '')) void run(() => designChangeQuote(row.id, Number(quotes[row.id]))) }}>Send quote</Button>
        </>
      ) : row.status === 'quoted' && mayRespond && live ? (
        <>
          <Button size="sm" variant="primary" busy={busy} onClick={() => void run(() => designChangeRespond(row.id, 'approve', 'Approved on behalf of the buyer'))}>Approve for buyer</Button>
          <Button size="sm" busy={busy} onClick={() => void run(() => designChangeRespond(row.id, 'reject', 'Rejected on behalf of the buyer'))}>Reject</Button>
        </>
      ) : '—',
    },
  ]
  return (
    <Panel title="Design changes">
      {error && <Banner tone="bad">{error}</Banner>}
      <DataList rows={rows} columns={columns} rowKey={row => row.id} loading={loading} label="Design changes"
        error={failed ? { message: 'Could not load design changes.', onRetry: () => window.location.reload() } : undefined}
        empty={{ message: 'No design changes requested.' }} />
      {live && (
        <>
          <Field label="New design change request" required><textarea value={description} maxLength={1000} onChange={event => setDescription(event.target.value)} /></Field>
          <Button variant="primary" busy={busy} disabled={!description.trim()} onClick={() => void request()}>Log request</Button>
        </>
      )}
    </Panel>
  )
}
