import { NoticesCard } from '../NoticesCard'
import { useMemo, useState } from 'react'
import { where } from 'firebase/firestore'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { AttendanceDay } from '../../../functions/src/hr/types'
import { summariseMonth } from '../../../functions/src/hr/attendanceLib'
import { checkLeaveRequest, countLeaveDays, leaveAvailable, withCompOff } from '../../../functions/src/hr/leaveLib'
import { currentStepIndex } from '../../../functions/src/hr/approvalsLib'
import { effectiveShift } from '../../../functions/src/hr/settingsLib'
import { fmtDate } from '../../data/util'
import { hrDecide, hrSubmit, openStoredFile } from '../api'
import type { HrEnv } from '../env'
import { Empty, MonthCalendar, Pill, REQUEST_LABELS, STATUS_TONE, Tabs, describeRequest, money, monthLabel, monthOf, shiftMonth, timeOf, todayIst } from '../hrUi'
import { useApprovalsForMe, useAllRequests, useCollection, useAttendance, useDocument, useMyAssets, useMyEmployee, useMyLetters, useMyPayslips, useMyRequests, type EmployeeRecord, type RequestRecord, type WithId } from '../store'
import { ConfirmDialog } from '../../ui/Dialog'
import { SkeletonRows } from '../../ui/Skeleton'
import { StatTile } from '../../ui/StatTile'
import { Banner } from '../../ui/Banner'
import '../../styles/hr.css'

export const MY_HR_TABS = [
  { id: 'attendance', label: 'Attendance' },
  { id: 'leave', label: 'Leave' },
  { id: 'payslips', label: 'Payslips' },
  { id: 'claims', label: 'Claims' },
  { id: 'letters', label: 'Letters' },
  { id: 'assets', label: 'Assets' },
  { id: 'kpis', label: 'My KPIs' },
  { id: 'appraisal', label: 'Appraisal' },
  { id: 'resign', label: 'Resign' },
  { id: 'approvals', label: 'Approvals' },
] as const
export type MyHrTab = (typeof MY_HR_TABS)[number]['id']
export const isMyHrTab = (value: string): value is MyHrTab => MY_HR_TABS.some(tab => tab.id === value)

type TabProps = { env: HrEnv; employee: WithId<EmployeeRecord> }

function AttendanceTab({ env, employee }: TabProps) {
  const [month, setMonth] = useState(monthOf(todayIst()))
  const attendance = useAttendance({ email: env.user.email }, month)
  const presence = useDocument<{ firstPing?: number; lastPing?: number }>('hr_presence', `${env.user.email}_${todayIst()}`)
  const shift = effectiveShift(employee, env.role.id, env.settings)
  const byDate = useMemo(() => new Map(attendance.rows.map(row => [row.date, row])), [attendance.rows])
  const holidays = useMemo(() => new Map(env.settings.holidays.map(item => [item.date, item.name])), [env.settings.holidays])
  const summary = shift ? summariseMonth(attendance.rows as unknown as AttendanceDay[], shift) : null
  return (
    <>
      <div className="hr-card hr-today">
        <b>Today</b>
        <span>{presence.data?.firstPing ? `Active since ${timeOf(presence.data.firstPing)}, last seen ${timeOf(presence.data.lastPing)}` : 'Not seen yet today. Attendance is recorded while you use the CRM.'}</span>
        {shift && <span className="hr-muted">Shift {shift.name}: {shift.start} to {shift.end}</span>}
      </div>
      <div className="hr-monthbar">
        <button className="btn ico" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft size={16} /></button>
        <b>{monthLabel(month)}</b>
        <button className="btn ico" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight size={16} /></button>
      </div>
      {env.settings.regularize.enabled && <FixAttendanceForm env={env} />}
      {summary && (
        <div className="stat-grid">
          <StatTile label="Paid days" value={String(summary.paidDays)} />
          <StatTile label="Present" value={String(summary.presentDays)} />
          <StatTile label="Leave" value={String(summary.leaveDays)} />
          <StatTile label="Loss of pay" value={String(summary.lopDays)} />
        </div>
      )}
      {attendance.error && <Banner tone="bad">{attendance.error}</Banner>}
      <MonthCalendar month={month} days={byDate} holidays={holidays} />
      {!attendance.loading && !attendance.rows.length && <Empty>No attendance recorded for this month yet. Days are finalised each night.</Empty>}
    </>
  )
}

