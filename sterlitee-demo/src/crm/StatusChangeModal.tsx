import { useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { useSubmit } from './useSubmit'
import type { ConfigItem } from '../../functions/src/crm/listsLib'
import type { LossChoice } from './lossReason'

const MIN_NOTE = 5
const MAX_NOTE = 1000

type StatusChangeModalProps = { title: string; from: ReactNode; to: ReactNode; required: boolean; onSave: (note: string, loss: LossChoice | null) => Promise<void>; onCancel: () => void; lossReasons?: ConfigItem[]; competitors?: ConfigItem[] }

export function StatusChangeModal({ title, from, to, required, onSave, onCancel, lossReasons, competitors = [] }: StatusChangeModalProps) {
  const [note, setNote] = useState('')
  const { busy, error: saveError, submit } = useSubmit()
  const [error, setError] = useState('')
  const [reason, setReason] = useState('')
  const [competitor, setCompetitor] = useState('')
  const asksLoss = Boolean(lossReasons?.length)
  const save = async () => {
    const clean = note.trim()
    if (required && clean.length < MIN_NOTE) return setError(`Add a note of at least ${MIN_NOTE} characters`)
    if (asksLoss && !reason) return setError('Pick a loss reason')
    await submit(() => onSave(clean, asksLoss ? { reason, competitor } : null))
  }
  return (
    <div className="ov" onMouseDown={busy ? undefined : onCancel}>
      <div className="modal" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h">{title}<button className="ico" disabled={busy} onClick={onCancel}><X size={16} /></button></div>
        <div className="mo-b one">
          <div className="tl-move">{from}<span>→</span>{to}</div>
          {asksLoss && <label className="in"><span>Loss reason</span>
            <select aria-label="Loss reason" value={reason} onChange={event => { setReason(event.target.value); setError('') }}><option value="">— Select —</option>{lossReasons!.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>}
          {asksLoss && competitors.length > 0 && <label className="in"><span>Competitor (optional)</span>
            <select aria-label="Competitor" value={competitor} onChange={event => setCompetitor(event.target.value)}><option value="">— None —</option>{competitors.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>}
          <label className="in"><span>Note{required ? '' : ' (optional)'}</span>
            <textarea autoFocus enterKeyHint="done" rows={4} maxLength={MAX_NOTE} value={note} placeholder="What happened? e.g. Client confirmed visit on Saturday with family" onChange={event => { setNote(event.target.value); setError('') }} /></label>
          {(error || saveError) && <em className="err">{error || saveError}</em>}
        </div>
        <div className="mo-f"><button className="btn" disabled={busy} onClick={onCancel}>Cancel</button><button className="btn pri" disabled={busy} onClick={save}>{busy ? 'Saving…' : saveError ? 'Retry' : 'Save'}</button></div>
      </div>
    </div>
  )
}
