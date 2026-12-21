import { useMemo, useState } from 'react'
import { where } from 'firebase/firestore'
import { useCrm } from '../crm/context'
import { useCrmSettings } from '../crm/crmSettings'
import { useCollection } from '../crm/receivablesClient'
import { buildRegisters, defaultPeriod, downloadFile, missingLedgers, otherWarnings, periodProblem, requestExport, type ExportKind, type Row } from '../finance/registersClient'
import { mayFinance } from '../../functions/src/crm/financeSettingsLib'
import type { GstRegister, GstRow, TdsReceipt, TdsRow } from '../../functions/src/crm/registersLib'
import { inrExact } from '../data/util'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList, type DataColumn } from '../ui/DataList'
import { Field } from '../ui/Field'
import { Panel } from '../ui/Panel'
import { Select } from '../ui/Select'
import { StatTile } from '../ui/StatTile'
import { Tabs } from '../ui/Tabs'
import { TopBar } from '../ui/TopBar'
import '../styles/taxRegisters.css'

type TabId = 'gst-output' | 'gst-input' | 'tds-payable' | 'tds-receivable'
const TABS: { id: TabId; label: string }[] = [{ id: 'gst-output', label: 'GST output' }, { id: 'gst-input', label: 'GST input' }, { id: 'tds-payable', label: 'TDS payable' }, { id: 'tds-receivable', label: 'TDS receivable' }]
const ACCOUNTING: { kind: ExportKind; label: string }[] = [
  { kind: 'tally', label: 'Tally Prime XML' }, { kind: 'zoho-payments', label: 'Zoho customer payments' }, { kind: 'zoho-bills', label: 'Zoho bills' }, { kind: 'zoho-vendor-payments', label: 'Zoho vendor payments' },
]
const rupees = (paise: number) => inrExact(paise / 100)

const gstColumns: DataColumn<GstRow>[] = [
  { key: 'date', header: 'Date', render: row => row.date },
  { key: 'ref', header: 'Ref', render: row => row.ref },
  { key: 'taxable', header: 'Taxable', render: row => rupees(row.taxablePaise) },
  { key: 'cgst', header: 'CGST', render: row => rupees(row.cgst) },
  { key: 'sgst', header: 'SGST', render: row => rupees(row.sgst) },
  { key: 'igst', header: 'IGST', render: row => rupees(row.igst) },
  { key: 'total', header: 'GST total', render: row => rupees(row.totalPaise) },
]
const tdsColumns: DataColumn<TdsRow>[] = [
  { key: 'fy', header: 'FY', render: row => row.fy },
  { key: 'quarter', header: 'Quarter', render: row => row.quarter },
  { key: 'section', header: 'Section', render: row => row.section },
  { key: 'tds', header: 'TDS', render: row => rupees(row.tdsPaise) },
  { key: 'count', header: 'Entries', render: row => String(row.count) },
]
const buyerColumns: DataColumn<TdsReceipt>[] = [
  { key: 'date', header: 'Date', render: row => row.date },
  { key: 'ref', header: 'Ref', render: row => row.id },
  { key: 'challan', header: 'Challan', render: row => row.challan ?? '' },
  { key: 'tds', header: 'TDS', render: row => rupees(row.tdsPaise) },
]

export type TaxRegistersViewProps = {
  entities: { id: string; name: string }[]; entityId: string; onEntity: (id: string) => void
  data: { receipts: Row[]; bills: Row[]; payouts: Row[] }
  loading?: boolean; failed?: boolean; retry?: () => void
  today?: string; canExport?: boolean; isAdmin?: boolean
  exporter?: typeof requestExport; saver?: typeof downloadFile
}

