import './feedback.css'

const ROW_WIDTHS = ['sk-w70', 'sk-w60', 'sk-w50', 'sk-w40']
const MAX_PLACEHOLDERS = 50
const clamp = (count: number) => Math.min(Math.max(0, Math.floor(count) || 0), MAX_PLACEHOLDERS)

// Placeholder shown until the first snapshot of a record collection arrives.
export function SkeletonRows({ rows = 8, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div className="sk" role="status" aria-busy="true" aria-label={label}>
      <span className="ds-sr-only">{label}</span>
      {Array.from({ length: clamp(rows) }, (_, index) => (
        <div key={index} className="sk-row">{ROW_WIDTHS.map(width => <div key={width} className={`sk-bar ${width}`} />)}</div>
      ))}
    </div>
  )
}

export function SkeletonCards({ cards = 6, label = 'Loading' }: { cards?: number; label?: string }) {
  return (
    <div className="sk sk-cards" role="status" aria-busy="true" aria-label={label}>
      <span className="ds-sr-only">{label}</span>
      {Array.from({ length: clamp(cards) }, (_, index) => (
        <div key={index} className="card sk-card"><div className="sk-bar sk-w60" /><div className="sk-bar sk-w40" /></div>
      ))}
    </div>
  )
}