function FixAttendanceForm({ env }: { env: HrEnv }) {
  const { maxDaysBack } = env.settings.regularize
  const today = todayIst()
  const earliest = new Date(Date.parse(`${today}T00:00:00Z`) - maxDaysBack * 86400000).toISOString().slice(0, 10)
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState({ date: today, in: '09:30', out: '18:30', reason: '' })
  const [error, setError] = useState('')
  const submit = async () => {
    if (form.date > today || form.date < earliest) return setError(`Pick a date from ${fmtDate(earliest)} to today`)
    if (form.out <= form.in) return setError('Out time must be after in time')
    if (!form.reason.trim()) return setError('Add a reason')
    setError('')
    const result = await hrSubmit({ type: 'regularize', payload: { ...form, reason: form.reason.trim() } })
    if (!result.ok) return setError(result.error)
    setOpen(false)
    env.notify('Attendance fix sent')
  }
  if (!open) return <button className="btn" onClick={() => setOpen(true)}>Fix attendance</button>
  return (
    <div className="hr-card">
      <h3>Fix attendance</h3>
      <div className="hr-form">
        <label className="in"><span>Date</span><input type="date" value={form.date} min={earliest} max={today} onChange={event => setForm({ ...form, date: event.target.value })} /></label>
        <label className="in"><span>In</span><input type="time" value={form.in} onChange={event => setForm({ ...form, in: event.target.value })} /></label>
        <label className="in"><span>Out</span><input type="time" value={form.out} onChange={event => setForm({ ...form, out: event.target.value })} /></label>
        <label className="in wide"><span>Reason</span><input value={form.reason} maxLength={200} onChange={event => setForm({ ...form, reason: event.target.value })} /></label>
      </div>
      <p className="hr-muted">You can correct days up to {maxDaysBack} days back. Your manager and HR approve it.</p>
      {error && <Banner tone="bad">{error}</Banner>}
      <div className="hr-actions"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><button className="btn pri" onClick={() => void submit()}>Send</button></div>
    </div>
  )
}

function CompOffForm({ env }: { env: HrEnv }) {
  const { claimWindowDays, halfDayAllowed } = env.settings.compOff
  const today = todayIst()
  const earliest = new Date(Date.parse(`${today}T00:00:00Z`) - claimWindowDays * 86400000).toISOString().slice(0, 10)
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState({ date: today, halfDay: false, reason: '' })
  const [error, setError] = useState('')
  const submit = async () => {
    if (form.date > today || form.date < earliest) return setError(`Claim a day worked from ${fmtDate(earliest)} to today`)
    setError('')
    const result = await hrSubmit({ type: 'compoff', payload: { date: form.date, halfDay: form.halfDay, reason: form.reason.trim() } })
    if (!result.ok) return setError(result.error)
    setOpen(false)
    env.notify('Comp-off claim sent')
  }
  if (!open) return <button className="btn" onClick={() => setOpen(true)}>Claim comp-off</button>
  return (
    <div className="hr-card">
      <h3>Claim comp-off</h3>
      <div className="hr-form">
        <label className="in"><span>Day worked</span><input type="date" value={form.date} min={earliest} max={today} onChange={event => setForm({ ...form, date: event.target.value })} /></label>
        {halfDayAllowed && <label className="hr-check"><input type="checkbox" checked={form.halfDay} onChange={event => setForm({ ...form, halfDay: event.target.checked })} />Half day</label>}
        <label className="in wide"><span>Reason (optional)</span><input value={form.reason} maxLength={200} onChange={event => setForm({ ...form, reason: event.target.value })} /></label>
      </div>
      <p className="hr-muted">For a Sunday, weekly off or holiday you worked. Claim within {claimWindowDays} days.</p>
      {error && <Banner tone="bad">{error}</Banner>}
      <div className="hr-actions"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><button className="btn pri" onClick={() => void submit()}>Send</button></div>
    </div>
  )
}

