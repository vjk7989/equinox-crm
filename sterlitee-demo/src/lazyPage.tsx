import { lazy, Suspense, useState, type ComponentType } from 'react'
import { TopBar } from './ui'
import { LoadError } from './ui/LoadError'
import { SkeletonRows } from './ui/Skeleton'
import { UnlessUpdated } from './UpdateBar'

const RELOADED = 'chunk-reloaded'
// The entry script's own URL: its hash changes with every deploy.
const BUILD = import.meta.url

// One automatic reload per build, so a stale chunk can never loop, yet a tab open over two deploys recovers twice.
// Offline, a reload would lose the app.
export function reloadOnce(): boolean {
  try {
    if (navigator.onLine === false || sessionStorage.getItem(RELOADED) === BUILD) return false
    sessionStorage.setItem(RELOADED, BUILD)
    location.reload()
    return true
  } catch {
    return false
  }
}

export function retryIfOnline(retry: () => void): boolean {
  if (navigator.onLine === false) return false
  retry()
  return true
}

export function RetryError(props: { message: string; onRetry: () => void }) {
  const [offline, setOffline] = useState(false)
  const retry = () => setOffline(!retryIfOnline(props.onRetry))
  if (offline) return <LoadError message="This device is offline. Reconnect, then press Retry." onRetry={retry} />
  return <LoadError message={props.message} onRetry={retry} />
}

// For lazy() whose caller has its own Suspense: the same one reload, then the error boundary.
export function reloadOnStale(error: unknown): Promise<never> {
  if (reloadOnce()) return new Promise<never>(() => {})
  throw error
}

// title: the page's own top bar, drawn while its chunk is not there; omit where a parent already draws one.
export function lazyPage<P extends object>(load: () => Promise<ComponentType<P>>, title?: string) {
  const bar = title === undefined ? null : <TopBar title={title} />
  // Browsers may remember a failed import, so Retry reloads the page.
  const failed = () => <>{bar}<div className="pad"><UnlessUpdated><RetryError message="This page could not load." onRetry={() => location.reload()} /></UnlessUpdated></div></>
  const Page = lazy(() => load().then(
    page => ({ default: page as ComponentType<any> }),
    () => reloadOnce() ? new Promise<never>(() => {}) : { default: failed as ComponentType<any> },
  ))
  const fallback = <>{bar}<div className="pad"><SkeletonRows /></div></>
  return function LazyPage(props: P) {
    return <Suspense fallback={fallback}><Page {...props} /></Suspense>
  }
}
