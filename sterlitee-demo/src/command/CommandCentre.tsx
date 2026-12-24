import { useEffect, useState } from 'react'
import { withoutLapsed } from '../../functions/src/crm/demandLib'
import { where } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { LayoutDashboard } from 'lucide-react'
import { functions } from '../firebase'
import { addDays, sanitizeCommand, type collectionTotals, type peopleTotals, type salesTotals } from '../../functions/src/command/commandLib'
import type { Metrics } from '../../functions/src/marketing/mktLib'
import { idsWhere } from '../../functions/src/crm/listsLib'
import { useCrm } from '../crm/context'
import { useCrmSettings } from '../crm/crmSettings'
import { resolveStatus } from '../crm/leadStatuses'
import { isArchived } from '../crm/leadViews'
import { taxContextOf, useCollection, useSettings, type TaxContext } from '../crm/receivablesClient'
import type { Staff } from '../crm/staff'
import { fmtDate, fmtDT, inr, inrShort } from '../data/util'
import { TopBar } from '../ui'
import { LoadError } from '../ui/LoadError'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList } from '../ui/DataList'
import { Panel } from '../ui/Panel'
import { StatTile } from '../ui/StatTile'
import { SkeletonRows } from '../ui/Skeleton'
import { Tabs } from '../ui/Tabs'
import { dueItems, leadItems, openTasksOf, overdueTasksOf, receiptItems, salesItems, staleLeadsOf, taskItems, visitItems, type DrillItem, type DueRange } from './commandDrill'
import { DrillView } from './DrillView'
import { plainError } from './plainError'

type Row = Record<string, any>
export type Summary = {
  generatedAt: string; today: string; capped: boolean
  sales?: ReturnType<typeof salesTotals>
  collections?: ReturnType<typeof collectionTotals>
  marketing?: { totals: Metrics; months: (Metrics & { month: string })[] }
  people?: { days: number; headcount: number; rows: ReturnType<typeof peopleTotals> }
  exceptions?: { id: string; count: number; paise?: number }[]
}
// What a figure opens. `needs` names the collections read only when it is opened; `build` gets them as they are now.
type Found = { store: CommandCentreProps['store']; receipts: Row[]; payments: Row[]; bookings: Row[]; certs: Row[]; tax: TaxContext | null; rowNeedsCertification?: Record<string, boolean> }
type Figure = { title: string; gst?: string; needs: ('receipts' | 'payments' | 'bookings' | 'certs')[]; build: (found: Found) => DrillItem[] }
type CommandCentreProps = { store: { leads: Row[]; deals: Row[]; visits: Row[]; tasks: Row[] }; staff: Staff[]; email: string; roleId: string }
type ViewId = 'money' | 'people' | 'exceptions'

const EXCEPTIONS: Record<string, string> = { 'overdue-collections': 'Payments overdue', 'overdue-tasks': 'Tasks overdue', 'stale-leads': 'Leads not contacted', 'unassigned-leads': 'Leads with no owner', 'waiting-approvals': 'Approvals waiting' }
const short = (paise: number | null) => (paise === null ? '–' : inrShort(paise / 100))

