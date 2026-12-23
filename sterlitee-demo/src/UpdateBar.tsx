import { useEffect, useState, type ReactNode } from 'react'
import { useOutdated, watchRelease } from './release'
import { Banner } from './ui/Banner'

const LATER_MS = 30 * 60_000

function UpdateNotice({ onLater }: { onLater?: () => void }) {
  return (
    <Banner tone="info" action={{ label: 'Reload', onClick: () => location.reload() }} second={onLater && { label: 'Later', onClick: onLater }}>
      The CRM was updated. Reload to continue with the new version.
    </Banner>
  )
}

// Never reloads by itself, and sits beside the page so typed text stays.
export function UpdateBar() {
  const outdated = useOutdated()
  const [later, setLater] = useState(false)
  useEffect(() => watchRelease(), [])
  useEffect(() => {
    if (!later) return
    const timer = setTimeout(() => setLater(false), LATER_MS)
    return () => clearTimeout(timer)
  }, [later])
  if (!outdated || later) return null
  return <div className="update-bar"><UpdateNotice onLater={() => setLater(true)} /></div>
}

// A failure screen in an outdated tab says why instead.
export function UnlessUpdated({ children }: { children: ReactNode }) {
  return useOutdated() ? <div className="update-inline"><UpdateNotice /></div> : <>{children}</>
}
