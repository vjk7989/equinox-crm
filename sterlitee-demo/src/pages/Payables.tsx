import { useState } from 'react'
import { mayFinance } from '../../functions/src/crm/financeSettingsLib'
import { useCrm } from '../crm/context'
import { useCrmSettings } from '../crm/crmSettings'
import { fmtDate, inrExact } from '../data/util'
import { istDate } from '../../functions/src/crm/moneyLib'
import { BillCancelDialog, BillDialog, DuplicateMark } from '../finance/BillDialog'
import { BudgetPanel } from '../finance/BudgetPanel'
import { VendorDialog } from '../finance/VendorDialog'
import { VendorPaymentRecordDialog, VendorPaymentRequestDialog, VendorPaymentReverseDialog } from '../finance/VendorPaymentDialog'
import { archiveVendor, billStatusOf, blankVendor, canCancelBill, canRecordPayment, canReversePayment, filterBills, isReversalEntry, NO_FILTERS, payableLines, paymentStatusOf, useCollection, vendorAgeing, vendorDraftOf, vendorTdsIds, type BillFilters, type Row, type VendorDraft } from '../finance/financeClient'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'
import { ConfirmDialog } from '../ui/Dialog'
import { Banner } from '../ui/Banner'
import { useKeptFocus } from '../ui/useKeptFocus'
import { EmptyState } from '../ui/EmptyState'
import { FilterBar } from '../ui/FilterBar'
import { DataList } from '../ui/DataList'
import { Select } from '../ui/Select'
import { Tabs } from '../ui/Tabs'
import { TopBar } from '../ui/TopBar'
import '../styles/pages.css'

const rupees = (paise: unknown) => inrExact((Number(paise) || 0) / 100)
export function paymentsEmptyMessage(somethingOwed: boolean): string {
  return somethingOwed ? 'No payments yet. Request one from the Ageing tab.' : 'Nothing is owed to vendors right now.'
}

type TabId = 'bills' | 'vendors' | 'ageing' | 'payments' | 'budget'

