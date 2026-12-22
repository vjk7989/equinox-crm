import { useEffect, useState } from 'react'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'
import { DataList, type DataColumn } from '../ui/DataList'
import { Field } from '../ui/Field'
import { FilterBar } from '../ui/FilterBar'
import { LoadError } from '../ui/LoadError'
import { Panel } from '../ui/Panel'
import { Select } from '../ui/Select'
import { SkeletonRows } from '../ui/Skeleton'
import { StatTile } from '../ui/StatTile'
import { Tabs } from '../ui/Tabs'
import { useCrmSettings } from '../crm/crmSettings'
import { addMonths } from '../../functions/src/marketing/mktLib'
import { BudgetDialog, CampaignDialog, ConfirmDialog, ReallocationDialog, SpendDialog } from './MarketingDialogs'
import { UtmPanel } from './UtmPanel'
import { archiveCampaign, archiveSpend, loadReport, money, percentChange, thisMonth, type Budget, type Campaign, type Report, type SpendRow } from './marketingClient'
import '../styles/marketing.css'

type Tab = 'report' | 'spend' | 'budgets' | 'links'
const TABS: { id: Tab; label: string }[] = [{ id: 'report', label: 'Report' }, { id: 'spend', label: 'Spend and campaigns' }, { id: 'budgets', label: 'Budgets' }, { id: 'links', label: 'Link builder' }]

type MonthRow = Report['months'][number]
type ChannelRow = Report['channels'][number]
type SourceRow = Report['sources'][number]
type AgencyRow = Report['agencies'][number]
const num = (value: number | string) => <span className="num">{value}</span>
const amount = (paise: number | null) => num(money(paise))

const MONTH_COLUMNS: DataColumn<MonthRow>[] = [
  { key: 'month', header: 'Month', render: row => <>{row.month}{row.metaSpendSource === 'synced' && <> {row.metaDaysMissing ? <Badge tone="warn">Meta partly synced: {row.metaDaysMissing} days have no figure</Badge> : <Badge tone="good">Synced Meta spend</Badge>}</>}{row.metaSpendSource === 'typed' && <> <Badge tone="mute">Typed Meta spend</Badge></>}</> },
  { key: 'spend', header: 'Spend', render: row => amount(row.spendPaise) },
  { key: 'ignored', header: 'Meta entries ignored', render: row => (row.typedNotUsedPaise ? amount(row.typedNotUsedPaise) : '–') },
  { key: 'spendMom', header: 'Spend vs last month', render: row => num(percentChange(row.mom.spendPaise)) },
  { key: 'spendYoy', header: 'Spend vs last year', render: row => num(percentChange(row.yoy.spendPaise)) },
  { key: 'leads', header: 'Leads', render: row => num(row.leads) },
  { key: 'leadsMom', header: 'Leads vs last month', render: row => num(percentChange(row.mom.leads)) },
  { key: 'leadsYoy', header: 'Leads vs last year', render: row => num(percentChange(row.yoy.leads)) },
  { key: 'cpl', header: 'Cost per lead', render: row => amount(row.cplPaise) },
  { key: 'customers', header: 'Customers', render: row => num(row.customers) },
  { key: 'cac', header: 'Cost per customer', render: row => amount(row.cacPaise) },
  { key: 'revenue', header: 'Revenue', render: row => amount(row.revenuePaise) },
  { key: 'revenueMom', header: 'Revenue vs last month', render: row => num(percentChange(row.mom.revenuePaise)) },
  { key: 'revenueYoy', header: 'Revenue vs last year', render: row => num(percentChange(row.yoy.revenuePaise)) },
]
const CHANNEL_COLUMNS: DataColumn<ChannelRow>[] = [
  { key: 'label', header: 'Channel', render: row => row.label },
  { key: 'spend', header: 'Spend', render: row => amount(row.spendPaise) },
  { key: 'leads', header: 'Leads', render: row => num(row.leads) },
  { key: 'cpl', header: 'Cost per lead', render: row => amount(row.cplPaise) },
  { key: 'qualified', header: 'Qualified', render: row => num(row.qualified) },
  { key: 'cpq', header: 'Cost per qualified lead', render: row => amount(row.costPerQualifiedPaise) },
  { key: 'visits', header: 'Visits', render: row => num(row.visits) },
  { key: 'cpv', header: 'Cost per visit', render: row => amount(row.costPerVisitPaise) },
  { key: 'customers', header: 'Customers', render: row => num(row.customers) },
  { key: 'cac', header: 'Cost per customer', render: row => amount(row.cacPaise) },
  { key: 'revenue', header: 'Revenue', render: row => amount(row.revenuePaise) },
]
const SOURCE_COLUMNS: DataColumn<SourceRow>[] = [
  { key: 'label', header: 'First source', render: row => row.label },
  { key: 'leads', header: 'Leads', render: row => num(row.leads) },
  { key: 'qualified', header: 'Qualified', render: row => num(row.qualified) },
  { key: 'visits', header: 'Visits', render: row => num(row.visits) },
  { key: 'customers', header: 'Customers', render: row => num(row.customers) },
  { key: 'bookings', header: 'Bookings', render: row => num(row.bookings) },
  { key: 'revenue', header: 'Revenue', render: row => amount(row.revenuePaise) },
]
const AGENCY_COLUMNS: DataColumn<AgencyRow>[] = [
  { key: 'name', header: 'Agency', render: row => row.name },
  { key: 'spend', header: 'Spend', render: row => amount(row.spendPaise) },
]

