import { useState } from 'react'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList, type DataColumn } from '../ui/DataList'
import { EmptyState } from '../ui/EmptyState'
import { Panel } from '../ui/Panel'
import { SkeletonRows } from '../ui/Skeleton'
import { StatTile } from '../ui/StatTile'
import { Tabs } from '../ui/Tabs'
import { inr } from '../data/util'
import { useSettings } from '../crm/receivablesClient'
import { PayoutCancelDialog, PayoutRecordDialog, PayoutRequestDialog } from '../finance/PayoutDialog'
import {
  STATUS_LABEL, STATUS_TONE, downloadCsv, downloadPdf, fetchStatement, groupByPartner, partnerNameOf, statementCsv, statementFilename, statusOf, useCollection, useCommissionSettings,
  type PartnerGroup, type Row,
} from '../finance/commissionsClient'

const rupees = (paise: number) => inr(paise / 100)
type TabId = 'entries' | 'payouts'
const TABS: { id: TabId; label: string }[] = [{ id: 'entries', label: 'Entries' }, { id: 'payouts', label: 'Payouts' }]
const PAYOUT_TONE: Record<string, 'good' | 'warn' | 'bad' | 'info' | 'mute'> = { requested: 'warn', approved: 'info', paid: 'good', cancelled: 'mute' }

export type CommissionsViewProps = {
  rulesCount: number; entries: Row[]; payouts: Row[]; loading?: boolean; failed?: boolean; retry?: () => void
  onOpenSettings?: () => void; onRequest?: (group: PartnerGroup) => void; onRecord?: (payout: Row) => void; onCancel?: (payout: Row) => void; onStatement?: (partnerId: string, pdf: boolean) => void
  canAct?: boolean; partners?: { id: string; label: string }[]
}

const entryColumns: DataColumn<Row>[] = [
  { key: 'booking', header: 'Booking', render: entry => String(entry.bookingId || entry.source || entry.id) },
  { key: 'date', header: 'Accrued on', render: entry => String(entry.accruedOn ?? '') },
  { key: 'amount', header: 'Amount', render: entry => <span className="num">{rupees(Number(entry.accruedPaise) || 0)}</span> },
  { key: 'status', header: 'Status', render: entry => { const status = statusOf(entry); return <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge> } },
]

export function CommissionsView({ rulesCount, entries, payouts, loading, failed, retry, onOpenSettings, onRequest, onRecord, onCancel, onStatement, canAct = true, partners = [] }: CommissionsViewProps) {
  const [tab, setTab] = useState<TabId>('entries')
  const error = failed && retry ? { message: 'Could not load commissions', onRetry: retry } : undefined
  if (loading) return <SkeletonRows />
  if (error) return <DataList label="Commissions" rows={[]} columns={entryColumns} rowKey={entry => entry.id} error={error} empty={{ message: '' }} />
  if (rulesCount === 0 && entries.length === 0) {
    return <EmptyState message="No commission rules are set yet, so nothing accrues. Admin sets the rate in Settings, Finance." action={onOpenSettings ? { label: 'Open Settings', onClick: onOpenSettings } : undefined} />
  }
  const groups = groupByPartner(entries)
  const nameOf = (partnerId: string) => partnerNameOf(partnerId, entries, partners)
  const total = (pick: (group: PartnerGroup) => number) => groups.reduce((sum, group) => sum + pick(group), 0)
  const payoutColumns: DataColumn<Row>[] = [
    { key: 'number', header: 'Payout', render: payout => String(payout.number || payout.id) },
    { key: 'partner', header: 'Partner', render: payout => nameOf(String(payout.partnerId ?? '')) },
    { key: 'gross', header: 'Gross', render: payout => <span className="num">{rupees(Number(payout.grossPaise) || 0)}</span> },
    { key: 'claw', header: 'Clawback', render: payout => <span className="num">{rupees(Number(payout.clawbackAppliedPaise) || 0)}</span> },
    { key: 'net', header: 'Net', render: payout => <span className="num">{rupees(Number(payout.netPaise) || 0)}</span> },
    { key: 'status', header: 'Status', render: payout => <Badge tone={PAYOUT_TONE[String(payout.status)] ?? 'mute'}>{String(payout.status ?? '')}</Badge> },
    { key: 'ref', header: 'UTR / reference', render: payout => String(payout.reference ?? '') },
    { key: 'act', header: 'Action', render: payout => canAct && (
      <>
        {payout.status === 'approved' && onRecord && <Button size="sm" variant="primary" onClick={() => onRecord(payout)}>Record payment</Button>}
        {(payout.status === 'requested' || payout.status === 'approved') && onCancel && <Button size="sm" onClick={() => onCancel(payout)}>Cancel</Button>}
      </>
    ) },
  ]
  return (
    <div>
      <h2>Commissions</h2>
      <div className="stat-grid">
        <StatTile label="Accrued" value={rupees(total(group => group.accruedPaise))} />
        <StatTile label="Payable" value={rupees(total(group => group.payablePaise))} />
        <StatTile label="In payout" value={rupees(total(group => group.inPayoutPaise))} />
        <StatTile label="Paid" value={rupees(total(group => group.paidPaise))} />
        <StatTile label="Open clawback" value={rupees(total(group => group.openClawbackPaise))} tone={total(group => group.openClawbackPaise) > 0 ? 'bad' : undefined} />
      </div>
      {rulesCount === 0 && <Banner tone="warn" action={onOpenSettings ? { label: 'Open Settings', onClick: onOpenSettings } : undefined}>No commission rule is set, so new bookings accrue nothing.</Banner>}
      <Tabs label="Commissions" tabs={TABS} active={tab} onChange={setTab} />
      {tab === 'entries' && (groups.length === 0 ? <EmptyState message="No commission entries yet. They appear when a booking is confirmed." /> : groups.map(group => (
        <Panel key={group.partnerId} title={`${nameOf(group.partnerId)} (payable ${rupees(group.payablePaise)}, clawback ${rupees(group.openClawbackPaise)})`} actions={(
          <>
            {canAct && onRequest && <Button size="sm" variant="primary" disabled={group.payablePaise <= 0} onClick={() => onRequest(group)}>Request payout</Button>}
            {onStatement && <Button size="sm" onClick={() => onStatement(group.partnerId, false)}>Statement CSV</Button>}
            {onStatement && <Button size="sm" onClick={() => onStatement(group.partnerId, true)}>Statement PDF</Button>}
          </>
        )}>
          <DataList label={`Commission entries for ${nameOf(group.partnerId)}`} rows={group.entries} columns={entryColumns} rowKey={entry => entry.id} empty={{ message: 'No entries' }} />
        </Panel>
      )))}
      {tab === 'payouts' && <DataList label="Commission payouts" rows={payouts} columns={payoutColumns} rowKey={payout => payout.id} empty={{ message: 'No payouts yet. Request one from a partner with payable entries.' }} />}
    </div>
  )
}

