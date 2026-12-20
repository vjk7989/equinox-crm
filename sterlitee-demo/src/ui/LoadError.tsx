import { Banner } from './Banner'

export function LoadError({ message, detail, onRetry }: { message: string; detail?: string; onRetry?: () => void }) {
  return <Banner tone="bad" action={onRetry ? { label: 'Retry', onClick: onRetry } : undefined}>{message}{detail && <small className="banner-detail">{detail}</small>}</Banner>
}
