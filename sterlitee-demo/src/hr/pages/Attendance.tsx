import { useMemo, useState } from 'react'
import { collection, doc, getDoc, where, writeBatch } from 'firebase/firestore'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { effectiveShift } from '../../../functions/src/hr/settingsLib'
import { balance } from '../../../functions/src/hr/leaveLib'
import type { AttendanceStatus } from '../../../functions/src/hr/types'
import { db } from '../../firebase'
import { fmtDate } from '../../data/util'
import { roleForUser, findUser } from '../../auth/directory'
import { CORRECTION_STATUSES, buildCorrection, todayBoard, type DayRecord } from '../attendanceGrid'
import type { HrEnv } from '../env'
import { Empty, MonthCalendar, Pill, REQUEST_LABELS, STATUS_TONE, Tabs, describeRequest, monthLabel, monthOf, shiftMonth, timeOf, todayIst } from '../hrUi'
import { useAllRequests, useAttendance, useCollection, useEmployees, type AttendanceRecord, type EmployeeRecord, type WithId } from '../store'
import '../../styles/hr.css'

const TABS = [{ id: 'today', label: 'Today' }, { id: 'month', label: 'Month' }, { id: 'bulk', label: 'Bulk entry' }, { id: 'leave', label: 'Leave' }] as const
type TabId = (typeof TABS)[number]['id']
type Person = WithId<EmployeeRecord>

const attendanceId = (empId: string, date: string) => `${empId}_${date}`

// Writes the day and its audit row in one batch, so a correction can never exist without its trail.
async function saveDays(env: HrEnv, people: Person[], dates: string[], fields: ReturnType<typeof buildCorrection> & { ok: true }, reason: string, kind: string) {
  const now = Date.now()
  for (let at = 0; at < people.length * dates.length; at += 200) {
    const batch = writeBatch(db)
    const slice = people.flatMap(person => dates.map(date => [person, date] as const)).slice(at, at + 200)
    for (const [person, date] of slice) {
      const ref = doc(db, 'hr_attendance', attendanceId(person.id, date))
      const existing = await getDoc(ref)
      const correction = { by: env.user.email, at: now, reason }
      if (existing.exists()) {
        batch.update(ref, { ...fields.fields, source: 'hr', correction })
      } else {
        batch.set(ref, { empId: person.id, date, ...fields.fields, source: 'hr', email: (person.email ?? '').toLowerCase(), managerEmail: (person.managerEmail ?? '').toLowerCase(), correction })
      }
      batch.set(doc(collection(db, 'hr_audit')), { kind, empId: person.id, date, byEmail: env.user.email, at: now, reason, before: existing.exists() ? existing.data().status ?? null : null, after: fields.fields.status })
    }
    await batch.commit()
  }
}

function CorrectionModal({ env, person, date, existing, onClose }: { env: HrEnv; person: Person; date: string; existing?: AttendanceRecord; onClose: () => void }) {
  const [status, setStatus] = useState<AttendanceStatus>((existing?.status as AttendanceStatus) ?? 'present')
  const [inTime, setInTime] = useState(existing?.in ? timeOf(existing.in) : '')
  const [outTime, setOutTime] = useState(existing?.out ? timeOf(existing.out) : '')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    const built = buildCorrection({ date, status, inTime, outTime, reason })
    if (!built.ok) return setError(built.error)
    setBusy(true)
    try {
      await saveDays(env, [person], [date], built, reason.trim(), 'attendance-correction')
      env.notify('Attendance corrected')
      onClose()
    } catch {
      setError('Could not save. The day may be locked by an approved payroll.')
      setBusy(false)
    }
  }
  return (
    <div className="ov" onMouseDown={busy ? undefined : onClose}>
      <div className="modal" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h"><span style={{ flex: 1 }}>{person.name} - {fmtDate(date)}</span><button className="ico" disabled={busy} onClick={onClose}><X size={16} /></button></div>
        <div className="mo-b one">
          <label className="in"><span>Status</span><select value={status} onChange={event => setStatus(event.target.value as AttendanceStatus)}>{CORRECTION_STATUSES.map(item => <option key={item}>{item}</option>)}</select></label>
          <label className="in"><span>In (HH:MM, optional)</span><input type="time" value={inTime} onChange={event => setInTime(event.target.value)} /></label>
          <label className="in"><span>Out (HH:MM, optional)</span><input type="time" value={outTime} onChange={event => setOutTime(event.target.value)} /></label>
          <label className="in"><span>Reason</span><input value={reason} maxLength={200} onChange={event => { setReason(event.target.value); setError('') }} /></label>
          {existing?.correction && <p className="hr-muted">Last corrected by {existing.correction.by}: {existing.correction.reason}</p>}
          {error && <em className="err">{error}</em>}
        </div>
        <div className="mo-f"><button className="btn" disabled={busy} onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={() => void save()}>Save correction</button></div>
      </div>
    </div>
  )
}