function RequestList({ rows, nameOf }: { rows: WithId<RequestRecord>[]; nameOf?: (email: string) => string }) {
  if (!rows.length) return <Empty>Nothing here yet.</Empty>
  return (
    <div className="hr-list">
      {rows.map(row => (
        <div className="hr-card" key={row.id}>
          <div className="hr-row"><b>{REQUEST_LABELS[row.type] ?? row.type}{nameOf ? ` - ${nameOf(row.employeeEmail)}` : ''}</b><Pill tone={STATUS_TONE[row.status]}>{row.status}</Pill></div>
          <span className="hr-muted">{describeRequest(row)}</span>
        </div>
      ))}
    </div>
  )
}

function LeaveTab({ env, employee }: TabProps) {
  const requests = useMyRequests(env.user.email)
  const [typeId, setTypeId] = useState(env.settings.leaveTypes[0]?.id ?? '')
  const [from, setFrom] = useState(todayIst())
  const [to, setTo] = useState(todayIst())
  const [halfDay, setHalfDay] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const shift = effectiveShift(employee, env.role.id, env.settings)
  const leaves = requests.rows.filter(row => row.type === 'leave')
  const leaveTypes = env.settings.compOff.enabled ? withCompOff(env.settings.leaveTypes) : env.settings.leaveTypes
  const availableOf = (item: (typeof leaveTypes)[number]) => leaveAvailable(item, employee, requests.rows, todayIst(), { expiryDays: env.settings.compOff.expiryDays }).balance
  const type = leaveTypes.find(item => item.id === typeId)
  const days = type && to >= from ? countLeaveDays(from, to, halfDay && from === to, shift?.weeklyOffs ?? [0], env.settings.holidays.map(item => item.date)) : 0
  const available = type ? availableOf(type) : 0
  const check = type ? checkLeaveRequest(type, available, days) : null
  const submit = async () => {
    if (!type || !check) return
    if (!check.ok) return setError(check.error)
    setBusy(true)
    setError('')
    const result = await hrSubmit({ type: 'leave', payload: { leaveTypeId: type.id, from, to, halfDay: halfDay && from === to, reason } })
    setBusy(false)
    if (!result.ok) return setError(result.error)
    setReason('')
    env.notify('Leave request sent')
  }
  return (
    <>
      <div className="stat-grid">
        {leaveTypes.map(item => <StatTile key={item.id} label={item.name} value={String(availableOf(item))} />)}
      </div>
      <div className="hr-card">
        <h3>Request leave</h3>
        <div className="hr-form">
          <label className="in"><span>Type</span><select value={typeId} onChange={event => setTypeId(event.target.value)}>{leaveTypes.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <label className="in"><span>From</span><input type="date" value={from} onChange={event => { setFrom(event.target.value); if (to < event.target.value) setTo(event.target.value) }} /></label>
          <label className="in"><span>To</span><input type="date" value={to} min={from} onChange={event => setTo(event.target.value)} /></label>
          <label className="hr-check"><input type="checkbox" checked={halfDay} disabled={from !== to} onChange={event => setHalfDay(event.target.checked)} />Half day</label>
          <label className="in wide"><span>Reason (optional)</span><input value={reason} maxLength={200} onChange={event => setReason(event.target.value)} /></label>
        </div>
        <p className="hr-muted">{days} working day(s), {available} available.{env.settings.holidays.length ? ' Holidays and weekly offs are not counted.' : ''}</p>
        {error && <Banner tone="bad">{error}</Banner>}
        <button className="btn pri" disabled={busy || days <= 0} onClick={() => void submit()}>Send request</button>
      </div>
      {env.settings.compOff.enabled && <CompOffForm env={env} />}
      <h3 className="hr-h">My leave requests</h3>
      <RequestList rows={leaves} />
      <h3 className="hr-h">Holidays</h3>
      {env.settings.holidays.length ? <div className="hr-list">{env.settings.holidays.map(item => <div className="hr-card hr-row" key={item.date}><b>{item.name}</b><span className="hr-muted">{fmtDate(item.date)}</span></div>)}</div> : <Empty>No holidays have been added yet.</Empty>}
    </>
  )
}

function PayslipsTab({ env }: TabProps) {
  const slips = useMyPayslips(env.user.email)
  if (slips.error) return <Banner tone="bad">{slips.error}</Banner>
  if (!slips.rows.length) return <Empty>No payslips released yet.</Empty>
  return (
    <div className="hr-list">
      {slips.rows.map(slip => (
        <div className="hr-card hr-row" key={slip.id}>
          <div><b>{monthLabel(slip.month)}</b><div className="hr-muted">Gross {money(slip.gross)} - Deductions {money(slip.totalDeductions)}</div></div>
          <div className="hr-end"><b>{money(slip.net)}</b>{slip.pdfPath && <button className="btn" onClick={() => void openStoredFile(slip.pdfPath as string)}>Download</button>}</div>
        </div>
      ))}
    </div>
  )
}

function ClaimsTab({ env }: TabProps) {
  const requests = useMyRequests(env.user.email)
  const [kind, setKind] = useState<'reimbursement' | 'advance'>('reimbursement')
  const [amount, setAmount] = useState('')
  const [text, setText] = useState('')
  const [date, setDate] = useState(todayIst())
  const [instalments, setInstalments] = useState('1')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    const value = Number(amount)
    if (!(value > 0)) return setError('Enter an amount above zero')
    if (!text.trim()) return setError(kind === 'advance' ? 'Say what the advance is for' : 'Describe the expense')
    setBusy(true)
    setError('')
    const payload = kind === 'advance' ? { amount: value, instalments: Number(instalments) || 1, reason: text.trim() } : { amount: value, description: text.trim(), date }
    const result = await hrSubmit({ type: kind, payload })
    setBusy(false)
    if (!result.ok) return setError(result.error)
    setAmount('')
    setText('')
    env.notify('Request sent')
  }
  return (
    <>
      <div className="hr-card">
        <Tabs tabs={[{ id: 'reimbursement', label: 'Reimbursement' }, { id: 'advance', label: 'Salary advance' }]} active={kind} onChange={setKind} label="Request type" />
        <div className="hr-form">
          <label className="in"><span>Amount (Rs.)</span><input inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></label>
          {kind === 'reimbursement' && <label className="in"><span>Expense date</span><input type="date" value={date} max={todayIst()} onChange={event => setDate(event.target.value)} /></label>}
          {kind === 'advance' && <label className="in"><span>Recover over (months)</span><input inputMode="numeric" value={instalments} onChange={event => setInstalments(event.target.value)} /></label>}
          <label className="in wide"><span>{kind === 'advance' ? 'Reason' : 'Description'}</span><input value={text} maxLength={200} onChange={event => setText(event.target.value)} /></label>
        </div>
        {error && <Banner tone="bad">{error}</Banner>}
        <button className="btn pri" disabled={busy} onClick={() => void submit()}>Submit</button>
      </div>
      <h3 className="hr-h">My claims</h3>
      <RequestList rows={requests.rows.filter(row => row.type === 'reimbursement' || row.type === 'advance')} />
    </>
  )
}

