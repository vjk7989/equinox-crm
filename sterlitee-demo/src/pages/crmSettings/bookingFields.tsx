import '../../styles/bookings.css'
import type { ReactNode } from 'react'
import { Field } from '../../ui/Field'

// Small controls shared by the booking settings sections.
export function TextField({ label, value, onChange, maxLength, required, hint, error, multiline }: { label: string; value: string; onChange: (value: string) => void; maxLength?: number; required?: boolean; hint?: string; error?: string; multiline?: boolean }) {
  return (
    <Field label={label} required={required} hint={hint} error={error}>
      {multiline ? <textarea rows={3} value={value} maxLength={maxLength} onChange={event => onChange(event.target.value)} /> : <input value={value} maxLength={maxLength} onChange={event => onChange(event.target.value)} />}
    </Field>
  )
}

export const Toggle = ({ label, checked, onChange, disabled }: { label: ReactNode; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean }) => (
  <label className="hr-check"><input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} />{label}</label>
)

// Whole numbers typed as text, so a half-typed value is not rewritten under the cursor.
export function NumberField({ label, value, onChange, hint, error, required }: { label: string; value: string; onChange: (value: string) => void; hint?: string; error?: string; required?: boolean }) {
  return <Field label={label} hint={hint} error={error} required={required}><input inputMode="numeric" value={value} onChange={event => onChange(event.target.value)} /></Field>
}