function TodayTab({ env, people }: { env: HrEnv; people: Person[] }) {
  const today = todayIst()
  const presence = useCollection<{ email: string; firstPing: number }>('hr_presence', [where('date', '==', today)], today)
  const entered = useCollection<AttendanceRecord>('hr_attendance', [where('date', '==', today)], today)
  const requests = useAllRequests(true)
  const leaveToday = new Set(requests.rows.filter(row => row.type === 'leave' && row.status === 'approved' && String((row.payload as any).from) <= today && String((row.payload as any).to) >= today).map(row => String((row.payload as any).empId)))
  const board = useMemo(() => todayBoard(people.map(person => ({ id: person.id, name: person.name, email: person.email })), new Map(presence.rows.map(row => [row.email.toLowerCase(), row.firstPing])), leaveToday, new Map(entered.rows.map(row => [row.empId, row.status as AttendanceStatus]))), [people, presence.rows, entered.rows, requests.rows])
  const list = (title: string, items: { id: string; name: string; note?: string }[], tone: 'good' | 'warn' | 'info' | 'mute') => (
    <div className="hr-card"><div className="hr-row"><b>{title}</b><Pill tone={tone}>{items.length}</Pill></div>{items.length ? items.map(item => <div className="hr-row" key={item.id}><span>{item.name}</span><span className="hr-muted">{item.note ?? ''}</span></div>) : <span className="hr-muted">Nobody</span>}</div>
  )
  return (
    <div className="hr-grid2">
      {list('Present', board.present.map(item => ({ id: item.person.id, name: item.person.name, note: item.since ? `since ${timeOf(item.since)}` : 'entered by HR' })), 'good')}
      {list('On leave', board.onLeave, 'info')}
      {list('Not seen yet', board.notSeen, 'warn')}
      {list('Needs manual entry (no login)', board.manual, 'mute')}
    </div>
  )
}

function MonthTab({ env, people }: { env: HrEnv; people: Person[] }) {
  const [month, setMonth] = useState(monthOf(todayIst()))
  const [personId, setPersonId] = useState(people[0]?.id ?? '')
  const [editing, setEditing] = useState<string | null>(null)
  const person = people.find(item => item.id === personId) ?? people[0]
  const live = useAttendance({ empId: person?.id ?? '' }, month, Boolean(person))
  const byDate = useMemo(() => new Map(live.rows.map(row => [row.date, row])), [live.rows])
  const holidays = useMemo(() => new Map(env.settings.holidays.map(item => [item.date, item.name])), [env.settings.holidays])
  const role = person?.email ? (() => { const user = findUser(env.directory, person.email); return user ? roleForUser(env.directory, user).id : undefined })() : undefined
  const shift = person ? effectiveShift(person, role, env.settings) : undefined
  if (!people.length) return <Empty>No employees yet.</Empty>
  return (
    <>
      <div className="hr-toolbar">
        <select aria-label="Employee" value={person?.id} onChange={event => setPersonId(event.target.value)}>{people.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        <button className="btn ico" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft size={16} /></button>
        <b>{monthLabel(month)}</b>
        <button className="btn ico" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight size={16} /></button>
      </div>
      {shift && <span className="hr-muted">Shift {shift.name}: {shift.start} to {shift.end}. Tap a day to correct it.</span>}
      {live.error && <p className="hr-error">{live.error}</p>}
      <MonthCalendar month={month} days={byDate} holidays={holidays} onPick={date => (byDate.get(date)?.locked ? env.notify('This day is locked by an approved payroll') : setEditing(date))} />
      {person && editing && <CorrectionModal env={env} person={person} date={editing} existing={byDate.get(editing)} onClose={() => setEditing(null)} />}
    </>
  )
}

function BulkTab({ env, people }: { env: HrEnv; people: Person[] }) {
  const [date, setDate] = useState(todayIst())
  const [status, setStatus] = useState<AttendanceStatus>('present')
  const [reason, setReason] = useState('Bulk entry by HR')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const noLogin = people.filter(person => !person.email)
  const toggle = (id: string) => setPicked(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next })
  const save = async () => {
    const built = buildCorrection({ date, status, inTime: '', outTime: '', reason })
    if (!built.ok) return env.notify(built.error)
    setBusy(true)
    try {
      await saveDays(env, people.filter(person => picked.has(person.id)), [date], built, reason.trim(), 'attendance-bulk')
      env.notify(`Saved ${picked.size} day(s)`)
      setPicked(new Set())
    } catch { env.notify('Could not save. Some days may be locked.') }
    setBusy(false)
  }
  return (
    <div className="hr-card">
      <div className="hr-form">
        <label className="in"><span>Date</span><input type="date" value={date} max={todayIst()} onChange={event => setDate(event.target.value)} /></label>
        <label className="in"><span>Status</span><select value={status} onChange={event => setStatus(event.target.value as AttendanceStatus)}>{CORRECTION_STATUSES.map(item => <option key={item}>{item}</option>)}</select></label>
        <label className="in wide"><span>Reason</span><input value={reason} maxLength={200} onChange={event => setReason(event.target.value)} /></label>
      </div>
      <div className="hr-actions">
        <button className="btn" onClick={() => setPicked(new Set(noLogin.map(person => person.id)))}>Select staff without login ({noLogin.length})</button>
        <button className="btn" onClick={() => setPicked(new Set(people.map(person => person.id)))}>Select all</button>
        <button className="btn" onClick={() => setPicked(new Set())}>Clear</button>
      </div>
      <div className="hr-checklist">{people.map(person => <label className="hr-check" key={person.id}><input type="checkbox" checked={picked.has(person.id)} onChange={() => toggle(person.id)} />{person.name}{person.email ? '' : ' (no login)'}</label>)}</div>
      <div className="hr-actions"><button className="btn pri" disabled={busy || !picked.size} onClick={() => void save()}>Save for {picked.size} employee(s)</button></div>
    </div>
  )
}

