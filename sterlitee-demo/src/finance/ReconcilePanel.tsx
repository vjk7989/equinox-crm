import { useState } from 'react'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList, type DataColumn } from '../ui/DataList'
import { Dialog, ConfirmDialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { Segmented } from '../ui/Segmented'
import { inr } from '../data/util'
import { LINE_VIEWS, candidateLabel, confirmLine, ignoreLine, lineCounts, linesIn, undoLine, type LineView, type Row } from './bankClient'

const rupees = (paise: number) => inr(paise / 100)

export type ReconcilePanelProps = { lines: Row[]; loading?: boolean; failed?: boolean; retry?: () => void; canAct?: boolean; onChanged?: (message: string) => void }

export function ReconcilePanel({ lines, loading, failed, retry, canAct = true, onChanged }: ReconcilePanelProps) {
  const [view, setView] = useState<LineView>('suggested')
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const [ignoring, setIgnoring] = useState<Row | null>(null)
  const [undoing, setUndoing] = useState<Row | null>(null)
  const counts = lineCounts(lines)
  const run = async (line: Row, work: () => Promise<{ ok: true } | { ok: false; error: string }>, message: string) => {
    setBusyId(line.id); setError('')
    const result = await work()
    setBusyId('')
    if (!result.ok) { setError(result.error); return }
    setIgnoring(null); setUndoing(null)
    onChanged?.(message)
  }
  const columns: DataColumn<Row>[] = [
    { key: 'date', header: 'Date', render: line => String(line.date ?? '') },
    { key: 'narration', header: 'Narration', render: line => <>{String(line.narration ?? '')}{line.reference ? ` (${String(line.reference)})` : ''}</> },
    { key: 'amount', header: 'Amount', render: line => <span className="num">{line.direction === 'debit' ? 'Dr ' : 'Cr '}{rupees(Number(line.amountPaise) || 0)}</span> },
    { key: 'match', header: 'Match', render: line => {
      if (line.status === 'matched') return <Badge tone="good">{candidateLabel(line.match)}</Badge>
      if (line.status === 'ignored') return <Badge tone="mute">Ignored</Badge>
      if (line.suggestion) return <Badge tone="info">{`Suggested: ${candidateLabel(line.suggestion.candidateId)}${line.suggestion.referenceHit ? ' (reference matches)' : ''}`}</Badge>
      return <Badge tone="warn">Unmatched</Badge>
    } },
    { key: 'act', header: 'Action', render: line => canAct && (
      <>
        {line.status === 'unmatched' && line.suggestion && <Button size="sm" variant="primary" busy={busyId === line.id} onClick={() => run(line, () => confirmLine(line.id, String(line.suggestion.candidateId)), 'Match confirmed.')}>Confirm</Button>}
        {line.status === 'unmatched' && <Button size="sm" disabled={busyId === line.id} onClick={() => setIgnoring(line)}>Ignore</Button>}
        {line.status !== 'unmatched' && <Button size="sm" disabled={busyId === line.id} onClick={() => setUndoing(line)}>Undo</Button>}
      </>
    ) },
  ]
  const error$ = failed && retry ? { message: 'Could not load bank lines', onRetry: retry } : undefined
  return (
    <div>
      <Segmented label="Show lines" value={view} onChange={setView} options={LINE_VIEWS.map(item => ({ id: item.id, label: `${item.label} (${counts[item.id]})` }))} />
      {error && <Banner tone="bad">{error}</Banner>}
      <DataList label="Bank lines" rows={linesIn(lines, view)} columns={columns} rowKey={line => line.id} loading={loading} error={error$} empty={{ message: `No ${view} lines.` }} />
      {ignoring && <IgnoreDialog line={ignoring} onClose={() => setIgnoring(null)} onSubmit={reason => run(ignoring, () => ignoreLine(ignoring.id, reason), 'Line ignored.')} />}
      {undoing && <ConfirmDialog title="Undo this line" body={`The line goes back to unmatched${undoing.status === 'matched' ? ' and the record is no longer reconciled' : ''}. The history keeps both steps.`} confirmLabel="Undo" busy={busyId === undoing.id} onCancel={() => setUndoing(null)} onConfirm={() => run(undoing, () => undoLine(undoing.id), 'Undone.')} />}
    </div>
  )
}

function IgnoreDialog({ line, onClose, onSubmit }: { line: Row; onClose: () => void; onSubmit: (reason: string) => void }) {
  const [reason, setReason] = useState('')
  return (
    <Dialog title="Ignore this line" onClose={onClose} footer={requestClose => (
      <>
        <Button onClick={requestClose}>Cancel</Button>
        <Button variant="primary" onClick={() => onSubmit(reason.trim())}>Ignore line</Button>
      </>
    )}>
      <p>{String(line.narration ?? '')}</p>
      <Field label="Reason"><textarea rows={2} value={reason} onChange={event => setReason(event.target.value)} /></Field>
    </Dialog>
  )
}