function LettersTab({ env }: TabProps) {
  const letters = useMyLetters(env.user.email)
  if (!letters.rows.length) return <Empty>No letters issued to you yet.</Empty>
  return (
    <div className="hr-list">
      {letters.rows.sort((a, b) => b.issuedAt - a.issuedAt).map(letter => (
        <div className="hr-card hr-row" key={letter.id}>
          <div><b>{letter.title}</b><div className="hr-muted">{fmtDate(new Date(letter.issuedAt).toISOString())}</div></div>
          <button className="btn" onClick={() => void openStoredFile(letter.path)}>Download</button>
        </div>
      ))}
    </div>
  )
}

function AssetsTab({ env }: TabProps) {
  const assets = useMyAssets(env.user.email)
  if (!assets.rows.length) return <Empty>No assets are assigned to you.</Empty>
  return (
    <div className="hr-list">
      {assets.rows.map(asset => (
        <div className="hr-card hr-row" key={asset.id}>
          <div><b>{asset.name}{asset.tag ? ` (${asset.tag})` : ''}</b><div className="hr-muted">{asset.issuedOn ? `Issued ${fmtDate(asset.issuedOn)}` : ''}{asset.note ? ` - ${asset.note}` : ''}</div></div>
          <Pill tone={asset.returnedOn ? 'mute' : 'info'}>{asset.returnedOn ? 'Returned' : 'With you'}</Pill>
        </div>
      ))}
    </div>
  )
}