function LeaveTab({ env, people }: { env: HrEnv; people: Person[] }) {
  const requests = useAllRequests(true)
  const year = todayIst().slice(0, 4)
  const leaves = requests.rows.filter(row => row.type === 'leave').sort((a, b) => ((b as any).createdAt ?? 0) - ((a as any).createdAt ?? 0))
  const takenBy = (empId: string, typeId: string) => leaves.filter(row => row.status === 'approved' && (row.payload as any).empId === empId && (row.payload as any).leaveTypeId === typeId && String((row.payload as any).from).startsWith(year)).reduce((sum, row) => sum + (Number((row.payload as any).days) || 0), 0)
  const nameOf = (email: string) => people.find(person => person.email?.toLowerCase() === email)?.name ?? email
  return (
    <>
      <h3 className="hr-h">Balances</h3>
      <div className="hr-scroll-x">
        <table className="tbl hr-table-always"><thead><tr><th>Employee</th>{env.settings.leaveTypes.map(type => <th key={type.id}>{type.name}</th>)}</tr></thead>
          <tbody>{people.filter(person => person.status !== 'exited').map(person => <tr key={person.id}><td>{person.name}</td>{env.settings.leaveTypes.map(type => <td key={type.id}>{balance(type, person.joinDate, todayIst(), takenBy(person.id, type.id), 0).balance}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <h3 className="hr-h">Leave requests</h3>
      {leaves.length ? <div className="hr-list">{leaves.slice(0, 100).map(row => (
        <div className="hr-card" key={row.id}><div className="hr-row"><b>{REQUEST_LABELS.leave} - {nameOf(row.employeeEmail)}</b><Pill tone={STATUS_TONE[row.status]}>{row.status}</Pill></div><span className="hr-muted">{describeRequest(row)}</span></div>
      ))}</div> : <Empty>No leave requests yet.</Empty>}
      <p className="hr-muted">Approve or reject from My HR, Approvals.</p>
    </>
  )
}

export function Attendance({ env, param }: { env: HrEnv; param: string }) {
  const employees = useEmployees()
  const tab = (TABS.some(item => item.id === param) ? param : 'today') as TabId
  const people = useMemo(() => (employees.rows as Person[]).filter(person => person.status !== 'exited' && person.status !== 'pre-joining').sort((a, b) => a.name.localeCompare(b.name)), [employees.rows])
  return (
    <div className="hr-page">
      <Tabs tabs={[...TABS].filter(item => env.isHr || item.id === 'today' || item.id === 'month')} active={tab} onChange={next => { location.hash = `#/hr-attendance/${next}` }} />
      {employees.error && <p className="hr-error">{employees.error}</p>}
      {tab === 'today' && <TodayTab env={env} people={people} />}
      {tab === 'month' && <MonthTab env={env} people={people} />}
      {tab === 'bulk' && env.isHr && <BulkTab env={env} people={people} />}
      {tab === 'leave' && env.isHr && <LeaveTab env={env} people={people} />}
    </div>
  )
}

