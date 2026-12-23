import { useState } from 'react'
import { withoutLapsed } from '../../functions/src/crm/demandLib'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { EmptyState } from '../ui/EmptyState'
import { Select } from '../ui/Select'
import { SkeletonRows } from '../ui/Skeleton'
import { StatTile } from '../ui/StatTile'
import { useCrmSettings } from '../crm/crmSettings'
import { BankImportDialog } from '../finance/BankImportDialog'
import { CashFlowPanel } from '../finance/CashFlowPanel'
import { useCollection } from '../finance/cashFlowClient'
import { Tabs } from '../ui/Tabs'
import { ReconcilePanel } from '../finance/ReconcilePanel'
import { lineCounts, suggestAgain, useBankLines } from '../finance/bankClient'

/** Standalone page; the route is registered separately. */
export function BankCash({ onOpenSettings, canAct = true }: { onOpenSettings?: () => void; canAct?: boolean }) {
  const { finance, entities } = useCrmSettings()
  const accounts = finance.bankAccounts.filter(account => !account.archived)
  const [picked, setPicked] = useState('')
  const accountId = accounts.some(account => account.id === picked) ? picked : accounts[0]?.id ?? ''
  const lines = useBankLines(accountId)
  const [tab, setTab] = useState<'reconcile' | 'cash'>('reconcile')
  const payments = useCollection('crm_payments', 'all', () => [])
  const bookings = useCollection('crm_bookings', 'all', () => [])
  const certs = useCollection('milestone_certs', 'all', () => [])
  const bills = useCollection('crm_bills', 'all', () => [])
  const loans = useCollection('crm_loans', 'all', () => [])
  const items = useCollection('crm_cash_items', 'all', () => [])
  const [importing, setImporting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [problem, setProblem] = useState('')
  const hasFormats = finance.bankFormats.some(format => !format.archived)
  const counts = lineCounts(lines.rows)
  const rerun = async () => {
    setBusy(true); setProblem('')
    const result = await suggestAgain(accountId)
    setBusy(false)
    if (result.ok) setNotice(`${result.data.suggested} of ${result.data.lines} unmatched lines have a suggestion.`); else setProblem(result.error)
  }
  const setUp = accounts.length > 0 && hasFormats
  const cash = [payments, bookings, certs, bills, loans, items]
  return (
    <div>
      <h2>Bank and cash</h2>
      <Tabs label="Bank and cash" tabs={[{ id: 'reconcile', label: 'Reconcile' }, { id: 'cash', label: 'Cash flow and loans' }]} active={tab} onChange={setTab} />
      {notice && <Banner tone="good">{notice}</Banner>}
      {problem && <Banner tone="bad">{problem}</Banner>}
      {tab === 'reconcile' && !setUp && <EmptyState message="No bank account or statement format is set up yet. Admin adds them in Settings, Finance." action={onOpenSettings ? { label: 'Open Settings', onClick: onOpenSettings } : undefined} />}
      {tab === 'reconcile' && setUp && (lines.loading && !lines.rows.length ? <SkeletonRows /> : <>
      <Select label="Bank account" value={accountId} onChange={setPicked} options={accounts.map(account => ({ value: account.id, label: account.label }))} />
      {canAct && <Button variant="primary" onClick={() => setImporting(true)}>Import statement</Button>}
      {canAct && <Button busy={busy} onClick={rerun}>Re-run suggestions</Button>}
      <div className="stat-grid">
        <StatTile label="Suggested" value={counts.suggested} />
        <StatTile label="Unmatched" value={counts.unmatched} tone={counts.unmatched > 0 ? 'bad' : undefined} />
        <StatTile label="Matched" value={counts.matched} />
        <StatTile label="Ignored" value={counts.ignored} />
      </div>
      <ReconcilePanel lines={lines.rows} loading={lines.loading} failed={lines.failed} retry={lines.retry} canAct={canAct} onChanged={setNotice} />
      </>)}
      {tab === 'cash' && <CashFlowPanel accounts={finance.bankAccounts} payments={withoutLapsed(payments.rows, bookings.rows)} certs={certs.rows} bills={bills.rows} loans={loans.rows} items={items.rows} entities={entities.filter(entity => !entity.archived)} loading={cash.some(live => live.loading)} failed={cash.some(live => live.failed)} retry={() => cash.forEach(live => live.retry())} canAct={canAct} onChanged={setNotice} />}
      {importing && <BankImportDialog accounts={finance.bankAccounts} formats={finance.bankFormats} accountId={accountId} onClose={() => setImporting(false)} onDone={message => { setImporting(false); setNotice(message) }} />}
    </div>
  )
}