function PerformanceLink({ env, what }: { env: HrEnv; what: string }) {
  return (
    <div className="hr-card">
      <b>{what}</b>
      <p className="hr-muted">{env.role.view.includes('hr-performance') ? 'Open Performance to see and update this.' : 'Your manager and HR manage this. It will appear here when your cycle opens.'}</p>
      {env.role.view.includes('hr-performance') && <a className="btn pri" href="#/hr-performance">Open Performance</a>}
    </div>
  )
}

function ResignTab({ env }: TabProps) {
  const requests = useMyRequests(env.user.email)
  const [reason, setReason] = useState('')
  const [lastDay, setLastDay] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const open = requests.rows.find(row => row.type === 'resignation' && row.status !== 'rejected')
  const [confirming, setConfirming] = useState(false)
  const submit = async () => {
    setConfirming(false)
    setBusy(true)
    setError('')
    const result = await hrSubmit({ type: 'resignation', payload: { reason: reason.trim(), ...(lastDay ? { lastWorkingDay: lastDay } : {}) } })
    setBusy(false)
    if (!result.ok) return setError(result.error)
    env.notify('Resignation submitted')
  }
  if (open) return <><Empty>You have already submitted a resignation.</Empty><RequestList rows={[open]} /></>
  return (
    <div className="hr-card">
      <p className="hr-muted">Your notice period is {env.settings.noticeDays} days ({env.settings.probationNoticeDays} during probation). HR can adjust it for you.</p>
      <div className="hr-form">
        <label className="in"><span>Preferred last working day (optional)</span><input type="date" value={lastDay} min={todayIst()} onChange={event => setLastDay(event.target.value)} /></label>
        <label className="in wide"><span>Reason</span><input value={reason} maxLength={300} onChange={event => setReason(event.target.value)} /></label>
      </div>
      {error && <Banner tone="bad">{error}</Banner>}
      <button className="btn pri" disabled={busy} onClick={() => setConfirming(true)}>Submit resignation</button>
      {confirming && <ConfirmDialog title="Submit resignation" body={`Your manager and HR will review it. If it is approved, your ${env.settings.noticeDays}-day notice period applies (${env.settings.probationNoticeDays} during probation).`} confirmLabel="Submit resignation" destructive onConfirm={() => void submit()} onCancel={() => setConfirming(false)} />}
    </div>
  )
}

