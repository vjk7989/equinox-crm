import { useState } from 'react'
import { withoutLapsed } from '../../functions/src/crm/demandLib'
import { Badge } from '../ui/Badge'
import { LoadError } from '../ui/LoadError'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList, type DataColumn } from '../ui/DataList'
import { FilterBar } from '../ui/FilterBar'
import { Select } from '../ui/Select'
import { SkeletonRows as Skeleton } from '../ui/Skeleton'
import { StatTile } from '../ui/StatTile'
import { Tabs } from '../ui/Tabs'
import { forecastByMonth, forecastByWeek, overdueByOwner } from '../../functions/src/crm/collectionForecastLib'
import { istDate } from '../../functions/src/crm/moneyLib'
import { useCrm } from '../crm/context'
import { csvFilename } from '../crm/csvExport'
import { fmtDate, inr } from '../data/util'
import {
  ageingOf, atsVsAtb, balanceOf, certifyMilestone, downloadCsv, forecastRows, isOpening, isReversal, mayDo, ownerFilter, receiptLabel, receiptRegister, receiptRegisterCsv, receiptsCsv, taxContextOf, useCollection, useSettings,
  type PanelSettings, type Row,
} from '../crm/receivablesClient'
import { certifiedBy, needsCertification } from '../../functions/src/lapsed'

type TabId = 'receipts' | 'ageing' | 'forecast' | 'atsatb' | 'milestones'
const TABS: { id: TabId; label: string }[] = [
  { id: 'receipts', label: 'Receipts' }, { id: 'ageing', label: 'Ageing' }, { id: 'forecast', label: 'Forecast' }, { id: 'atsatb', label: 'ATS vs ATB' }, { id: 'milestones', label: 'Milestones' },
]
const rupees = (paise: number) => inr(paise / 100)

export type ReceivablesViewProps = {
  cancelled?: Row[]
  settings: PanelSettings; role: string; payments: Row[]; receipts: Row[]; certs: Row[]; loading?: boolean; failed?: boolean; retry?: () => void
  today?: string; initialTab?: TabId; onCertify?: (payment: Row) => Promise<string | null>
}

