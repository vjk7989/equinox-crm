import { useState } from 'react'

export function CommitInput({ value, type = 'text', maxLength, label, disabled, onCommit }: { value: string; type?: string; maxLength?: number; label: string; disabled?: boolean; onCommit: (value: string) => void }) {
  const [draft, setDraft] = useState(value)
  const commit = () => { if (draft !== value) onCommit(draft) }
  return <label className="in"><span>{label}</span><input type={type} maxLength={maxLength} min={type === 'number' ? 1 : undefined} value={draft} disabled={disabled} onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} /></label>
}