export function CommandCentre({ store, staff, email, roleId }: CommandCentreProps) {
  const settings = useCrmSettings()
  const { lists, dashboard } = settings
  const command = sanitizeCommand((settings as { command?: unknown }).command)
  const { statuses } = useCrm()
  const [summary, setSummary] = useState<Summary | null>(null)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [view, setView] = useState<ViewId>('money')
  const [figure, setFigure] = useState<Figure | null>(null)
  useEffect(() => {
    let current = true
    setError('')
    httpsCallable<object, Summary>(functions, 'commandSummary')({}).then(result => { if (current) setSummary(result.data) }, (failure: Error) => { if (current) setError(plainError(failure, 'Could not load the figures. Try again.')) })
    return () => { current = false }
  }, [reload])
  const needs = (name: Figure['needs'][number]) => Boolean(figure?.needs.includes(name))
  // The same scopes as the rules and the server, from the role's permissions rather than its name.
  const finance = roleId === 'admin' || settings.permissions.financeRoles.includes(roleId)
  const seesAll = finance || !settings.permissions.ownOnlyRoles.includes(roleId)
  const allPayments = finance || roleId === 'accounts' || roleId === 'manager'
  const own = () => [where('execEmail', '==', email.trim().toLowerCase())]
  const scope = (all: boolean) => (all ? () => [] : own)
  const receipts = useCollection('crm_receipts', String(seesAll), scope(seesAll), needs('receipts'))
  const payments = useCollection('crm_payments', String(allPayments), scope(allPayments), needs('payments'))
  const bookings = useCollection('crm_bookings', String(seesAll), scope(seesAll), needs('bookings'))
  const certs = useCollection('milestone_certs', 'all', () => [], needs('certs'))
  const panelSettings = useSettings()

  const today = summary?.today ?? ''
  const nameOf = (address: string) => staff.find(person => person.email === address)?.name ?? address
  const due = (title: string, range: DueRange, certified?: boolean): Figure => ({ title, gst: 'incl. GST', needs: ['payments', 'certs', 'bookings'], build: found => (found.tax ? dueItems(withoutLapsed(found.payments, found.bookings), found.store.deals, lists, found.tax, found.certs, range, certified, found.rowNeedsCertification) : []) })
  const liveLeads = (leads: Row[]) => leads.filter(lead => !isArchived(lead) && resolveStatus(lead.status, statuses).status?.isFinal !== true)
  const exceptionFigure = (id: string): Figure | undefined => {
    if (id === 'overdue-collections') return due(EXCEPTIONS[id], { overdueBefore: addDays(today, -command.overdueDays) })
    if (id === 'overdue-tasks') return { title: EXCEPTIONS[id], needs: [], build: found => taskItems(overdueTasksOf(found.store.tasks, command.taskOverdueDays), lists) }
    if (id === 'stale-leads') return { title: EXCEPTIONS[id], needs: [], build: found => leadItems(staleLeadsOf(liveLeads(found.store.leads), command.staleLeadDays), lists) }
    if (id === 'unassigned-leads') return { title: EXCEPTIONS[id], needs: [], build: found => leadItems(liveLeads(found.store.leads).filter(lead => !lead.execEmail), lists) }
    return undefined
  }
  const personFigure = (address: string, kind: 'bookings' | 'visits' | 'open' | 'late', days: number) => {
    const mine = (rows: Row[]) => rows.filter(row => String(row.execEmail ?? '').toLowerCase() === address)
    const titles = { bookings: 'Bookings', visits: 'Visits done', open: 'Open tasks', late: 'Overdue tasks' }
    const build: Figure['build'] = {
      bookings: ({ store, bookings }: Found) => salesItems(mine(store.deals), bookings, lists, dashboard, today, days),
      visits: ({ store }: Found) => { const done = idsWhere(lists.visitStatuses, item => item.state === 'done'); return visitItems(mine(store.visits).filter(visit => done.includes(String(visit.status))), lists).filter(item => item.date > addDays(today, -days) && item.date <= today) },
      open: ({ store }: Found) => taskItems(mine(openTasksOf(store.tasks)), lists),
      late: ({ store }: Found) => taskItems(mine(overdueTasksOf(store.tasks, command.taskOverdueDays)), lists),
    }[kind]
    setFigure({ title: `${titles[kind]}: ${nameOf(address)}`, gst: kind === 'bookings' ? 'before GST' : undefined, needs: kind === 'bookings' ? ['bookings'] : [], build })
  }

  const has: Record<ViewId, boolean> = { money: Boolean(summary?.sales || summary?.collections), people: Boolean(summary?.marketing || summary?.people), exceptions: Boolean(summary?.exceptions) }
  const views = ([{ id: 'money', label: 'Sales and money' }, { id: 'people', label: 'Marketing and people' }, { id: 'exceptions', label: 'Exceptions' }] as const).filter(item => has[item.id])
  const active = has[view] ? view : views[0]?.id
  const live = [receipts, payments, bookings, certs]
  const marketing = summary?.marketing
  const found: Found = { store, receipts: receipts.rows, payments: payments.rows, bookings: bookings.rows, certs: certs.rows, tax: panelSettings && taxContextOf(panelSettings), rowNeedsCertification: panelSettings?.bookings.rowNeedsCertification }
  const peak = Math.max(1, ...(marketing?.months.map(month => month.spendPaise) ?? []))

  return (<>
    <TopBar title="Command centre" icon={<LayoutDashboard size={16} />}>
      <Button size="sm" onClick={() => setReload(count => count + 1)}>Refresh</Button>
    </TopBar>
    <div className="pad">
      {error && <Banner tone="bad">{error}</Banner>}
      {!summary && !error && <SkeletonRows />}
      {summary && <p className="muted">Totals worked out {fmtDT(summary.generatedAt)}{figure && '. This list is read now, so it can differ.'}</p>}
      {summary && figure && figure.needs.includes('payments') && panelSettings?.failed && <LoadError message="Could not load the settings. Reload before relying on this list." onRetry={() => window.location.reload()} />}
      {summary && figure && <DrillView key={figure.title} title={figure.title} gst={figure.gst} items={figure.build(found)} loading={live.some(source => source.loading) || (figure.needs.includes('payments') && !panelSettings)} failed={live.some(source => source.failed)} onClose={() => setFigure(null)} />}
      {summary && !figure && <>
        {summary.capped && <Banner tone="warn">Partial totals: there are more records than one total can read.</Banner>}
        {!views.length && <p className="muted">There are no figures for your role.</p>}
        {views.length > 1 && <Tabs label="Command centre views" active={active!} onChange={setView} tabs={[...views]} />}
        {active === 'money' && <>
          {summary.sales && <Panel title="Sales"><div className="stat-grid">
            {summary.sales.map(row => <StatTile key={row.days} label={`Bookings, last ${row.days} days`} value={row.bookings} note={short(row.valuePaise)} onClick={() => setFigure({ title: `Bookings, last ${row.days} days`, gst: 'before GST', needs: ['bookings'], build: found => salesItems(found.store.deals, found.bookings, lists, dashboard, today, row.days) })} />)}
          </div></Panel>}
          {summary.collections && <Panel title="Collections"><div className="stat-grid">
            <StatTile label="Overdue now" tone={summary.collections.overduePaise ? 'bad' : undefined} value={short(summary.collections.overduePaise)} note={`${summary.collections.overdueCount} payments, including GST`} onClick={() => setFigure(due('Overdue now', { overdueBefore: today }))} />
            {summary.collections.windows.map(row => <StatTile key={'in' + row.days} label={`Collected, last ${row.days} days`} value={short(row.collectedPaise)} note="including GST" onClick={() => setFigure({ title: `Collected, last ${row.days} days`, gst: 'incl. GST', needs: ['receipts'], build: found => receiptItems(found.receipts, found.store.deals, lists, today, row.days) })} />)}
            {summary.collections.windows.flatMap(row => {
              const range = { from: today, to: addDays(today, row.days - 1) }
              return [
                <StatTile key={'due' + row.days} label={`Due in ${row.days} days`} value={short(row.duePaise)} note="including GST" onClick={() => setFigure(due(`Due in ${row.days} days`, range))} />,
                <StatTile key={'wait' + row.days} label={`Awaiting certification, ${row.days} days`} value={short(row.uncertifiedPaise)} note="including GST" onClick={() => setFigure(due(`Awaiting certification, ${row.days} days`, range, false))} />,
              ]
            })}
          </div></Panel>}
        </>}
        {active === 'people' && <>
          {marketing && <Panel title="Marketing (whole company)"><div className="stat-grid">
            <StatTile label="Spend" value={short(marketing.totals.spendPaise)} href="#/marketing" />
            <StatTile label="Leads" value={marketing.totals.leads} note={`Cost per lead ${short(marketing.totals.cplPaise)}`} href="#/marketing" />
            <StatTile label="Visits" value={marketing.totals.visits} note={`Cost each ${short(marketing.totals.costPerVisitPaise)}`} href="#/marketing" />
            <StatTile label="Customers" value={marketing.totals.customers} note={`Cost each ${short(marketing.totals.cacPaise)}`} href="#/marketing" />
          </div>
            {marketing.months.map(month => <div className="fun cc-spend" key={month.month}><span>{fmtDate(`${month.month}-01`).slice(3)}</span><progress className="fun-bar" aria-label={`${fmtDate(`${month.month}-01`).slice(3)}: ${inr(month.spendPaise / 100)}`} value={month.spendPaise} max={peak} /><b>{short(month.spendPaise)}</b></div>)}
          </Panel>}
          {summary.people && <Panel title={`People, last ${summary.people.days} days`}>
            <p className="muted">{summary.people.headcount} employees</p>
            <DataList label="People" empty={{ message: 'No activity yet.' }} rows={summary.people.rows} rowKey={row => row.email} columns={[
              { key: 'person', header: 'Person', render: row => nameOf(row.email) },
              ...([['bookings', 'Bookings', 'bookings'], ['visits', 'Visits done', 'visitsDone'], ['open', 'Open tasks', 'openTasks'], ['late', 'Overdue tasks', 'overdueTasks']] as const).map(([kind, header, field]) => ({
                key: kind, header, render: (row: ReturnType<typeof peopleTotals>[number]) => <Button size="sm" disabled={!row[field]} onClick={() => personFigure(row.email, kind, summary.people!.days)}>{row[field]}</Button>,
              })),
            ]} />
          </Panel>}
        </>}
        {active === 'exceptions' && <Panel title="Needs attention"><div className="stat-grid">
          {summary.exceptions!.map(row => {
            const opens = exceptionFigure(row.id)
            return <StatTile key={row.id} label={EXCEPTIONS[row.id] ?? row.id} value={row.count} note={row.paise ? short(row.paise) : undefined} tone={row.count ? 'bad' : undefined}
              {...(opens ? { onClick: () => setFigure(opens) } : { href: '#/approvals' })} />
          })}
        </div></Panel>}
      </>}
    </div>
  </>)
}
