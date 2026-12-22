import { useRef, useState } from 'react'
import { Download } from 'lucide-react'
import { collection, getDocs, where } from 'firebase/firestore'
import { db } from '../../firebase'
import type { Payslip, RunTotals } from '../../../functions/src/hr/payrollLib'
import { Chip } from '../../ui'
import { Button } from '../../ui/Button'
import { Field } from '../../ui/Field'
import { Select } from '../../ui/Select'
import { ConfirmDialog } from '../../ui/Dialog'
import { inr } from '../../data/util'
import { canCreate } from '../../auth/roles'
import { useCrm } from '../../crm/context'
import { hrPayrollApprove, hrPayrollCompute, hrSubmit } from '../api'
import { epfEcrCsv, esiCsv, ptCsv, tdsCsv, type RegisterRow } from '../registers'
import type { HrSettings } from '../settings'
import { useAllRequests, useCollection, useDocument, useEmployees } from '../store'
import { Banner } from '../../ui/Banner'
import { EmptyState } from '../../ui/EmptyState'
import { StatTile } from '../../ui/StatTile'
import '../../styles/hr-payroll.css'

type Run = { month: string; status: 'computed' | 'approved'; totals?: RunTotals; skipped?: { empId: string; name: string; reason: string }[]; emailedAt?: number | null }
type Private = Record<string, unknown>
type PayrollProps = { settings: HrSettings; notify: (message: string) => void }

const thisMonth = () => new Date().toISOString().slice(0, 7)
const field = (data: Private | undefined, key: string): string | undefined => {
  const personal = data?.personal
  const nested = personal && typeof personal === 'object' ? (personal as Private)[key] : undefined
  const value = data?.[key] ?? nested
  return typeof value === 'string' ? value : undefined
}

function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
  const link = Object.assign(document.createElement('a'), { href: url, download: name })
  link.click()
  URL.revokeObjectURL(url)
}

function Lines({ title, lines }: { title: string; lines: { name: string; amount: number }[] }) {
  return lines.length ? <div className="pr-lines"><b>{title}</b>{lines.map((line, index) => <div key={line.name + index}><span>{line.name}</span><span className="num">{inr(line.amount)}</span></div>)}</div> : null
}

function IncentiveForm({ employees, month, label, onSubmit }: { employees: { id: string; name: string }[]; month: string; label: string; onSubmit: (payload: Record<string, unknown>) => Promise<void> }) {
  const [empId, setEmpId] = useState('')
  const [amount, setAmount] = useState('')
  const [text, setText] = useState('')
  const [note, setNote] = useState('')
  const valid = empId !== '' && Number(amount) > 0
  return (
    <div className="pr-incentive">
      <Select label="Employee" value={empId} options={[{ value: '', label: 'Choose…' }, ...employees.map(item => ({ value: item.id, label: item.name }))]} onChange={value => setEmpId(value)} />
      <div className="two-col">
        <label className="in"><span>Amount (₹)</span><input type="number" inputMode="decimal" min={0} value={amount} onChange={event => setAmount(event.target.value)} /></label>
        <label className="in"><span>Label</span><input value={text} maxLength={60} placeholder={label} onChange={event => setText(event.target.value)} /></label>
      </div>
      <label className="in"><span>Note (optional)</span><input value={note} maxLength={120} onChange={event => setNote(event.target.value)} /></label>
      <Button variant="primary" disabled={!valid} onClick={() => void onSubmit({ empId, month, amount: Number(amount), label: text.trim(), note: note.trim() }).then(() => { setAmount(''); setText(''); setNote('') })}>Submit for approval</Button>
    </div>
  )
}