/** Standalone page; the route is registered separately. `onOpenSettings` sends admin to the settings page. */
export function Commissions({ onOpenSettings, canAct = true }: { onOpenSettings?: () => void; canAct?: boolean }) {
  const settings = useCommissionSettings()
  const entries = useCollection('crm_commissions', 'all', () => [])
  const payouts = useCollection('crm_commission_payouts', 'all', () => [])
  const [requesting, setRequesting] = useState<PartnerGroup | null>(null)
  const [recording, setRecording] = useState<Row | null>(null)
  const [cancelling, setCancelling] = useState<Row | null>(null)
  const lists = useSettings()?.lists
  const [notice, setNotice] = useState('')
  const [problem, setProblem] = useState('')
  const done = (message: string) => { setRequesting(null); setRecording(null); setCancelling(null); setNotice(message); setProblem('') }
  const statement = async (partnerId: string, pdf: boolean) => {
    setProblem('')
    const result = await fetchStatement(partnerId, pdf)
    if (!result.ok) { setProblem(result.error); return }
    if (pdf && result.data.pdfBase64) downloadPdf(result.data.pdfBase64, `${statementFilename(partnerId)}.pdf`)
    else downloadCsv(statementCsv(result.data.rows), `${statementFilename(partnerId)}.csv`)
  }
  const refresh = () => { entries.retry(); payouts.retry() }
  return (
    <>
      {notice && <Banner tone="good">{notice}</Banner>}
      {problem && <Banner tone="bad">{problem}</Banner>}
      <CommissionsView rulesCount={settings?.rules.length ?? 0} entries={entries.rows} payouts={payouts.rows} loading={!settings || entries.loading || payouts.loading}
        failed={entries.failed || payouts.failed} retry={refresh} onOpenSettings={onOpenSettings} canAct={canAct} partners={lists?.channelPartners ?? []}
        onRequest={setRequesting} onRecord={setRecording} onCancel={setCancelling} onStatement={statement} />
      {requesting && <PayoutRequestDialog partnerId={requesting.partnerId} partnerName={partnerNameOf(requesting.partnerId, entries.rows, lists?.channelPartners ?? [])} entries={requesting.entries} onClose={() => setRequesting(null)} onDone={done} />}
      {cancelling && <PayoutCancelDialog payout={cancelling} onClose={() => setCancelling(null)} onDone={done} />}
      {recording && <PayoutRecordDialog payout={recording} onClose={() => setRecording(null)} onDone={done} />}
    </>
  )
}
