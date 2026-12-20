import { useId } from 'react'
import './controls.css'

export type SelectProps = {
  label: string
  options: { value: string; label: string }[]
  value: string
  onChange: (value: string) => void
  compact?: boolean
  hideLabel?: boolean
  disabled?: boolean
}

export function Select({ label, options, value, onChange, compact = false, hideLabel = false, disabled }: SelectProps) {
  const id = useId()
  return (
    <div className={'ds-select' + (compact ? ' compact' : '')}>
      <label htmlFor={id} className={hideLabel ? 'ds-sr-only' : undefined}>{label}</label>
      <select id={id} value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </div>
  )
}
