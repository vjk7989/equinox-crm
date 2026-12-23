import { taxContext } from '../../functions/src/crm/taxSnapshot'
import { useState } from 'react'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList, type DataColumn } from '../ui/DataList'
import { Field } from '../ui/Field'
import { Panel } from '../ui/Panel'
import { Select } from '../ui/Select'
import { Segmented } from '../ui/Segmented'
import { inr } from '../data/util'
import { useCrmSettings } from '../crm/crmSettings'
import { entityOfProject, type Entity, type ProjectMeta } from '../../functions/src/crm/entityLib'
import { istDate } from '../../functions/src/crm/moneyLib'
import type { CashMonth } from '../../functions/src/crm/cashFlowLib'
import { archiveCashItem, archiveLoan, forecastOf, loanSummary, openingFromAccounts, signedRupeesToPaise, type Row } from './cashFlowClient'
import { CashItemDialog, LoanDetailDialog, LoanDialog } from './LoanDialog'

const rupees = (paise: number) => inr(paise / 100)
const signedRupees = (paise: number) => String(paise / 100)
type Horizon = '6' | '12'

export type CashFlowPanelProps = {
  payments: Row[]; certs: Row[]; bills: Row[]; loans: Row[]; items: Row[]; entities: { id: string; name: string }[]
  accounts?: { archived: boolean; openingBalancePaise?: number; openingAsOf?: string }[]
  loading?: boolean; failed?: boolean; retry?: () => void; today?: string; canAct?: boolean; onChanged?: (message: string) => void
}

export function monthColumns(): DataColumn<CashMonth>[] {
  return [
    { key: 'month', header: 'Month', render: month => <>{month.key}{month.hasOverdue && <> <Badge tone="warn">Includes overdue</Badge></>}</> },
    { key: 'in', header: 'Money in', render: month => <span className="num">{rupees(month.inflowPaise)}</span> },
    { key: 'out', header: 'Money out', render: month => <span className="num">{rupees(month.outflowPaise)}</span> },
    { key: 'net', header: 'Net', render: month => <span className="num">{rupees(month.netPaise)}</span> },
    { key: 'closing', header: 'Closing balance', render: month => (month.negative ? <Badge tone="bad">{rupees(month.closingPaise)} (negative)</Badge> : <span className="num">{rupees(month.closingPaise)}</span>) },
  ]
}

// A record's company: the one stamped on it, else that of its project.
export const companyOf = (row: Row, settings: { entities: Entity[]; projectMeta: Record<string, ProjectMeta> }): string => String(row.entityId || entityOfProject(settings, String(row.projectId ?? '')).id)

