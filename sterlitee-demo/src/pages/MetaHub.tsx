import type { ComponentProps } from 'react'
import { Tabs } from '../hr/hrUi'
import { TopBar } from '../ui'
import { Meta } from './Meta'
import { MetaAds } from './MetaAds'
import { MetaAlerts } from './MetaAlerts'
import { MetaCampaigns } from './MetaCampaigns'

const TABS: { id: 'leads' | 'campaigns' | 'alerts' | 'ads'; label: string }[] = [{ id: 'leads', label: 'Leads & forms' }, { id: 'campaigns', label: 'Campaigns' }, { id: 'alerts', label: 'Alerts' }, { id: 'ads', label: 'Ad stats' }]

type TabId = typeof TABS[number]['id']
// #/meta/<name> opens that tab; the names are the ones used in links.
const TAB_FOR_LINK: Record<string, TabId> = { forms: 'leads', campaigns: 'campaigns', stats: 'ads', alerts: 'alerts' }
const LINK_FOR_TAB: Record<TabId, string> = { leads: 'forms', campaigns: 'campaigns', ads: 'stats', alerts: 'alerts' }

export function MetaHub({ isAdmin = false, initialTab, ...props }: ComponentProps<typeof Meta> & { isAdmin?: boolean; initialTab?: string }) {
  // The URL is the source of truth: App remounts this page when the hash changes.
  const tab: TabId = initialTab && Object.prototype.hasOwnProperty.call(TAB_FOR_LINK, initialTab) ? TAB_FOR_LINK[initialTab] : 'leads'
  return (
    <>
      <TopBar title="Meta Ads" />
      <div className="pad" style={{ paddingBottom: 0 }}><Tabs tabs={TABS} active={tab} onChange={id => { location.hash = '#/meta/' + LINK_FOR_TAB[id] }} label="Meta sections" /></div>
      {tab === 'leads' && <Meta {...props} />}
      {tab === 'campaigns' && <MetaCampaigns notify={props.notify} isAdmin={isAdmin} />}
      {tab === 'alerts' && <MetaAlerts isAdmin={isAdmin} />}
      {tab === 'ads' && <MetaAds />}
    </>
  )
}
