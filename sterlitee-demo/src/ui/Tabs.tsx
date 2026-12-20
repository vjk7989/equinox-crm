import { useRef } from 'react'
import type { KeyboardEvent } from 'react'
import './controls.css'

export type TabsProps<TId extends string> = {
  tabs: { id: TId; label: string; count?: number; alert?: boolean }[]
  active: TId
  onChange: (id: TId) => void
  label: string
}

// Index to move to for an arrow, Home or End key; null for any other key.
export function nextTabIndex(key: string, index: number, length: number): number | null {
  if (length <= 0) return null
  if (key === 'ArrowRight') return (index + 1) % length
  if (key === 'ArrowLeft') return (index - 1 + length) % length
  if (key === 'Home') return 0
  if (key === 'End') return length - 1
  return null
}

export function Tabs<TId extends string>({ tabs, active, onChange, label }: TabsProps<TId>) {
  const focusIndex = Math.max(0, tabs.findIndex(tab => tab.id === active))
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const next = nextTabIndex(event.key, index, tabs.length)
    if (next === null) return
    event.preventDefault()
    onChange(tabs[next].id)
    buttons.current[next]?.focus()
  }
  return (
    <div className="ds-tabs" role="tablist" aria-label={label}>
      {tabs.map((tab, index) => (
        <button key={tab.id} ref={element => { buttons.current[index] = element }} type="button" role="tab" aria-selected={tab.id === active} tabIndex={index === focusIndex ? 0 : -1} className={tab.id === active ? 'on' : ''} onClick={() => onChange(tab.id)} onKeyDown={event => onKeyDown(event, index)}>
          {tab.label}
          {tab.count !== undefined && <span className="ds-tab-count">{tab.count}</span>}
          {tab.alert && <i className="ds-tab-dot" role="img" aria-label="Needs attention" />}
        </button>
      ))}
    </div>
  )
}