function Bars({ title, items }: { title: string; items: { key: string; label: string; value: number }[] }) {
  const peak = Math.max(1, ...items.map(item => item.value))
  return (
    <Panel title={title}>
      <div className="mkt-bars">{items.map(item => <div className="fun" key={item.key}><span>{item.label}</span><progress className="fun-bar" aria-label={`${item.label}: ${money(item.value)}`} value={item.value} max={peak} /><b>{money(item.value)}</b></div>)}</div>
    </Panel>
  )
}

export function ReportView({ report, projectId }: { report: Report; projectId: string }) {
  const { totals, excluded } = report
  const left = [
    excluded.archivedLeads > 0 && `${excluded.archivedLeads} archived leads`,
    excluded.cancelledBookings > 0 && `${excluded.cancelledBookings} cancelled bookings. The dashboard still counts these, so its bookings and revenue can be higher than here.`,
    excluded.bookingsWithoutLead > 0 && `${excluded.bookingsWithoutLead} bookings whose lead is missing, archived or has no date, worth ${money(excluded.revenueWithoutLeadPaise)}`,
    excluded.typedNotUsedPaise > 0 && `${money(excluded.typedNotUsedPaise)} of typed or billed Meta spend, because the synced Meta figure is used for those months`,
    projectId !== '' && excluded.spendWithoutProjectPaise > 0 && `${money(excluded.spendWithoutProjectPaise)} of spend entered for no particular project`,
  ].filter((item): item is string => typeof item === 'string')
  return (
    <>
      <div className="stat-grid">
        <StatTile label="Spend" value={money(totals.spendPaise)} />
        <StatTile label="Leads" value={totals.leads} note={`Cost per lead ${money(totals.cplPaise)}`} />
        <StatTile label="Qualified" value={totals.qualified} note={`Cost each ${money(totals.costPerQualifiedPaise)}`} />
        <StatTile label="Visits" value={totals.visits} note={`Cost each ${money(totals.costPerVisitPaise)}`} />
        <StatTile label="Customers" value={totals.customers} note={`Cost each ${money(totals.cacPaise)}`} />
        <StatTile label="Revenue" value={money(totals.revenuePaise)} />
      </div>
      <p className="hr-muted">A lead counts in the month it arrived, and its visit, bookings and revenue count with it.{projectId !== '' && ' One project uses typed Meta spend, because synced Meta spend has no project.'}</p>
      <div className="grid2">
        <Bars title="Spend by month" items={report.months.map(row => ({ key: row.month, label: row.month, value: row.spendPaise }))} />
        <Bars title="Revenue by month" items={report.months.map(row => ({ key: row.month, label: row.month, value: row.revenuePaise }))} />
      </div>
      <Panel title="Month by month"><DataList label="Month by month" rows={report.months} columns={MONTH_COLUMNS} rowKey={row => row.month} empty={{ message: 'No months in this period.' }} /></Panel>
      <Panel title="Channels"><DataList label="Channels" rows={report.channels} columns={CHANNEL_COLUMNS} rowKey={row => row.channelId} empty={{ message: 'No channels.' }} /></Panel>
      <Panel title="Revenue by first source"><DataList label="Revenue by first source" rows={report.sources} columns={SOURCE_COLUMNS} rowKey={row => row.source} empty={{ message: 'No leads in this period.' }} /></Panel>
      <Panel title="Agency comparison">
        <p className="hr-muted">Spend only: a lead cannot be traced to an agency.</p>
        {report.agencies.length > 0 && <div className="mkt-bars">{report.agencies.map(row => <div className="fun" key={row.agencyId}><span>{row.name}</span><progress className="fun-bar" aria-label={`${row.name}: ${money(row.spendPaise)}`} value={row.spendPaise} max={Math.max(1, totals.spendPaise)} /><b>{money(row.spendPaise)}</b></div>)}</div>}
        <DataList label="Agency comparison" rows={report.agencies} columns={AGENCY_COLUMNS} rowKey={row => row.agencyId} empty={{ message: 'No spend in this period.' }} />
      </Panel>
      {left.length > 0 && <Panel title="Left out of these figures"><ul>{left.map(item => <li key={item}>{item}</li>)}</ul></Panel>}
    </>
  )
}

