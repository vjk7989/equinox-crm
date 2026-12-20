import './feedback.css'

// A list or page with nothing to show: say why, and offer the way forward.
export function EmptyState({ message, action }: { message: string; action?: { label: string; onClick: () => void } }) {
  return <div className="empty" role="status"><p>{message}</p>{action && <button type="button" className="btn pri empty-action" onClick={action.onClick}>{action.label}</button>}</div>
}
