import { useEffect, useRef, useState } from 'react'
import { useMaskName } from '../crm/mask'
import { recordHash } from '../crm/recordConfig'
import { Banner } from '../ui/Banner'
import { Panel } from '../ui/Panel'
import { privacyCall } from './privacyClient'

type Due = { rules: { id: string; label: string; count: number; leads: { id: string; name: string }[] }[] }

export function RetentionPanel() {
  const mask = useMaskName()
  const [due, setDue] = useState<Due | null>(null)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const report = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let current = true
    privacyCall<Due>('privacyRetentionDue').then(result => { if (current) { setDue(result); setError('') } }, (failure: Error) => { if (current) setError(failure.message) })
    return () => { current = false }
  }, [reload])
  return (<Panel title="Due under the retention rules">
    <p className="muted">A report only. Nothing is changed.</p>
    <div ref={report} tabIndex={-1}>
    {error && <Banner tone="bad" action={{ label: 'Retry', onClick: () => { report.current?.focus(); setReload(count => count + 1) } }}>{error}</Banner>}
    {!due && !error && <p className="muted">Loading…</p>}
    {due && !due.rules.length && <p className="muted">No rule is switched on.</p>}
    {due?.rules.map(rule => <details key={rule.id}><summary>{rule.label}: {rule.count}</summary>
      {rule.leads.map(lead => <p key={lead.id}><a href={recordHash('leads', lead.id)}>{mask(lead.name) || 'No name'}</a></p>)}
      {rule.count > rule.leads.length && <p className="muted">Only the first {rule.leads.length} are shown.</p>}
    </details>)}
    </div>
  </Panel>)
}
