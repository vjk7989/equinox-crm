import { useState } from 'react'
import { fmtDate, fmtDT, istDate } from '../../data/util'
import { Badge } from '../../ui/Badge'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/Dialog'
import { DataList, type DataColumn } from '../../ui/DataList'
import { Field } from '../../ui/Field'
import { Panel } from '../../ui/Panel'
import { can, handoverPossess, handoverSetItem, progressOf, stepViews, underDlp, useAction, type PanelProps, type StepView } from './documentsClient'

export function HandoverPanel({ booking, settings, role }: PanelProps) {
  const handover = (booking.handover ?? {}) as Record<string, any>
  const items = stepViews(settings.lists.handoverItems, handover)
  const { done, total } = progressOf(items)
  const today = istDate(new Date().toISOString())
  const [date, setDate] = useState(today)
  const [asking, setAsking] = useState(false)
  const { busy, error, run } = useAction()
  const [letter, setLetter] = useState<{ url: string; kycWarning: boolean } | null>(null)
  const possessed = !!handover.possessionOn
  const mayEdit = can(role, settings, 'handover') && booking.status !== 'cancelled' && !possessed
  const needAll = settings.bookings.handover.requireChecklist
  const pending = items.filter(item => !item.done)
  const skipped = Array.isArray(handover.skippedItems) ? (handover.skippedItems as string[]) : []
  const labelOf = (id: string) => settings.lists.handoverItems.find(item => item.id === id)?.label ?? id
  const columns: DataColumn<StepView>[] = [
    { key: 'item', header: 'Item', render: row => row.label },
    { key: 'state', header: 'Status', render: row => (row.done ? <Badge tone="good">Done</Badge> : skipped.includes(row.id) ? <Badge tone="warn">Skipped</Badge> : <Badge tone="mute">Pending</Badge>) },
    { key: 'who', header: 'Who and when', render: row => (row.by ? `${row.by} · ${fmtDT(row.at)}` : '—') },
    { key: 'act', header: 'Action', render: row => (mayEdit ? <Button size="sm" busy={busy} onClick={() => void run(() => handoverSetItem(String(booking.id), row.id, !row.done))}>{row.done ? 'Undo' : 'Tick'}</Button> : '—') },
  ]
  const possess = async () => {
    setAsking(false)
    const result = await run(() => handoverPossess(String(booking.id), date))
    if (result) setLetter({ url: result.url, kycWarning: result.kycWarning })
  }
  const dlpEnds = String(handover.dlpEndsOn ?? '')
  const warranties = Object.entries((handover.warrantyEnds ?? {}) as Record<string, string>)
  return (
    <Panel title={`Handover (${done} of ${total})`}>
      {error && <Banner tone="bad">{error}</Banner>}
      <DataList rows={items} columns={columns} rowKey={row => row.id} label="Handover checklist" empty={{ message: 'No handover items are set up. An admin can add them in CRM Settings.' }} />
      {possessed ? (
        <>
          <Banner tone="good">Possession given on {fmtDate(handover.possessionOn)} by {String(handover.possessionBy ?? '')}.</Banner>
          {skipped.length > 0 && <Banner tone="warn">Possession was recorded with these items not ticked: {skipped.map(labelOf).join(', ')}.</Banner>}
          {dlpEnds && dlpEnds !== handover.possessionOn ? <p>Defect liability period: until {fmtDate(dlpEnds)} {underDlp(dlpEnds, today) ? <Badge tone="info">Under DLP</Badge> : <Badge tone="mute">DLP ended</Badge>}</p> : <p><Badge tone="mute">No DLP</Badge></p>}
          {warranties.map(([id, endsOn]) => <p key={id}>{settings.lists.warranties.find(item => item.id === id)?.label ?? id} warranty until {fmtDate(endsOn)}</p>)}
        </>
      ) : mayEdit && (
        <>
          {pending.length > 0 && needAll && <Banner tone="info">Tick every item before recording possession.</Banner>}
          <Field label="Possession date" required error={date > today ? 'The possession date cannot be in the future' : undefined}>
            <input type="date" value={date} max={today} onChange={event => setDate(event.target.value)} />
          </Field>
          <Button variant="primary" busy={busy} busyLabel="Recording…" disabled={!date || date > today || (pending.length > 0 && needAll)} onClick={() => (pending.length ? setAsking(true) : void possess())}>Record possession</Button>
        </>
      )}
      {letter && <Banner tone={letter.kycWarning ? 'warn' : 'good'}>Possession letter issued.{letter.kycWarning ? ' KYC is incomplete for this buyer.' : ''} <a href={letter.url} target="_blank" rel="noopener noreferrer">Open PDF</a></Banner>}
      {asking && <ConfirmDialog title="Record possession with items not ticked?" body={`These items will be recorded as skipped: ${pending.map(item => item.label).join(', ')}.`} confirmLabel="Record possession" onConfirm={() => void possess()} onCancel={() => setAsking(false)} />}
    </Panel>
  )
}
