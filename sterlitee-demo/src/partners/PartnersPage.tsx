import { useState } from 'react'
import { mayFinance } from '../../functions/src/crm/financeSettingsLib'
import { useCrmSettings } from '../crm/crmSettings'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'
import { DataList, type DataColumn } from '../ui/DataList'
import { EmptyState } from '../ui/EmptyState'
import { Field } from '../ui/Field'
import { FilterBar } from '../ui/FilterBar'
import { LoadError } from '../ui/LoadError'
import { Segmented } from '../ui/Segmented'
import { SkeletonRows } from '../ui/Skeleton'
import { PartnerDetail } from './PartnerDetail'
import { RankingPanel } from './RankingPanel'
import { PartnerFormDialog } from './PartnerDialogs'
import { KIND_LABEL, STATUS_BADGE, usePartners, usePartnerSettings, worstExpiry, type Partner, type PartnerKind } from './partnersClient'

type Row = Record<string, any>
export type PartnersPageProps = { roleId: string; leads: Row[]; notify: (message: string) => void }

export type KindFilter = 'all' | PartnerKind
const KINDS: { id: KindFilter; label: string }[] = [{ id: 'all', label: 'All' }, { id: 'cp', label: 'Channel partners' }, { id: 'agency', label: 'Agencies' }]

export function filterPartners(partners: Partner[], query: string, kind: KindFilter, archived: boolean): Partner[] {
  const needle = query.trim().toLowerCase()
  return partners
    .filter(partner => Boolean(partner.archived) === archived && (kind === 'all' || partner.kind === kind))
    .filter(partner => !needle || [partner.name, partner.pan, partner.gstin, partner.reraNo].some(value => String(value ?? '').toLowerCase().includes(needle)))
    .sort((a, b) => a.name.localeCompare(b.name))
}

const columnsFor = (alertDays: number[]): DataColumn<Partner>[] => [
  { key: 'name', header: 'Name', render: partner => partner.name },
  { key: 'kind', header: 'Type', render: partner => KIND_LABEL[partner.kind] },
  { key: 'status', header: 'Status', render: partner => <Badge tone={STATUS_BADGE[partner.status].tone}>{STATUS_BADGE[partner.status].label}</Badge> },
  { key: 'expiry', header: 'Expiry', render: partner => { const expiry = worstExpiry(partner, alertDays); return expiry ? <Badge tone={expiry.tone}>{expiry.label}</Badge> : '–' } },
  { key: 'rera', header: 'RERA number', render: partner => partner.reraNo || '–' },
]

export function PartnersPage({ roleId, leads, notify }: PartnersPageProps) {
  const { finance, lists } = useCrmSettings()
  const allowed = mayFinance(roleId, 'commission', finance)
  const partners = usePartners(allowed)
  const { settings, failed: settingsFailed, retry: retrySettings } = usePartnerSettings()
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<KindFilter>('all')
  const [archived, setArchived] = useState(false)
  const [openId, setOpenId] = useState('')
  const [adding, setAdding] = useState(false)
  const [view, setView] = useState<'register' | 'ranking'>('register')

  if (!allowed) return <EmptyState message="You don't have permission to see partners. An admin can give your role the commission permission." />
  if (partners.failed || settingsFailed) return <LoadError message="Couldn't load partners" onRetry={() => { partners.retry(); retrySettings() }} />
  if (partners.loading || !settings) return <SkeletonRows />

  const all = partners.rows as unknown as Partner[]
  const open = all.find(partner => partner.id === openId)
  if (open) return <PartnerDetail key={open.id} partner={open} settings={settings} leads={leads} notify={notify} onBack={() => setOpenId('')} />

  const registered = new Set(all.map(partner => partner.listItemId))
  const unlisted = lists.channelPartners.filter(item => !registered.has(item.id))
  const add = { label: 'Add partner', onClick: () => setAdding(true) }
  const rows = filterPartners(all, query, kind, archived)
  return (
    <div>
      <h2>Partners</h2>
      <Segmented label="View" options={[{ id: 'register', label: 'Partners' }, { id: 'ranking', label: 'Ranking' }]} value={view} onChange={setView} />
      {view === 'ranking' ? <RankingPanel /> : <>
      <FilterBar label="Partner filters" search={<Field label="Search partners"><input type="search" value={query} placeholder="Name, PAN, GSTIN or RERA" onChange={event => setQuery(event.target.value)} /></Field>}>
        <Segmented label="Type" options={KINDS} value={kind} onChange={setKind} />
        <label className="hr-check"><input type="checkbox" checked={archived} onChange={event => setArchived(event.target.checked)} />Show archived</label>
        <Button variant="primary" onClick={add.onClick}>{add.label}</Button>
      </FilterBar>
      <DataList label="Partners" columns={columnsFor(settings.alertDays)} rows={rows} rowKey={partner => partner.id} onOpen={partner => setOpenId(partner.id)}
        empty={all.length === 0 ? { message: 'No partners registered yet.', action: add } : { message: archived ? 'No archived partners match.' : 'No partners match.' }} />
      </>}
      {adding && <PartnerFormDialog unlisted={unlisted} onClose={() => setAdding(false)} onSaved={message => { setAdding(false); notify(message) }} />}
    </div>
  )
}
