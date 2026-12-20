import { cloneElement, isValidElement, useId } from 'react'
import type { ReactElement, ReactNode } from 'react'
import './controls.css'

export type FieldProps = { label: string; error?: string; hint?: string; required?: boolean; children: ReactElement }

export function Field({ label, error, hint, required = false, children }: FieldProps) {
  const id = useId()
  const hintId = hint ? `${id}-hint` : undefined
  const errorId = error ? `${id}-error` : undefined
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined
  const control: ReactNode = isValidElement<Record<string, unknown>>(children)
    ? cloneElement(children, { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy, 'aria-required': required || undefined })
    : children
  return (
    <div className={'ds-field' + (error ? ' has-error' : '')}>
      <label htmlFor={id}>{label}{!required && <em className="ds-optional"> (optional)</em>}</label>
      {control}
      {hint && <small id={hintId} className="ds-hint">{hint}</small>}
      {error && <small id={errorId} className="ds-error" role="alert">{error}</small>}
    </div>
  )
}
