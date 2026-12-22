import { useMemo, useState } from 'react'
import { ConfirmDialog, Dialog } from '../ui/Dialog'
import { EmptyState } from '../ui/EmptyState'
import { maskName, maskPhone, ownNumbers, usePhoneMasked } from './mask'
import { findMergeCandidates, mergeLeads, mergePreview } from './mergeLeadsClient'

type Row = Record<string, unknown>
export type MergeLeadsDialogProps = {
  primary: Row
  leads: Row[]
  notify: (message: string) => void
  onClose: () => void
  onMerged: () => void
}

const show = (value: unknown) => (value === undefined || value === null || value === '' ? '-' : typeof value === 'object' ? JSON.stringify(value) : String(value))

// Admin only (the caller decides who sees the button). The server keeps the primary lead and archives the other; nothing is deleted.
export function MergeLeadsDialog({ primary, leads, notify, onClose, onMerged }: MergeLeadsDialogProps) {
  const [search, setSearch] = useState('')
  const masked = usePhoneMasked()
  // Phone fields are masked whole; other fields only where they quote the lead's own number.
  const shown = (lead: Row, key: string, value: unknown) => (masked && /phone|mobile/i.test(key) ? maskPhone(show(value)) : maskName(masked, ownNumbers(masked, lead.phone, lead.altPhone, lead.cpPhone).hide(show(value))))
  const label = (lead: Row) => `${shown(lead, 'name', lead.name)} (${show(lead.id)})${lead.phone ? ' - ' + shown(lead, 'phone', lead.phone) : ''}`
  const [other, setOther] = useState<Row | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const found = useMemo(() => findMergeCandidates(leads, String(primary.id), search), [leads, primary.id, search])
  const preview = useMemo(() => (other ? mergePreview(primary, other) : []), [primary, other])

  const run = async () => {
    if (!other) return
    setBusy(true)
    const result = await mergeLeads(String(primary.id), String(other.id))
    setBusy(false)
    setConfirming(false)
    if (!result.ok) { notify(result.error); return }
    notify(`Merged ${show(other.name)} into ${show(primary.name)}`)
    onMerged()
  }

  return (
    <>
      <Dialog title="Merge another lead into this one" onClose={onClose} busy={busy} size="wide" dirty={false}
        footer={<><button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button><button type="button" className="btn pri danger" disabled={!other || busy} onClick={() => setConfirming(true)}>Merge leads</button></>}>
        <p className="hr-muted">This lead ({label(primary)}) is kept. Its visits, tasks, deals and history take in the other lead's; blank fields are filled from it.</p>
        <label className="cset-field"><span>Find the other lead (name, phone, email or id)</span><input value={search} onChange={event => { setSearch(event.target.value); setOther(null) }} /></label>
        {!other && search.trim().length >= 2 && (found.length === 0
          ? <EmptyState message="No other lead matches" />
          : <div className="cset-list">{found.map(lead => <button type="button" className="btn" key={String(lead.id)} onClick={() => setOther(lead)}>{label(lead)}</button>)}</div>)}
        {other && (
          <>
            <p><b>Other lead:</b> {label(other)} <button type="button" className="btn" onClick={() => setOther(null)}>Change</button></p>
            <table className="tbl">
              <thead><tr><th>Field</th><th>Kept lead</th><th>Other lead</th><th>Result</th></tr></thead>
              <tbody>{preview.map(row => <tr key={row.key}><td>{row.key}</td><td>{shown(primary, row.key, row.primary)}</td><td>{shown(other, row.key, row.other)}</td><td>{row.winner === 'other' ? 'Other lead fills the blank' : 'Kept lead'}</td></tr>)}</tbody>
            </table>
          </>
        )}
      </Dialog>
      {confirming && other && (
        <ConfirmDialog top destructive busy={busy} title="Merge these leads?" confirmLabel="Merge leads"
          body={<>{label(other)} will be archived and its visits, tasks, deals and history moved to {label(primary)}. Nothing is deleted, but moving them back is manual.</>}
          onConfirm={() => { void run() }} onCancel={() => setConfirming(false)} />
      )}
    </>
  )
}
