import { useEffect, useState } from 'react'
import { HardHat } from 'lucide-react'
import '../styles/crm-settings.css'
import '../styles/hr.css'
import type { Staff } from '../crm/staff'
import { TopBar } from '../ui'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Tabs } from '../ui/Tabs'
import { useKeptFocus } from '../ui/useKeptFocus'
import { useSite } from './conClient'
import { ConSettingsPanel } from './ConSettingsPanel'
import './construction.css'
import { DailyReport } from './DailyReport'
import { Drawings } from './Drawings'
import { expireDrafts, readDraft, writeDraft } from './drafts'
import { Inspections } from './Inspections'
import { Schedule } from './Schedule'
import { SiteTasks } from './SiteTasks'
import { Snags } from './Snags'
import { Select } from './siteUi'

type Tab = 'report' | 'inspections' | 'snags' | 'schedule' | 'drawings' | 'tasks' | 'settings'
const TABS: { id: Tab; label: string }[] = [{ id: 'report', label: 'Daily report' }, { id: 'inspections', label: 'Inspections' }, { id: 'snags', label: 'Snags' }, { id: 'schedule', label: 'Schedule' }, { id: 'drawings', label: 'Drawings' }, { id: 'tasks', label: 'Tasks' }]

// The site pages, made for a phone. The server decides who may see and change them.
export function Construction({ email, isAdmin, staff = [], roles = [] }: { email: string; isAdmin: boolean; staff?: Staff[]; roles?: { id: string; label: string }[] }) {
  const page = useKeptFocus<HTMLDivElement>()
  const [projectId, setProjectId] = useState('')
  const [tab, setTab] = useState<Tab>('report')
  // The choices come without a project; the site itself with one.
  const base = useSite(email, '')
  const site = useSite(email, projectId)
  // Old unsent entries go before any form can open one.
  const [expired, setExpired] = useState<number | null>(null)
  const draftDays = base.data?.settings.draftDays
  useEffect(() => {
    if (!draftDays) return
    let current = true
    expireDrafts(email, draftDays).then(count => { if (current) setExpired(count) }, () => { if (current) setExpired(0) })
    return () => { current = false }
  }, [email, draftDays])
  const projectKey = `${email}|project`
  useEffect(() => {
    let current = true
    readDraft<string>(projectKey).then(last => { if (current && last) setProjectId(chosen => chosen || last) }, () => {})
    return () => { current = false }
  }, [projectKey])
  const choose = (id: string) => { setProjectId(id); void writeDraft(projectKey, id).catch(() => {}) }
  const data = projectId ? site.data : null
  const error = base.error || site.error
  const refresh = () => { base.refresh(); site.refresh() }
  const shared = data && { site: data, projectId, email, refresh: site.refresh }
  return (<>
    <TopBar title="Construction" icon={<HardHat size={16} />} />
    <div ref={page} className="pad con" tabIndex={-1}>
      {error && <><Banner tone="bad">{error === 'You do not have access to construction' ? `${error}. An admin can add your role under Construction, Settings.` : error}</Banner><Button onClick={refresh}>Try again</Button></>}
      {!!expired && <Banner tone="warn">{expired} unsent {expired > 1 ? 'entries' : 'entry'} older than {draftDays} days {expired > 1 ? 'were' : 'was'} removed from this phone.</Banner>}
      {!base.data || expired === null ? !error && <p className="muted">Loading…</p> : <>
        <Select label="Project" required value={projectId} items={base.data.projects} onChange={choose} />
        <Tabs label="Construction views" active={tab} onChange={setTab} tabs={isAdmin ? [...TABS, { id: 'settings', label: 'Settings' }] : TABS} />
        {tab === 'settings' && <ConSettingsPanel site={base.data} roles={roles} refresh={refresh} />}
        {tab !== 'settings' && projectId && !data && !error && <p className="muted">Loading…</p>}
        {shared && <div key={projectId} className="con-stack">
          {tab === 'report' && <DailyReport {...shared} isAdmin={isAdmin} />}
          {tab === 'inspections' && <Inspections {...shared} />}
          {tab === 'snags' && <Snags {...shared} />}
          {tab === 'schedule' && <Schedule {...shared} />}
          {tab === 'drawings' && <Drawings {...shared} />}
          {tab === 'tasks' && <SiteTasks {...shared} staff={staff} />}
        </div>}
      </>}
    </div>
  </>)
}