export function Payroll({ settings, notify }: PayrollProps) {
  const { role } = useCrm()
  const canEdit = canCreate(role, 'hr-payroll')
  const [month, setMonth] = useState(thisMonth)
  const [open, setOpen] = useState('')
  const [busy, setBusy] = useState(false)
  const [approving, setApproving] = useState(false)
  const run = useDocument<Run>('hr_payroll_runs', month)
  const payslips = useCollection<Payslip & { id: string }>('hr_payslips', [where('month', '==', month)], month)
  const employees = useEmployees()
  const requests = useAllRequests(true)
  const nameOf = (id: string) => employees.rows.find(employee => employee.id === id)?.name ?? id
  const verified = settings.statutory.verified
  const incentivesOn = canEdit && settings.incentives.enabled
  const submitIncentive = async (payload: Record<string, unknown>) => {
    const result = await hrSubmit({ type: 'incentive', payload })
    notify(result.ok ? `${settings.incentives.label} sent to admin for approval` : result.error)
  }
  const status = run.data?.status
  const locked = status === 'approved'
  const queue = requests.rows.filter(request => (request.type === 'reimbursement' || request.type === 'advance' || request.type === 'incentive') && request.status !== 'rejected')

  const act = async (action: () => Promise<{ ok: boolean; error?: string }>, done: string) => {
    setBusy(true)
    const result = await action()
    setBusy(false)
    notify(result.ok ? done : result.error ?? 'Something went wrong')
  }
  // Statutory ids are only needed for a register download, so they are read then, not on every page open.
  const reading = useRef(false)
  const downloadRegister = async (label: string, build: (rows: RegisterRow[]) => string) => {
    if (reading.current) return
    reading.current = true
    let snapshot
    try { snapshot = await getDocs(collection(db, 'hr_private')) } finally { reading.current = false }
    const owners = new Map(snapshot.docs.map(item => [item.id, item.data() as Private]))
    const rows = payslips.rows.map(slip => {
      const owner = owners.get(slip.employeeId)
      return { name: nameOf(slip.employeeId), uan: field(owner, 'uan'), esiNo: field(owner, 'esiNo'), pan: field(owner, 'pan'), slip }
    })
    download(`${label.toLowerCase().replace(/ /g, '-')}-${month}.csv`, build(rows))
  }
  const registers: [string, (rows: RegisterRow[]) => string][] = [['EPF ECR', epfEcrCsv], ['ESI', esiCsv], ['Professional tax', ptCsv], ['TDS', tdsCsv]]

  return (<>
    <div className="hr-toolbar">
      <Field label="Payroll month" required><input type="month" value={month} onChange={event => { if (event.target.value) setMonth(event.target.value) }} /></Field>
      {canEdit && !locked && <Button disabled={busy || !verified} onClick={() => void act(() => hrPayrollCompute(month), 'Payroll computed')}>{status ? 'Recompute' : 'Compute'}</Button>}
      {canEdit && status === 'computed' && <Button variant="primary" disabled={busy} onClick={() => setApproving(true)}>Approve</Button>}
    </div>
    {approving && <ConfirmDialog title={`Approve payroll for ${month}?`} destructive confirmLabel="Approve and lock" busy={busy}
      body={<>This locks the month, the attendance and every payslip.{run.data?.totals && <> {run.data.totals.count} payslip{run.data.totals.count === 1 ? '' : 's'}, net total <b>{inr(run.data.totals.net)}</b>.</>}</>}
      onCancel={() => setApproving(false)} onConfirm={() => { setApproving(false); void act(() => hrPayrollApprove(month), 'Payroll approved and released') }} />}
    <div className="pad">
      {!canEdit && <div className="note">You can view payroll but not change it.</div>}
      {canEdit && !verified && <div className="note">Statutory rates (EPF, ESI, PT, TDS) are not verified yet. Ask your accountant to confirm them in HR Settings; Compute stays off until then.</div>}
      {status && <div className="pr-status"><Chip v={locked ? 'Approved' : 'Computed'} color={locked ? 'green' : 'yellow'} />{locked && <span className="muted">Locked and read-only{run.data?.emailedAt ? ' · payslips emailed' : ''}</span>}</div>}
      {run.data?.totals && (
        <div className="stat-grid">
          {([['Employees', String(run.data.totals.count)], ['Gross', inr(run.data.totals.gross)], ['Deductions', inr(run.data.totals.deductions)], ['Net pay', inr(run.data.totals.net)]] as const).map(([label, value]) => <StatTile key={label} label={label} value={value} />)}
        </div>
      )}
      {!!run.data?.skipped?.length && <div className="note">Skipped: {run.data.skipped.map(item => `${item.name} (${item.reason})`).join(', ')}</div>}
      <div className="panel">
        <div className="ph"><h3>Payslips</h3>
          {payslips.rows.length > 0 && <div className="pr-regs">{registers.map(([label, build]) => <Button key={label} onClick={() => void downloadRegister(label, build).catch(() => notify('Could not read the statutory ids. Try again.'))}><Download size={14} />{label}</Button>)}</div>}
        </div>
        {payslips.error && <Banner tone="bad">{payslips.error}</Banner>}
        {payslips.rows.length > 0 && <div className="pr-colhead"><span>Employee</span><span>Paid days</span><span>Gross</span><span>Deductions</span><span>Net</span></div>}
        <ul className="pr-list">
          {payslips.rows.map(slip => (
            <li key={slip.id} className="pr-row">
              <Button variant="link" className="pr-head" aria-expanded={open === slip.id} onClick={() => setOpen(open === slip.id ? '' : slip.id)}>
                <b className="pr-name">{nameOf(slip.employeeId)}</b>
                <span className="pr-cell"><small>Paid days</small>{slip.paidDays}/{slip.calendarDays}</span>
                <span className="pr-cell"><small>Gross</small>{inr(slip.gross)}</span>
                <span className="pr-cell"><small>Deductions</small>{inr(slip.totalDeductions)}</span>
                <span className="pr-cell"><small>Net</small><b>{inr(slip.net)}</b></span>
              </Button>
              {open === slip.id && (
                <div className="pr-detail">
                  <Lines title="Earnings" lines={slip.earnings} />
                  <Lines title="Reimbursements" lines={slip.reimbursements} />
                  <Lines title="Deductions" lines={slip.deductions} />
                  {slip.carryForward > 0 && <div className="muted">{inr(slip.carryForward)} carried forward to next month</div>}
                  <div className="muted">Employer: EPF {inr(slip.employer.epf)} · EPS {inr(slip.employer.eps)} · ESI {inr(slip.employer.esi)}</div>
                </div>
              )}
            </li>
          ))}
          {!payslips.rows.length && !payslips.loading && <EmptyState message={status ? 'No payslips for this month.' : 'Not computed yet.'} />}
        </ul>
      </div>
      {incentivesOn && !locked && (
        <div className="panel">
          <h3>Add {settings.incentives.label.toLowerCase()} for {month}</h3>
          <IncentiveForm employees={employees.rows} month={month} label={settings.incentives.label} onSubmit={submitIncentive} />
        </div>
      )}
      <div className="panel">
        <h3>Claims, advances and incentives</h3>
        <p className="muted">Showing open requests and the last 12 months.</p>
        <ul className="pr-list">
          {queue.map(request => (
            <li key={request.id} className="pr-row pr-q">
              <b className="pr-name">{request.type === 'advance' ? 'Advance' : request.type === 'incentive' ? String(request.payload.label || settings.incentives.label) : 'Reimbursement'} · {request.employeeEmail}</b>
              <span className="pr-cell">{inr(Number(request.payload.amount) || 0)}</span>
              <Chip v={request.status === 'approved' ? 'Approved' : 'Pending'} color={request.status === 'approved' ? 'green' : 'yellow'} />
            </li>
          ))}
          {!queue.length && <EmptyState message="No claims or advances." />}
        </ul>
      </div>
    </div>
  </>)
}
