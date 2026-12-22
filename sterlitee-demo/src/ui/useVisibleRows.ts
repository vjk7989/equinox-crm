import { createElement, Fragment, useState } from 'react'
import { Button } from './Button'
import './controls.css'

const STEP = 50

// Draws long lists 50 rows at a time. All rows are already in the browser, so more() never calls the server.
// The limit survives live updates and filter changes; search, totals and CSV keep using the full list.
export function useVisibleRows<Row>(rows: Row[]) {
  const [limit, setLimit] = useState(STEP)
  return { visible: rows.slice(0, limit), remaining: Math.max(0, rows.length - limit), more: () => setLimit(current => current + STEP) }
}

type LoadMoreProps = { visible: unknown[]; remaining: number; more: () => void }

// Keep it mounted when nothing is left, so the last new count is still announced.
export function LoadMore({ visible, remaining, more }: LoadMoreProps) {
  const [used, setUsed] = useState(false)
  return createElement(Fragment, null,
    createElement('span', { className: 'ds-sr-only ds-more-status', role: 'status' }, used ? `Showing ${visible.length} of ${visible.length + remaining}` : ''),
    remaining > 0 && createElement('div', { className: 'ds-more' }, createElement(Button, { onClick: () => { setUsed(true); more() }, children: `Load more (${remaining} left)` })))
}
