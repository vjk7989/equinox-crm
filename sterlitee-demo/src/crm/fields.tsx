import { useId, useState } from 'react'

export function CommitInput({ value, type = 'text', maxLength, label, disabled, placeholder, error, warning, inputMode, normalize, min: minimum, max: maximum, required, onCommit }: { required?: boolean; min?: string; max?: string; value: string; type?: string; maxLength?: number; label: string; disabled?: boolean; placeholder?: string; error?: string; warning?: string; inputMode?: 'numeric' | 'tel'; normalize?: (value: string) => string; onCommit: (value: string) => void }) {
  const [draft, setDraft] = useState(value)
  const errorId = useId()
  const commit = () => { if (draft !== value) onCommit(draft) }
  return <label className="in"><span>{label}</span><input type={type} maxLength={maxLength} min={type === 'number' ? 1 : minimum} max={maximum} value={draft} disabled={disabled} placeholder={placeholder} inputMode={inputMode} enterKeyHint="next" autoCapitalize={type === 'email' ? 'off' : undefined} autoCorrect={type === 'email' ? 'off' : undefined} aria-invalid={error ? true : undefined} aria-required={required || undefined} aria-describedby={error ? errorId : undefined} onChange={event => setDraft(normalize ? normalize(event.target.value) : event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />{error && <small className="ds-error" role="alert" id={errorId}>{error}</small>}{!error && warning && <em className="muted">{warning}</em>}</label>
}
