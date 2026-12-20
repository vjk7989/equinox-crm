import type { ReactNode } from 'react'
import './controls.css'

// `search` is the one addition to the spec's props: on phones it gets its own full-width row, and `children` scroll sideways below it.
export type FilterBarProps = { label?: string; search?: ReactNode; children?: ReactNode }

export function FilterBar({ label = 'Filters', search, children }: FilterBarProps) {
  return (
    <div className="ds-filters" role="group" aria-label={label}>
      {search && <div className="ds-filters-search">{search}</div>}
      <div className="ds-filters-row">{children}</div>
    </div>
  )
}