type Open =
  | { kind: 'spend'; row?: SpendRow } | { kind: 'campaign'; campaign?: Campaign } | { kind: 'budget'; budget?: Budget } | { kind: 'move'; budget: Budget }
  | { kind: 'archiveSpend'; row: SpendRow } | { kind: 'archiveCampaign'; campaign: Campaign }

export function MarketingPage({ notify }: { notify: (message: string) => void }) {
  const { lists } = useCrmSettings()
  const [from, setFrom] = useState(() => addMonths(thisMonth(), -5))
  const [to, setTo] = useState(thisMonth)
  const [projectId, setProjectId] = useState('')
  const [tab, setTab] = useState<Tab>('report')
  const [open, setOpen] = useState<Open | null>(null)
  const [reload, setReload] = useState(0)
  const [state, setState] = useState<{ report?: Report; projectId?: string; error?: { message: string }; loading: boolean }>({ loading: true })

  useEffect(() => {
    let current = true
    setState(previous => ({ report: previous.report, projectId: previous.projectId, loading: true }))
    void loadReport(from, to, projectId).then(result => {
      // An answer for filters the user has since changed is dropped.
      if (current) setState(result.ok ? { report: result.data, projectId, loading: false } : { error: { message: result.error }, loading: false })
    })
    return () => { current = false }
  }, [from, to, projectId, reload])

  const { error, loading } = state
  // Figures stay on screen while the months reload, never under another project's name.
  const report = state.projectId === projectId ? state.report : undefined
  const projects = lists.projects.filter(item => item.active)
  const nameOf = (items: { id: string; label?: string; name?: string }[], id: string) => { const found = items.find(item => item.id === id); return found ? found.label ?? found.name ?? id : id || '–' }
  const close = () => setOpen(null)
  const saved = (message: string) => { close(); setReload(value => value + 1); notify(message) }

  const spendColumns = (data: Report): DataColumn<SpendRow>[] => [
    { key: 'month', header: 'Month', render: row => row.month },
    { key: 'channel', header: 'Channel', render: row => nameOf(data.channelOptions, row.channelId) },
    { key: 'amount', header: 'Amount', render: row => <>{amount(row.paise)}{row.billCancelled && <> <Badge tone="warn">Bill cancelled, not counted</Badge></>}{!row.billCancelled && row.billId && <> <Badge tone="mute">From bill</Badge></>}</> },
    { key: 'project', header: 'Project', render: row => nameOf(lists.projects, row.projectId) },
    { key: 'agency', header: 'Agency', render: row => nameOf(data.agencyOptions, row.agencyId) },
    { key: 'campaign', header: 'Campaign', render: row => nameOf(data.campaigns, row.campaignId) },
    { key: 'note', header: 'Note', render: row => row.note || '–' },
    { key: 'act', header: 'Action', render: row => <><Button size="sm" onClick={() => setOpen({ kind: 'spend', row })}>Edit</Button> <Button size="sm" onClick={() => setOpen({ kind: 'archiveSpend', row })}>Archive</Button></> },
  ]
  const campaignColumns = (data: Report): DataColumn<Campaign>[] => [
    { key: 'name', header: 'Campaign', render: row => row.name },
    { key: 'channel', header: 'Channel', render: row => nameOf(data.channelOptions, row.channelId) },
    { key: 'project', header: 'Project', render: row => nameOf(lists.projects, row.projectId) },
    { key: 'agency', header: 'Agency', render: row => nameOf(data.agencyOptions, row.agencyId) },
    { key: 'dates', header: 'Dates', render: row => (row.startDate || row.endDate ? `${row.startDate || '…'} to ${row.endDate || '…'}` : '–') },
    { key: 'act', header: 'Action', render: row => <><Button size="sm" onClick={() => setOpen({ kind: 'campaign', campaign: row })}>Edit</Button> <Button size="sm" onClick={() => setOpen({ kind: 'archiveCampaign', campaign: row })}>Archive</Button></> },
  ]
  const budgetColumns = (data: Report): DataColumn<Budget>[] => [
    { key: 'month', header: 'Month', render: row => row.month },
    { key: 'channel', header: 'Channel', render: row => nameOf(data.channelOptions, row.channelId) },
    { key: 'budget', header: 'Budget', render: row => amount(row.paise) },
    { key: 'spent', header: 'Spent', render: row => amount(row.spentPaise) },
    { key: 'left', header: 'Left', render: row => (row.spentPaise > row.paise ? <Badge tone="bad">Over by {money(row.spentPaise - row.paise)}</Badge> : amount(row.paise - row.spentPaise)) },
    { key: 'act', header: 'Action', render: row => <>{data.may.setBudget && <><Button size="sm" onClick={() => setOpen({ kind: 'budget', budget: row })}>Change</Button> </>}<Button size="sm" disabled={row.spentPaise >= row.paise} onClick={() => setOpen({ kind: 'move', budget: row })}>Move to another channel</Button></> },
  ]

  return (
    <div>
      <h2>Marketing</h2>
      <FilterBar label="Marketing period">
        <Field label="From month"><input type="month" value={from} max={to} onChange={event => { if (event.target.value) setFrom(event.target.value) }} /></Field>
        <Field label="To month"><input type="month" value={to} min={from} onChange={event => { if (event.target.value) setTo(event.target.value) }} /></Field>
        <Select label="Project" value={projectId} options={[{ value: '', label: 'All projects' }, ...projects.map(item => ({ value: item.id, label: item.label }))]} onChange={setProjectId} />
      </FilterBar>
      <Tabs label="Marketing sections" tabs={TABS} active={tab} onChange={setTab} />
      {error ? <LoadError message={error.message} onRetry={() => setReload(value => value + 1)} /> : !report ? <SkeletonRows /> : (
        <div aria-busy={loading}>
          {tab === 'report' && <ReportView report={report} projectId={projectId} />}
          {tab === 'spend' && <>
            <Panel title="Spend" actions={<Button size="sm" variant="primary" onClick={() => setOpen({ kind: 'spend' })}>Add spend</Button>}>
              <DataList label="Spend" rows={report.spendRows} columns={spendColumns(report)} rowKey={row => row.id} empty={{ message: 'No spend entered for this period.' }} />
            </Panel>
            <Panel title="Campaigns" actions={<Button size="sm" variant="primary" onClick={() => setOpen({ kind: 'campaign' })}>Add campaign</Button>}>
              <DataList label="Campaigns" rows={report.campaigns} columns={campaignColumns(report)} rowKey={row => row.id} empty={{ message: 'No campaigns yet.' }} />
            </Panel>
          </>}
          {tab === 'budgets' && <Panel title="Channel budgets" actions={report.may.setBudget && <Button size="sm" variant="primary" onClick={() => setOpen({ kind: 'budget' })}>Set budget</Button>}>
            <p className="hr-muted">Spent is across all projects.</p>
            <DataList label="Channel budgets" rows={report.budgets} columns={budgetColumns(report)} rowKey={row => row.id} empty={{ message: 'No budgets set for this period.' }} />
          </Panel>}
          {tab === 'links' && <UtmPanel sourceGroups={report.sourceGroups} campaignNames={report.campaigns.map(item => item.name)} />}
          {open?.kind === 'spend' && <SpendDialog row={open.row} report={report} projects={projects} onClose={close} onSaved={saved} />}
          {open?.kind === 'campaign' && <CampaignDialog campaign={open.campaign} report={report} projects={projects} onClose={close} onSaved={saved} />}
          {open?.kind === 'budget' && <BudgetDialog budget={open.budget} report={report} projects={projects} onClose={close} onSaved={saved} />}
          {open?.kind === 'move' && <ReallocationDialog budget={open.budget} report={report} projects={projects} onClose={close} onSaved={saved} />}
          {open?.kind === 'archiveSpend' && <ConfirmDialog title="Archive spend" action="Archive" text={`Archive ${money(open.row.paise)} of ${open.row.month}? It stops counting and cannot be restored.`} call={() => archiveSpend(open.row)} done="Spend archived" onClose={close} onSaved={saved} />}
          {open?.kind === 'archiveCampaign' && <ConfirmDialog title="Archive campaign" action="Archive" text={`Archive ${open.campaign.name}? It cannot be restored.`} call={() => archiveCampaign(open.campaign)} done="Campaign archived" onClose={close} onSaved={saved} />}
        </div>
      )}
    </div>
  )
}
