import { useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { useSubmit } from './useSubmit'

const MIN_NOTE = 5
const MAX_NOTE = 1000

type StatusChangeModalProps = { title: string; from: ReactNode; to: ReactNode; required: boolean; onSave: (note: string) => Promise<void>; onCancel: () => void }

export function StatusChangeModal({ title, from, to, required, onSave, onCancel }: StatusChangeModalProps) {
  const [note, setNote] = useState('')
  const { busy, error: saveError, submit } = useSubmit()
  const [error, setError] = useState('')
  const save = async () => {
    const clean = note.trim()
    if (required && clean.length < MIN_NOTE) return setError(`Add a note of at least ${MIN_NOTE} characters`)
    await submit(() => onSave(clean))
  }
  return (
    <div className="ov" onMouseDown={busy ? undefined : onCancel}>
      <div className="modal" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h">{title}<button className="ico" disabled={busy} onClick={onCancel}><X size={16} /></button></div>
        <div className="mo-b one">
          <div className="tl-move">{from}<span>→</span>{to}</div>
          <label className="in"><span>Note{required ? '' : ' (optional)'}</span>
            <textarea autoFocus enterKeyHint="done" rows={4} maxLength={MAX_NOTE} value={note} placeholder="What happened? e.g. Client confirmed visit on Saturday with family" onChange={event => { setNote(event.target.value); setError('') }} /></label>
          {(error || saveError) && <em className="err">{error || saveError}</em>}
        </div>
        <div className="mo-f"><button className="btn" disabled={busy} onClick={onCancel}>Cancel</button><button className="btn pri" disabled={busy} onClick={save}>{busy ? 'Saving…' : saveError ? 'Retry' : 'Save'}</button></div>
      </div>
    </div>
  )
}