export function TaxRegistersView({ entities, entityId, onEntity, data, loading, failed, retry, today, canExport, isAdmin, exporter = requestExport, saver = downloadFile }: TaxRegistersViewProps) {
  const initial = defaultPeriod(today)
  const [tab, setTab] = useState<TabId>('gst-output')
  const [from, setFrom] = useState(initial.from)
  const [to, setTo] = useState(initial.to)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [warnings, setWarnings] = useState<string[]>([])
  const problem = periodProblem(from, to)
  const registers = useMemo(() => (problem ? null : buildRegisters(data, { from, to })), [data, from, to, problem])
  const error$ = failed && retry ? { message: 'Could not load the registers', onRetry: retry } : undefined

  const run = async (kind: ExportKind) => {
    if (problem) { setError(problem); return }
    setBusy(kind)
    setError('')
    const result = await exporter(kind, entityId, from, to)
    setBusy('')
    if (!result.ok) { setError(result.error); return }
    setWarnings(result.data.warnings ?? [])
    saver(result.data)
  }
  const missing = missingLedgers(warnings)
  const notes = otherWarnings(warnings)
  const csvButton = (kind: ExportKind) => <Button size="sm" busy={busy === kind} disabled={!canExport || !entityId || !!problem || !!busy} onClick={() => run(kind)}>Export CSV</Button>
  const totals = (register: GstRegister) => (
    <div className="stat-grid">
      <StatTile label="Taxable" value={rupees(register.totals.taxablePaise)} />
      <StatTile label="CGST" value={rupees(register.totals.cgst)} />
      <StatTile label="SGST" value={rupees(register.totals.sgst)} />
      <StatTile label="IGST" value={rupees(register.totals.igst)} />
      <StatTile label="GST total" value={rupees(register.totals.totalPaise)} />
    </div>
  )
  const gstList = (name: string, register: GstRegister) => <DataList label={name} rows={register.rows} columns={gstColumns} rowKey={row => `${row.ref}|${row.date}|${row.totalPaise}`} loading={loading} error={error$} empty={{ message: 'No entries in this period.' }} />

  return (
    <Panel>
      <div className="tr-filters" role="group" aria-label="Register filters">
        <div className="tr-company"><Select label="Company" value={entityId} onChange={onEntity} options={entities.map(item => ({ value: item.id, label: item.name }))} /></div>
        <Field label="From" required error={problem || undefined}><input type="date" value={from} onChange={event => setFrom(event.target.value)} /></Field>
        <Field label="To" required><input type="date" value={to} onChange={event => setTo(event.target.value)} /></Field>
      </div>
      {error && <Banner tone="bad">{error}</Banner>}
      {missing.length > 0 && (
        <Banner tone="warn">
          Not exported because these ledgers are not set: {missing.join(', ')}. {isAdmin ? <a href="#/settings/crm/finance">Set them in Finance settings, Ledger names</a> : 'Ask an admin to set them in Finance settings, Ledger names.'}
        </Banner>
      )}
      {notes.length > 0 && <Banner tone="info">{notes.join('. ')}</Banner>}
      {registers && registers.untaxedReceipts > 0 && <Banner tone="info">{registers.untaxedReceipts} receipt(s) in this period have no GST record and are left out of GST output.</Banner>}
      <Tabs label="Registers" tabs={TABS} active={tab} onChange={setTab} />
      <div className="tr-actions">{csvButton(tab)}</div>
      {tab === 'gst-output' && (registers ? <>{totals(registers.gstOutput)}{gstList('GST output register', registers.gstOutput)}</> : null)}
      {tab === 'gst-input' && (registers ? <>{totals(registers.gstInput)}{gstList('GST input register', registers.gstInput)}</> : null)}
      {tab === 'tds-payable' && registers && <DataList label="TDS payable" rows={registers.tdsPayable} columns={tdsColumns} rowKey={row => `${row.fy}|${row.quarter}|${row.section}`} loading={loading} error={error$} empty={{ message: 'No TDS deducted in this period.' }} />}
      {tab === 'tds-receivable' && registers && (
        <>
          <div className="stat-grid"><StatTile label="TDS deposited by buyers" value={rupees(registers.tdsReceivable.totalPaise)} /></div>
          <DataList label="TDS receivable" rows={registers.tdsReceivable.rows} columns={buyerColumns} rowKey={row => row.id} loading={loading} error={error$} empty={{ message: 'No buyer TDS with a challan in this period.' }} />
        </>
      )}
      <h3>Accounting exports</h3>
      <div className="tr-actions" role="group" aria-label="Accounting exports">
        {ACCOUNTING.map(item => <Button key={item.kind} size="sm" busy={busy === item.kind} disabled={!canExport || !entityId || !!problem || !!busy} onClick={() => run(item.kind)}>{item.label}</Button>)}
      </div>
    </Panel>
  )
}

export function TaxRegisters() {
  const { role } = useCrm()
  const settings = useCrmSettings()
  const entities = settings.entities.filter(item => !item.archived)
  const [picked, setPicked] = useState('')
  const entityId = picked || entities[0]?.id || ''
  const allowed = mayFinance(role.id, 'viewFinance', settings.finance)
  const on = allowed && !!entityId
  const filter = () => [where('entityId', '==', entityId)]
  const receipts = useCollection('crm_receipts', entityId, filter, on)
  const bills = useCollection('crm_bills', entityId, filter, on)
  const payouts = useCollection('crm_commission_payouts', entityId, filter, on)
  const data = useMemo(() => ({ receipts: receipts.rows, bills: bills.rows, payouts: payouts.rows }), [receipts.rows, bills.rows, payouts.rows])
  return (
    <>
      <TopBar title="Tax registers" />
      <div className="pad">
      {!allowed
        ? <Banner tone="warn">You do not have access to the finance registers.</Banner>
        : <TaxRegistersView entities={entities} entityId={entityId} onEntity={setPicked} data={data} loading={receipts.loading || bills.loading || payouts.loading} failed={receipts.failed || bills.failed || payouts.failed}
            retry={() => { receipts.retry(); bills.retry(); payouts.retry() }} canExport={mayFinance(role.id, 'export', settings.finance)} isAdmin={role.id === 'admin'} />}
      </div>
    </>
  )
}
