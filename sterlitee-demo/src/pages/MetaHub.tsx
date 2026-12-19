import { useState, type ComponentProps } from 'react'
import { Meta } from './Meta'
import { MetaAds } from './MetaAds'
import { MetaAlerts } from './MetaAlerts'
import { MetaCampaigns } from './MetaCampaigns'

const TABS = [{ id: 'leads', label: 'Leads & forms' }, { id: 'campaigns', label: 'Campaigns' }, { id: 'alerts', label: 'Alerts' }, { id: 'ads', label: 'Ad stats' }] as const

type TabId = typeof TABS[number]['id']
// #/meta/<name> opens that tab; the names are the ones used in links.
const TAB_FOR_LINK: Record<string, TabId> = { forms: 'leads', campaigns: 'campaigns', stats: 'ads', alerts: 'alerts' }

export function MetaHub({ isAdmin = false, initialTab, ...props }: ComponentProps<typeof Meta> & { isAdmin?: boolean; initialTab?: string }) {
  const [tab, setTab] = useState<TabId>(() => (initialTab && Object.prototype.hasOwnProperty.call(TAB_FOR_LINK, initialTab) ? TAB_FOR_LINK[initialTab] : 'leads'))
  return (
    <>
      <div className="seg" role="group" aria-label="Meta sections">{TABS.map(item => <button key={item.id} type="button" className={tab === item.id ? 'on' : ''} onClick={() => setTab(item.id)}>{item.label}</button>)}</div>
      {tab === 'leads' && <Meta {...props} />}
      {tab === 'campaigns' && <MetaCampaigns notify={props.notify} isAdmin={isAdmin} />}
      {tab === 'alerts' && <MetaAlerts isAdmin={isAdmin} />}
      {tab === 'ads' && <MetaAds />}
    </>
  )
}