export function CashFlowPanel(props: CashFlowPanelProps) {
  const { entities, loading, failed, retry, today = istDate(), canAct = true, onChanged } = props
  const settings = useCrmSettings()
  const [company, setCompany] = useState('') // '' is every company
  const ofCompany = <TRow,>(rows: TRow[]): TRow[] => (company ? rows.filter(row => companyOf(row as Row, settings) === company) : rows)
  const [payments, bills, loans, items, accounts] = [ofCompany(props.payments), ofCompany(props.bills), ofCompany(props.loans), ofCompany(props.items), ofCompany(props.accounts ?? [])]
  const certs = props.certs
  const [horizon, setHorizon] = useState<Horizon>('6')
  const [typed, setTyped] = useState<string | null>(null) // null: not overridden, use the bank accounts' figure
  const [editLoan, setEditLoan] = useState<Row | 'new' | null>(null)
  const [detail, setDetail] = useState<Row | null>(null)
  const [editItem, setEditItem] = useState<Row | 'new' | null>(null)
  const [error, setError] = useState('')
  const fromAccounts = openingFromAccounts(accounts)
  const opening = typed ?? (fromAccounts ? signedRupees(fromAccounts.paise) : '')
  const openingPaise = opening.trim() ? signedRupeesToPaise(opening) : 0
  const forecast = forecastOf({ today, horizonMonths: Number(horizon), openingPaise: openingPaise ?? 0, payments, certs, bills, loans, items, tax: taxContext(settings) })
  const error$ = failed && retry ? { message: 'Could not load cash flow data', onRetry: retry } : undefined
  const done = (message: string) => { setEditLoan(null); setDetail(null); setEditItem(null); onChanged?.(message) }
  const archive = async (work: () => Promise<{ ok: true } | { ok: false; error: string }>, message: string) => {
    setError('')
    const result = await work()
    if (result.ok) onChanged?.(message); else setError(result.error)
  }
  const loanColumns: DataColumn<Row>[] = [
    { key: 'lender', header: 'Lender', render: loan => <>{String(loan.lender ?? '')}{loan.archived === true && <> <Badge tone="mute">Archived</Badge></>}</> },
    { key: 'principal', header: 'Amount', render: loan => <span className="num">{rupees(Number(loan.principalPaise) || 0)}</span> },
    { key: 'out', header: 'Outstanding', render: loan => <span className="num">{rupees(loanSummary(loan, today).outstandingPaise)}</span> },
    { key: 'next', header: 'Next instalment', render: loan => { const next = loanSummary(loan, today).next; return next ? `${next.dueOn}: ${rupees(next.emiPaise)}` : 'None due' } },
    { key: 'act', header: 'Action', render: loan => (
      <>
        <Button size="sm" onClick={() => setDetail(loan)}>Schedule and entries</Button>
        {canAct && loan.archived !== true && <Button size="sm" onClick={() => setEditLoan(loan)}>Edit</Button>}
        {canAct && <Button size="sm" onClick={() => archive(() => archiveLoan(loan.id, loan.archived !== true), loan.archived === true ? 'Loan restored.' : 'Loan archived.')}>{loan.archived === true ? 'Restore' : 'Archive'}</Button>}
      </>
    ) },
  ]
  const itemColumns: DataColumn<Row>[] = [
    { key: 'label', header: 'Planned payment', render: item => <>{String(item.label ?? '')}{item.archived === true && <> <Badge tone="mute">Archived</Badge></>}</> },
    { key: 'due', header: 'Due on', render: item => String(item.dueOn ?? '') },
    { key: 'amount', header: 'Amount', render: item => <span className="num">{rupees(Number(item.amountPaise) || 0)}</span> },
    { key: 'act', header: 'Action', render: item => canAct && (
      <>
        {item.archived !== true && <Button size="sm" onClick={() => setEditItem(item)}>Edit</Button>}
        <Button size="sm" onClick={() => archive(() => archiveCashItem(item.id, item.archived !== true), item.archived === true ? 'Item restored.' : 'Item archived.')}>{item.archived === true ? 'Restore' : 'Archive'}</Button>
      </>
    ) },
  ]
  return (
    <div>
      <p className="muted">Money expected from buyers includes GST.</p>
      <Panel title="Cash flow forecast" actions={<Segmented label="Months ahead" value={horizon} onChange={setHorizon} options={[{ id: '6', label: '6 months' }, { id: '12', label: '12 months' }]} />}>
        {entities.length > 1 && <Select label="Company" value={company} options={[{ value: '', label: 'All companies' }, ...entities.map(entity => ({ value: entity.id, label: entity.name }))]} onChange={value => { setCompany(value); setTyped(null) }} />}
        <Field label="Opening balance (₹)" hint={typed === null && fromAccounts ? `From bank accounts, as of ${fromAccounts.asOf}. Type to change it for this view.` : 'Bank and cash in hand today'} error={openingPaise === null ? 'Enter a valid amount' : undefined}><input inputMode="decimal" value={opening} onChange={event => setTyped(event.target.value)} /></Field>
        <DataList label="Cash flow by month" rows={forecast.months} columns={monthColumns()} rowKey={month => month.key} loading={loading} error={error$} empty={{ message: 'No forecast yet.' }} />
        {forecast.undatedInflowPaise > 0 && <Banner tone="info">{rupees(forecast.undatedInflowPaise)} of receivables have no due date and are not in the months above.</Banner>}
      </Panel>
      {error && <Banner tone="bad">{error}</Banner>}
      <Panel title="Loans" actions={canAct && <Button size="sm" variant="primary" onClick={() => setEditLoan('new')}>Add loan</Button>}>
        <DataList label="Loans" rows={loans} columns={loanColumns} rowKey={loan => loan.id} loading={loading} error={error$} empty={{ message: 'No loans recorded.' }} />
      </Panel>
      <Panel title="Planned payments" actions={canAct && <Button size="sm" variant="primary" onClick={() => setEditItem('new')}>Add planned payment</Button>}>
        <DataList label="Planned payments" rows={items} columns={itemColumns} rowKey={item => item.id} loading={loading} error={error$} empty={{ message: 'No planned payments.' }} />
      </Panel>
      {editLoan && <LoanDialog loan={editLoan === 'new' ? undefined : editLoan} entities={entities} onClose={() => setEditLoan(null)} onDone={done} />}
      {detail && <LoanDetailDialog loan={detail} canAct={canAct} onClose={() => setDetail(null)} onDone={done} />}
      {editItem && <CashItemDialog item={editItem === 'new' ? undefined : editItem} entities={entities} onClose={() => setEditItem(null)} onDone={done} />}
    </div>
  )
}