// Standalone page; B15 puts it in the app.
export function PayablesPage() {
  const { role, notify } = useCrm()
  const settings = useCrmSettings()
  const [tab, setTab] = useState<TabId>('bills')
  const [filters, setFilters] = useState<BillFilters>(NO_FILTERS)
  const [vendorFilter, setVendorFilter] = useState<'live' | 'archived' | 'all'>('live')
  const [billOpen, setBillOpen] = useState(false)
  const [billWarning, setBillWarning] = useState('')
  const page = useKeptFocus<HTMLDivElement>()
  const [vendorEdit, setVendorEdit] = useState<VendorDraft | null>(null)
  const [archiving, setArchiving] = useState<Row | null>(null)
  const [busy, setBusy] = useState(false)
  const [cancelling, setCancelling] = useState<Row | null>(null)
  const [requestingFor, setRequestingFor] = useState<string | null>(null)
  const [recording, setRecording] = useState<Row | null>(null)
  const [reversing, setReversing] = useState<Row | null>(null)
  const allowed = mayFinance(role.id, 'viewFinance', settings.finance)
  const canRecord = mayFinance(role.id, 'recordBill', settings.finance)
  const canRequest = mayFinance(role.id, 'requestPayment', settings.finance)
  const canSetBudget = mayFinance(role.id, 'setBudget', settings.finance)
  const canPay = mayFinance(role.id, 'recordPayment', settings.finance)
  const billsLive = useCollection('crm_bills', 'all', () => [], allowed)
  const vendorsLive = useCollection('crm_vendors', 'all', () => [], allowed)
  const budgetsLive = useCollection('crm_budgets', 'all', () => [], allowed)
  const paymentsLive = useCollection('crm_vendor_payments', 'all', () => [], allowed)
  const unitsLive = useCollection('crm_units', 'all', () => [], allowed && billOpen)
  if (!allowed) return <><TopBar title="Bills and vendors" /><EmptyState message="You do not have access to finance." /></>

  const { lists } = settings
  const activeOf = (items: { id: string; label: string; active: boolean }[]) => items.filter(item => item.active).map(({ id, label }) => ({ id, label }))
  const vendorName = (id: string) => String(vendorsLive.rows.find(vendor => vendor.id === id)?.name ?? id)
  const projectName = (id: string) => lists.projects.find(project => project.id === id)?.label ?? id
  const kindName = (id: string) => lists.vendorKinds.find(kind => kind.id === id)?.label ?? id
  const tdsSections = settings.finance.tax.tdsSections.filter(section => section.active).map(({ id, label }) => ({ id, label }))
  const context = { finance: settings.finance, entities: settings.entities, projectMeta: settings.projectMeta, departments: lists.departments, expenseHeads: lists.expenseHeads }
  const bills = filterBills(billsLive.rows, filters, vendorName).sort((a, b) => String(b.billDate).localeCompare(String(a.billDate)))
  const vendors = vendorsLive.rows.filter(vendor => vendorFilter === 'all' || (vendorFilter === 'archived') === (vendor.archived === true)).sort((a, b) => String(a.name).localeCompare(String(b.name)))
  const done = (message: string) => { setBillOpen(false); setVendorEdit(null); setCancelling(null); setRequestingFor(null); setRecording(null); setReversing(null); notify(message) }
  const setArchived = async (vendor: Row, archived: boolean) => {
    setBusy(true)
    const result = await archiveVendor(vendor.id, archived)
    setBusy(false)
    setArchiving(null)
    notify(result.ok ? (archived ? 'Vendor archived. Their old bills stay.' : 'Vendor restored.') : result.error)
  }
  const failed = billsLive.failed || vendorsLive.failed || paymentsLive.failed
  const retry = () => { billsLive.retry(); vendorsLive.retry(); budgetsLive.retry(); paymentsLive.retry() }
  const ageingData = vendorAgeing(billsLive.rows, istDate())
  const ageingRows = ageingData.byVendor.filter(row => row.outstandingPaise > 0).sort((a, b) => b.outstandingPaise - a.outstandingPaise)
  const overduePaise = ageingData.buckets.reduce((sum, bucket) => sum + bucket.total, 0)
  const payments = paymentsLive.rows.filter(row => !isReversalEntry(row)).sort((a, b) => Number(b.requested?.seconds ?? 0) - Number(a.requested?.seconds ?? 0))
  const paymentModes = lists.paymentModes.filter(item => item.active).map(({ id, label }) => ({ id, label }))
  const bankAccounts = settings.finance.bankAccounts.filter(account => !account.archived).map(({ id, label }) => ({ id, label }))

  return (
    <>
      <TopBar title="Bills and vendors">
        {canRecord && tab === 'bills' && <Button variant="primary" onClick={() => setBillOpen(true)}>Record bill</Button>}
        {canRecord && tab === 'vendors' && <Button variant="primary" onClick={() => setVendorEdit(blankVendor())}>Add vendor</Button>}
      </TopBar>
      <div ref={page} className="pad" tabIndex={-1}>
      {billWarning && <Banner tone="warn" refusal action={{ label: 'Close', onClick: () => setBillWarning('') }}>{billWarning}</Banner>}
      <Tabs label="Payables" tabs={[{ id: 'bills', label: 'Bills' }, { id: 'vendors', label: 'Vendors' }, { id: 'ageing', label: 'Ageing' }, { id: 'payments', label: 'Payments' }, { id: 'budget', label: 'Budget' }]} active={tab} onChange={setTab} />
      {tab === 'bills' && (
        <>
          <div className="pay-filters"><FilterBar label="Bill filters" search={<div className="ds-field"><input type="search" aria-label="Search bills" placeholder="Search number, bill number or vendor" value={filters.search} onChange={event => setFilters({ ...filters, search: event.target.value })} /></div>}>
            <Select label="Status" value={filters.status} onChange={status => setFilters({ ...filters, status })} options={[{ value: '', label: 'All statuses' }, ...['open', 'part-paid', 'paid', 'pending-approval', 'cancelled', 'rejected'].map(value => ({ value, label: billStatusOf({ status: value }).label }))]} />
            <Select label="Vendor" value={filters.vendorId} onChange={vendorId => setFilters({ ...filters, vendorId })} options={[{ value: '', label: 'All vendors' }, ...vendorsLive.rows.map(vendor => ({ value: vendor.id, label: String(vendor.name) }))]} />
            <Select label="Project" value={filters.projectId} onChange={projectId => setFilters({ ...filters, projectId })} options={[{ value: '', label: 'All projects' }, ...lists.projects.map(project => ({ value: project.id, label: project.label }))]} />
          </FilterBar></div>
          <DataList
            label="Bills" rows={bills} rowKey={row => row.id} loading={billsLive.loading} error={failed ? { message: 'Could not load bills.', onRetry: retry } : undefined}
            empty={{ message: billsLive.rows.length ? 'No bills match these filters.' : 'No bills yet.', action: canRecord && !billsLive.rows.length ? { label: 'Record bill', onClick: () => setBillOpen(true) } : undefined }}
            columns={[
              { key: 'number', header: 'Number', render: row => String(row.number ?? '–') },
              { key: 'vendor', header: 'Vendor', render: row => vendorName(String(row.vendorId)) },
              { key: 'billNo', header: 'Vendor bill no.', render: row => String(row.vendorBillNo || '–') },
              { key: 'project', header: 'Project', render: row => projectName(String(row.projectId)) },
              { key: 'date', header: 'Bill date', render: row => fmtDate(String(row.billDate)) },
              { key: 'due', header: 'Due', render: row => fmtDate(String(row.dueOn)) },
              { key: 'net', header: 'Net payable', render: row => <span className="num">{rupees(row.netPayablePaise)}</span> },
              { key: 'status', header: 'Status', render: row => { const status = billStatusOf(row); return <><Badge tone={status.tone}>{status.label}</Badge>{row.overBudget && <Badge tone="warn">Over budget</Badge>}<DuplicateMark bill={row} /></> } },
              { key: 'actions', header: 'Actions', render: row => (canRecord && canCancelBill(row) ? <Button size="sm" onClick={() => setCancelling(row)}>Cancel</Button> : null) },
            ]}
          />
        </>
      )}
      {tab === 'vendors' && (
        <>
          <FilterBar label="Vendor filters">
            <Select label="Show" compact value={vendorFilter} onChange={value => setVendorFilter(value as typeof vendorFilter)} options={[{ value: 'live', label: 'Active vendors' }, { value: 'archived', label: 'Archived vendors' }, { value: 'all', label: 'All vendors' }]} />
          </FilterBar>
          <DataList
            label="Vendors" rows={vendors} rowKey={row => row.id} loading={vendorsLive.loading} error={failed ? { message: 'Could not load vendors.', onRetry: retry } : undefined}
            empty={{ message: vendorsLive.rows.length ? 'No vendors here.' : 'No vendors yet.', action: canRecord && !vendorsLive.rows.length ? { label: 'Add vendor', onClick: () => setVendorEdit(blankVendor()) } : undefined }}
            columns={[
              { key: 'name', header: 'Name', render: row => String(row.name) },
              { key: 'kind', header: 'Kind', render: row => kindName(String(row.kindId)) },
              { key: 'pan', header: 'PAN', render: row => String(row.pan || '–') },
              { key: 'gstin', header: 'GSTIN', render: row => String(row.gstin || '–') },
              { key: 'terms', header: 'Terms', render: row => `${Number(row.termsDays) || 0} days` },
              { key: 'tds', header: 'TDS', render: row => String(row.tdsSection || '–') },
              { key: 'status', header: 'Status', render: row => <Badge tone={row.archived === true ? 'mute' : 'good'}>{row.archived === true ? 'Archived' : 'Active'}</Badge> },
              { key: 'actions', header: 'Actions', render: row => canRecord ? (
                <>
                  {row.archived !== true && <Button size="sm" onClick={() => setVendorEdit(vendorDraftOf(row))}>Edit</Button>}
                  {row.archived === true ? <Button size="sm" disabled={busy} onClick={() => setArchived(row, false)}>Restore</Button> : <Button size="sm" onClick={() => setArchiving(row)}>Archive</Button>}
                </>
              ) : null },
            ]}
          />
        </>
      )}
      {tab === 'ageing' && (
        <>
          <p>Owed to vendors <strong className="num">{rupees(ageingData.outstandingPaise)}</strong>, of which overdue <strong className="num">{rupees(overduePaise)}</strong>.</p>
          <DataList
            label="Ageing by vendor" rows={ageingRows} rowKey={row => row.vendorId} loading={billsLive.loading} error={failed ? { message: 'Could not load bills.', onRetry: retry } : undefined}
            empty={{ message: 'Nothing is owed to any vendor.' }}
            columns={[
              { key: 'vendor', header: 'Vendor', render: row => vendorName(row.vendorId) },
              { key: 'owed', header: 'Owed', render: row => <span className="num">{rupees(row.outstandingPaise)}</span> },
              ...ageingData.buckets.map((bucket, index) => ({ key: `b${index}`, header: `Overdue ${bucket.label} days`, render: (row: typeof ageingRows[number]) => <span className="num">{rupees(row.buckets[index]?.total)}</span> })),
              { key: 'actions', header: 'Actions', render: row => (canRequest ? <Button size="sm" onClick={() => setRequestingFor(row.vendorId)}>Request payment</Button> : null) },
            ]}
          />
        </>
      )}
      {tab === 'payments' && (
        <DataList
          label="Vendor payments" rows={payments} rowKey={row => row.id} loading={paymentsLive.loading} error={failed ? { message: 'Could not load payments.', onRetry: retry } : undefined}
          empty={{ message: paymentsEmptyMessage(ageingRows.length > 0) }}
          columns={[
            { key: 'number', header: 'Number', render: row => String(row.number ?? '–') },
            { key: 'vendor', header: 'Vendor', render: row => vendorName(String(row.vendorId)) },
            { key: 'amount', header: 'Amount', render: row => <span className="num">{rupees(row.amountPaise)}</span> },
            { key: 'status', header: 'Status', render: row => { const status = paymentStatusOf(row); return <Badge tone={status.tone}>{status.label}</Badge> } },
            { key: 'paid', header: 'Paid on', render: row => (row.paidOn ? fmtDate(String(row.paidOn)) : '–') },
            { key: 'utr', header: 'UTR or reference', render: row => String(row.reference || '–') },
            { key: 'actions', header: 'Actions', render: row => (
              <>
                {canPay && canRecordPayment(row) && <Button size="sm" onClick={() => setRecording(row)}>Record payment</Button>}
                {canPay && canReversePayment(row) && <Button size="sm" onClick={() => setReversing(row)}>Reverse</Button>}
              </>
            ) },
          ]}
        />
      )}
      {tab === 'budget' && (
        <BudgetPanel period={settings.finance.budget.period} warnBp={settings.finance.budget.warnBp} projects={lists.projects.filter(project => project.active && settings.projectMeta[project.id]?.archived !== true).map(({ id, label }) => ({ id, label }))}
          departments={activeOf(lists.departments)} heads={activeOf(lists.expenseHeads)} budgets={budgetsLive.rows} bills={billsLive.rows} loading={billsLive.loading || budgetsLive.loading}
          failed={failed || budgetsLive.failed} retry={retry} canSet={canSetBudget} notify={notify} />
      )}
      </div>
      {billOpen && (
        <BillDialog settings={context} vendors={vendorsLive.rows} bills={billsLive.rows} budgets={budgetsLive.rows} units={unitsLive.rows} projects={lists.projects.filter(project => project.active && settings.projectMeta[project.id]?.archived !== true).map(({ id, label }) => ({ id, label }))}
          departments={activeOf(lists.departments)} heads={activeOf(lists.expenseHeads)} tdsSections={tdsSections} onClose={() => setBillOpen(false)} onDone={(message, stays) => { if (!stays) return done(message); setBillOpen(false); setBillWarning(message) }} />
      )}
      {vendorEdit && <VendorDialog initial={vendorEdit} vendors={vendorsLive.rows} kinds={activeOf(lists.vendorKinds)} tdsSections={vendorTdsIds(settings.finance).map(id => ({ id, label: tdsSections.find(section => section.id === id)?.label ?? '' }))} onClose={() => setVendorEdit(null)} onDone={done} />}
      {cancelling && <BillCancelDialog bill={cancelling} onClose={() => setCancelling(null)} onDone={done} />}
      {requestingFor && <VendorPaymentRequestDialog vendorId={requestingFor} vendorName={vendorName(requestingFor)} lines={payableLines(billsLive.rows, paymentsLive.rows, requestingFor)} onClose={() => setRequestingFor(null)} onDone={done} />}
      {recording && <VendorPaymentRecordDialog payment={recording} vendorName={vendorName(String(recording.vendorId))} modes={paymentModes} bankAccounts={bankAccounts} onClose={() => setRecording(null)} onDone={done} />}
      {reversing && <VendorPaymentReverseDialog payment={reversing} onClose={() => setReversing(null)} onDone={done} />}
      {archiving && (
        <ConfirmDialog title="Archive vendor" body={`${String(archiving.name)} gets no new bills once archived. Their old bills and payments stay, and you can restore them later.`} confirmLabel="Archive vendor" destructive busy={busy}
          onConfirm={() => setArchived(archiving, true)} onCancel={() => setArchiving(null)} />
      )}
    </>
  )
}
