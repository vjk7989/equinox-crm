import { useEffect, useRef, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import type { PrivacySettings } from '../../functions/src/privacy/privacyLib'
import { TopBar } from '../ui'
import { Banner } from '../ui/Banner'
import { SkeletonRows } from '../ui/Skeleton'
import { Tabs } from '../ui/Tabs'
import { ConsentPanel } from './ConsentPanel'
import { ErasePanel } from './ErasePanel'
import { privacyCall } from './privacyClient'
import { PrivacySettingsPanel } from './PrivacySettingsPanel'
import { RetentionPanel } from './RetentionPanel'
import './privacy.css'

type Tab = 'erase' | 'consent' | 'retention' | 'settings'
type Stored = { settings: PrivacySettings; version: number }

export function Privacy({ email, roleId, roles }: { email: string; roleId: string; roles: { id: string; label: string }[] }) {
  const [stored, setStored] = useState<Stored | null>(null)
  const [error, setError] = useState('')
  const [denied, setDenied] = useState(false)
  const [tab, setTab] = useState<Tab>('erase')
  const [reload, setReload] = useState(0)
  // Saving remounts the settings panel, which then takes focus back to its Save button.
  const [saved, setSaved] = useState(false)
  const page = useRef<HTMLDivElement>(null)
  // The server decides who may use privacy tools; its refusal is the whole page for everyone else.
  useEffect(() => {
    let current = true
    privacyCall<Stored>('privacySettingsGet').then(result => { if (current) { setStored(result); setError('') } }, (failure: Error & { denied?: boolean }) => { if (!current) return; if (failure.denied) setDenied(true); else setError(failure.message) })
    return () => { current = false }
  }, [reload])
  return (<>
    <TopBar title="Privacy" icon={<ShieldCheck size={16} />} />
    <div className="pad privacy-page" ref={page} tabIndex={-1}>
      {error && <Banner tone="bad" action={{ label: 'Retry', onClick: () => { page.current?.focus(); setReload(count => count + 1) } }}>{error}</Banner>}
      {denied && <Banner tone="info">Not permitted to use privacy tools yet. An admin can add your role under Privacy, Settings.</Banner>}
      {!stored && !error && !denied && <SkeletonRows />}
      {stored && <>
        <Tabs label="Privacy views" active={tab} onChange={next => { setSaved(false); setTab(next) }} tabs={[{ id: 'erase', label: 'Erase' }, { id: 'consent', label: 'Consent' }, { id: 'retention', label: 'Retention' }, ...(roleId === 'admin' ? [{ id: 'settings' as const, label: 'Settings' }] : [])]} />
        {tab === 'erase' && <ErasePanel email={email} roleId={roleId} />}
        {tab === 'consent' && <ConsentPanel />}
        {tab === 'retention' && <RetentionPanel />}
        {tab === 'settings' && <PrivacySettingsPanel key={stored.version} settings={stored.settings} version={stored.version} roles={roles} saved={saved} onSaved={() => { setSaved(true); setReload(count => count + 1) }} />}
      </>}
    </div>
  </>)
}
