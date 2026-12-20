export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div className="login-err" role="alert" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}><span>{message}</span><button type="button" className="btn" onClick={onRetry}>Retry</button></div>
}