export function ReceivablesView({ settings, role, payments, cancelled = [], receipts, certs, loading, failed, retry, today = istDate(), initialTab = 'receipts', onCertify }: ReceivablesViewProps) {
  const [tab, setTab] = useState<TabId>(initialTab)
  const [period, setPeriod] = useState<'week' | 'month'>('week')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [certifying, setCertifying] = useState('')
  const error$ = failed && retry ? { message: 'Could not load this page', onRetry: retry } : undefined
  const rows = receipts.slice().sort((a, b) => String(b.receivedOn).localeCompare(String(a.receivedOn)))
  const canCertify = mayDo(role, 'certify', settings.bookings) && !!onCertify

  const receiptColumns: DataColumn<Row>[] = [
    { key: 'number', header: 'Receipt', render: receipt => <>{receiptLabel(receipt)}{isOpening(receipt) && <> <Badge tone="info">Opening balance</Badge></>}</> },
    { key: 'date', header: 'Date', render: receipt => fmtDate(receipt.receivedOn) },
    { key: 'booking', header: 'Booking', render: receipt => String(receipt.bookingId ?? '') },
    { key: 'amount', header: 'Amount', render: receipt => rupees(Number(receipt.amountPaise) || 0) },
    { key: 'mode', header: 'Mode', render: receipt => [receipt.mode, receipt.reference].filter(Boolean).join(' · ') },
    { key: 'ats', header: 'ATS', render: receipt => rupees(receiptRegister(receipt).ats) },
    { key: 'atb', header: 'ATB', render: receipt => rupees(receiptRegister(receipt).atb) },
    { key: 'taxable', header: 'Taxable', render: receipt => rupees(receiptRegister(receipt).taxable) },
    { key: 'gst', header: 'GST', render: receipt => rupees(receiptRegister(receipt).gst) },
    { key: 'status', header: 'Status', render: receipt => (isReversal(receipt) ? 'Reversal' : String(receipt.status ?? '')) },
  ]
  const buckets = ageingOf(payments, settings.bookings, today, taxContextOf(settings))
  const ageingColumns: DataColumn<(typeof buckets)[number]>[] = [
    { key: 'label', header: 'Days overdue', render: bucket => (bucket.toDays === null ? `Over ${bucket.fromDays - 1} days` : bucket.label) },
    { key: 'ats', header: 'ATS', render: bucket => rupees(bucket.ats) },
    { key: 'atb', header: 'ATB', render: bucket => rupees(bucket.atb) },
    { key: 'total', header: 'Total', render: bucket => rupees(bucket.total) },
  ]
  const forecastInput = forecastRows(payments, certs, taxContextOf(settings), settings.bookings.rowNeedsCertification)
  const forecast = (period === 'week' ? forecastByWeek : forecastByMonth)(forecastInput, today)
  const owners = overdueByOwner(forecastInput, today)
  const sides = atsVsAtb(payments, taxContextOf(settings))
  // Money received on a cancelled booking is still money received.
  const kept = atsVsAtb(cancelled, taxContextOf(settings))
  const owed = (side: 'ats' | 'atb') => payments.filter(payment => payment.archived !== true && (payment.track === 'atb') === (side === 'atb')).reduce((sum, payment) => sum + balanceOf(payment, taxContextOf(settings)), 0)
  // Billed less received explains itself: money kept from cancelled bookings is received but no longer billed.
  const receivedNote = (live: number, cancelledPaise: number) => (<>
    {`${rupees(live + cancelledPaise)} received, including GST`}
    {cancelledPaise > 0 && <><br />{`of which ${rupees(cancelledPaise)} on cancelled bookings`}</>}
    <br />Billed includes GST
  </>)
  const certified = certifiedBy(certs)
  const nameOf = (payment: Row) => [payment.customer, payment.booking].filter(Boolean).join(' · ') || String(payment.bookingId ?? payment.id)
  const milestones = payments.filter(payment => needsCertification(payment, settings.bookings.rowNeedsCertification) && payment.archived !== true)

  const certify = async (payment: Row) => {
    if (!onCertify) return
    const key = `${payment.projectId}_${payment.rowKey}`
    setCertifying(key)
    setError('')
    const problem = await onCertify(payment)
    setCertifying('')
    if (problem) setError(problem)
    else setNotice(`${payment.milestone ?? payment.rowKey} certified`)
  }

  return (
    <div>
      <h2>Receivables</h2>
      {settings.failed && <LoadError message="Could not load the settings. Reload before relying on these figures." onRetry={() => window.location.reload()} />}
      <Tabs label="Receivables" tabs={TABS} active={tab} onChange={setTab} />
      {notice && <Banner tone="good">{notice}</Banner>}
      {error && <Banner tone="bad">{error}</Banner>}
      {tab === 'receipts' && (
        <>
          <FilterBar label="Receipts"><Button size="sm" disabled={!rows.length} onClick={() => downloadCsv(receiptRegisterCsv(rows), csvFilename('payments').replace('payments', 'receipts'))}>Export CSV</Button></FilterBar>
          <DataList label="Receipts register" rows={rows} columns={receiptColumns} rowKey={receipt => receipt.id} loading={loading} error={error$} empty={{ message: 'No receipts yet.' }} />
        </>
      )}
      {(tab === 'ageing' || tab === 'forecast') && <p className="muted">Amounts include GST.</p>}
      {tab === 'ageing' && <DataList label="Ageing" rows={buckets.some(bucket => bucket.total > 0) ? buckets : []} columns={ageingColumns} rowKey={bucket => bucket.label} loading={loading} error={error$} empty={{ message: 'Nothing is overdue.' }} />}
      {tab === 'forecast' && (
        <>
          <FilterBar label="Forecast"><Select label="Group by" compact value={period} onChange={value => setPeriod(value === 'month' ? 'month' : 'week')} options={[{ value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }]} /></FilterBar>
          <DataList label="Collection forecast" rows={forecast} loading={loading} error={error$} rowKey={bucket => bucket.key} empty={{ message: 'Nothing is due.' }}
            columns={[
              { key: 'key', header: period === 'week' ? 'Week from' : 'Month', render: bucket => (bucket.key === 'undated' ? 'No due date' : period === 'week' ? fmtDate(bucket.key) : bucket.key) },
              { key: 'certified', header: 'Ready to demand', render: bucket => rupees(bucket.certifiedPaise) },
              { key: 'uncertified', header: 'Waiting for certification', render: bucket => rupees(bucket.uncertifiedPaise) },
              { key: 'total', header: 'Total', render: bucket => rupees(bucket.totalPaise) },
            ]} />
          <h3>Overdue by owner</h3>
          <DataList label="Overdue by owner" rows={owners} loading={loading} rowKey={item => item.owner} empty={{ message: 'Nothing is overdue.' }}
            columns={[{ key: 'owner', header: 'Owner', render: item => item.owner }, { key: 'count', header: 'Rows', render: item => String(item.count) }, { key: 'paise', header: 'Overdue', render: item => rupees(item.paise) }]} />
        </>
      )}
      {tab === 'atsatb' && (loading ? <Skeleton /> : (
        <div className="stat-grid">
          <StatTile label="ATS billed" value={rupees(sides.ats.billed)} note={receivedNote(sides.ats.received, kept.ats.received)} />
          <StatTile label="ATB billed" value={rupees(sides.atb.billed)} note={receivedNote(sides.atb.received, kept.atb.received)} />
          <StatTile label="ATS balance" value={rupees(owed('ats'))} note="including GST" />
          <StatTile label="ATB balance" value={rupees(owed('atb'))} note="including GST" />
        </div>
      ))}
      {tab === 'milestones' && (
        <DataList label="Milestones needing certification" rows={milestones} loading={loading} error={error$} rowKey={payment => payment.id} empty={{ message: 'No milestone needs certification.' }}
          columns={[
            { key: 'milestone', header: 'Milestone', render: payment => String(payment.milestone ?? payment.rowKey) },
            { key: 'customer', header: 'Customer', render: payment => <span className="dl-wrap">{nameOf(payment)}</span> },
            { key: 'project', header: 'Project', render: payment => String(payment.projectId ?? '') },
            { key: 'balance', header: 'Balance', render: payment => rupees(balanceOf(payment, taxContextOf(settings))) },
            { key: 'state', header: 'Certificate', render: payment => {
              const key = `${payment.projectId}_${payment.rowKey}`
              if (certified(payment)) return <Badge tone="good">Certified</Badge>
              if (payment.status === 'Cancelled') return <Badge tone="mute">Cancelled</Badge>
              if (payment.status === 'Paid' || (Number(payment.amount) > 0 && balanceOf(payment, taxContextOf(settings)) <= 0)) return <Badge tone="mute">Paid</Badge>
              return canCertify ? <Button size="sm" variant="primary" busy={certifying === key} aria-label={`Certify ${payment.milestone ?? payment.rowKey}, ${nameOf(payment)}`} onClick={() => certify(payment)}>Certify</Button> : <Badge tone="warn">Not certified</Badge>
            } },
          ]} />
      )}
    </div>
  )
}

export function Receivables() {
  const { role, user } = useCrm()
  const settings = useSettings()
  const email = user.email
  const mine = ownerFilter(role.id, email)
  const scope = `${role.id}|${email}`
  const payments = useCollection('crm_payments', scope, () => mine)
  const receipts = useCollection('crm_receipts', scope, () => mine)
  const certs = useCollection('milestone_certs', 'all', () => [])
  const bookings = useCollection('crm_bookings', scope, () => mine)
  const live = withoutLapsed(payments.rows, bookings.rows)
  const stillLive = new Set(live)
  const retry = () => { payments.retry(); receipts.retry(); certs.retry(); bookings.retry() }
  if (!settings) return <Skeleton />
  return (
    <ReceivablesView settings={settings} role={role.id} payments={live} cancelled={payments.rows.filter(row => !stillLive.has(row))} receipts={receipts.rows} certs={certs.rows} retry={retry}
      loading={payments.loading || receipts.loading || certs.loading || bookings.loading} failed={payments.failed || receipts.failed || certs.failed || bookings.failed}
      onCertify={async payment => { const result = await certifyMilestone(String(payment.projectId), String(payment.rowKey)); return result.ok ? null : result.error }} />
  )
}
