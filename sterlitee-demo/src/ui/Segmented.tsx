import type { ReactNode } from 'react'
import './controls.css'

export type SegmentedProps<TId extends string> = {
  options: { id: TId; label: string; icon?: ReactNode }[]
  value: TId
  onChange: (id: TId) => void
  label: string
  disabled?: boolean
}

export function Segmented<TId extends string>({ options, value, onChange, label, disabled }: SegmentedProps<TId>) {
  return (
    <div className="seg ds-seg" role="group" aria-label={label}>
      {options.map(option => (
        <button key={option.id} type="button" disabled={disabled} aria-pressed={option.id === value} className={option.id === value ? 'on' : ''} onClick={() => onChange(option.id)}>{option.icon}{option.label}</button>
      ))}
    </div>
  )
}