function ApprovalsTab({ env }: { env: HrEnv }) {
  const mine = useApprovalsForMe(env.user.email)
  const all = useAllRequests(env.isHr)
  const byRole = useCollection<RequestRecord>('hr_requests', [where('approverRoles', 'array-contains', env.role.id), where('status', '==', 'pending')], env.role.id, Boolean(env.role.id))
  const [note, setNote] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const roleSteps = all.rows.filter(row => {
    if (row.status !== 'pending') return false
    const step = row.steps[currentStepIndex(row)]
    return step?.approver.kind === 'role' && (step.approver.role === 'hr' || env.role.id === 'admin')
  })
  const rows = [...mine.rows, ...byRole.rows, ...roleSteps].filter((row, index, list) => list.findIndex(item => item.id === row.id) === index)
  const nameOf = (email: string) => env.directory.users.find(user => user.email === email)?.name ?? email
  const decide = async (id: string, decision: 'approve' | 'reject') => {
    setBusy(id)
    setError('')
    const result = await hrDecide({ id, decision, note: note[id] })
    setBusy('')
    if (!result.ok) return setError(result.error)
    env.notify(decision === 'approve' ? 'Approved' : 'Rejected')
  }
  if (!rows.length) return <Empty>Nothing is waiting for your decision.</Empty>
  return (
    <div className="hr-list">
      {error && <Banner tone="bad">{error}</Banner>}
      {rows.map(row => (
        <div className="hr-card" key={row.id}>
          <div className="hr-row"><b>{REQUEST_LABELS[row.type] ?? row.type} - {nameOf(row.employeeEmail)}</b><Pill tone="warn">pending</Pill></div>
          <span className="hr-muted">{describeRequest(row)}</span>
          <label className="in"><span>Note (optional)</span><input value={note[row.id] ?? ''} maxLength={200} onChange={event => setNote({ ...note, [row.id]: event.target.value })} /></label>
          <div className="hr-actions">
            <button className="btn pri" disabled={busy === row.id} onClick={() => void decide(row.id, 'approve')}>Approve</button>
            <button className="btn" disabled={busy === row.id} onClick={() => void decide(row.id, 'reject')}>Reject</button>
          </div>
        </div>
      ))}
    </div>
  )
}

export function MyHr({ env, tab, onTab }: { env: HrEnv; tab: MyHrTab; onTab: (tab: MyHrTab) => void }) {
  const { employee, loading, error } = useMyEmployee(env.user.email)
  const needsEmployee = tab !== 'approvals'
  return (
    <div className="hr-page">
      <Tabs tabs={[...MY_HR_TABS]} active={tab} onChange={onTab} label="My HR sections" />
      {tab === 'attendance' && <NoticesCard notify={env.notify} />}
      {error && <Banner tone="bad">{error}</Banner>}
      {needsEmployee && !employee ? (
        loading ? <SkeletonRows rows={4} label="Loading your record" /> : <Empty>{`No employee record is linked to ${env.user.email}. Ask HR to add you in Employees with this email.`}</Empty>
      ) : (
        <>
          {tab === 'attendance' && employee && <AttendanceTab env={env} employee={employee} />}
          {tab === 'leave' && employee && <LeaveTab env={env} employee={employee} />}
          {tab === 'payslips' && employee && <PayslipsTab env={env} employee={employee} />}
          {tab === 'claims' && employee && <ClaimsTab env={env} employee={employee} />}
          {tab === 'letters' && employee && <LettersTab env={env} employee={employee} />}
          {tab === 'assets' && employee && <AssetsTab env={env} employee={employee} />}
          {tab === 'kpis' && <PerformanceLink env={env} what="My KPIs" />}
          {tab === 'appraisal' && <PerformanceLink env={env} what="My appraisal" />}
          {tab === 'resign' && employee && <ResignTab env={env} employee={employee} />}
          {tab === 'approvals' && <ApprovalsTab env={env} />}
        </>
      )}
    </div>
  )
}
