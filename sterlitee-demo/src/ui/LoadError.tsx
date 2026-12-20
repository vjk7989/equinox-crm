import { Banner } from './Banner'

export function LoadError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return <Banner tone="bad" action={onRetry ? { label: 'Retry', onClick: onRetry } : undefined}>{message}</Banner>
}
