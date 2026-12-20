import { useState } from 'react'
import { Target } from 'lucide-react'
import { doc, getDoc, limit, setDoc, updateDoc, where } from 'firebase/firestore'
import { db } from '../../firebase'
import { canCreate, type Role } from '../../auth/roles'
import { Chip, TopBar } from '../../ui'
import { Dialog } from '../../ui/Dialog'
import { extendDays, isIsoDay, revisionPreview } from '../revision'
import { fmtDate, inr } from '../../data/util'
import { behindPlan, computeMetrics, kpiLabel, periodRange, effectiveRule, rollDown, suggestIncentive, weightedScore, type IncentiveRule, type KpiDef, type KpiPeriodKind } from '../kpi'
import { useCrmSettings } from '../../crm/crmSettings'
import { hrIssueLetter, hrSubmit } from '../api'
import type { HrSettings } from '../settings'
import { useApprovalsForMe, useCollection, useDocument, useEmployees, type EmployeeRecord, type WithId } from '../store'
import { EmptyState } from '../../ui/EmptyState'
import { Tabs } from '../../ui/Tabs'
import '../../styles/hr-performance.css'

type Row = Record<string, any>
type Employee = WithId<EmployeeRecord>
type Props = { role: Role; user: { email: string; name: string }; settings: HrSettings; crm: { visits: Row[]; deals: Row[]; payments: Row[] }; notify: (message: string) => void }
type Tab = 'tracking' | 'targets' | 'appraisals' | 'probation'
type Targets = { scope: 'employee' | 'dept'; scopeId: string; period: KpiPeriodKind; targets: Record<string, number>; weights?: Record<string, number>; incentive?: Partial<IncentiveRule> }

const PERIODS: KpiPeriodKind[] = ['daily', 'weekly', 'monthly']
const KPI_DEFS: KpiDef[] = [
  { key: 'leadsHandled', label: 'Leads handled', weight: 20, source: 'auto' },
  { key: 'siteVisits', label: 'Site visits completed', weight: 20, source: 'auto' },
  { key: 'bookings', label: 'Bookings', weight: 25, source: 'auto' },
  { key: 'collections', label: 'Collections', weight: 25, source: 'auto' },
  { key: 'followUps', label: 'Follow-ups done', weight: 10, source: 'manual' },
]
const COMPETENCIES = ['Quality of work', 'Ownership', 'Communication', 'Teamwork']
const RECOMMENDATIONS = ['No change', 'Increment', 'Promotion', 'Confirmation']
const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
const money = (key: string, value: number) => (key === 'collections' ? inr(value) : String(value))
const targetId = (scope: string, scopeId: string, period: string) => `${scope}_${scopeId}_${period}`

function Tracking({ subject, canEditManual, canApplyIncentive, settings, crm, notify }: { subject: Employee; canEditManual: boolean; canApplyIncentive: boolean; settings: HrSettings; crm: Props['crm']; notify: Props['notify'] }) {
  const { lists } = useCrmSettings()
  const [period, setPeriod] = useState<KpiPeriodKind>('monthly')
  const range = periodRange(period, today())
  const email = (subject.email ?? '').toLowerCase()
  const activities = useCollection<{ lead_id: string; at: string; author_email: string }>('lead_activities', [where('author_email', '==', email), limit(3000)], email, Boolean(email))
  const target = useDocument<Targets>('hr_kpis', targetId('employee', subject.id, period))
  const manual = useCollection<{ key: string; period: string; start: string; value: number }>('hr_kpi_actuals', [where('empId', '==', subject.id)], subject.id)
  const auto = computeMetrics({ crmName: subject.crmName ?? '', email, range, activities: activities.rows, visits: crm.visits as never, deals: crm.deals as never, payments: crm.payments as never })
  const manualValue = (key: string) => manual.rows.find(row => row.key === key && row.period === period && row.start === range.start)?.value ?? 0
  const actuals: Record<string, number> = { ...auto, ...Object.fromEntries(KPI_DEFS.filter(def => def.source === 'manual').map(def => [def.key, manualValue(def.key)])) }
  const targets = target.data?.targets ?? {}
  const defs = KPI_DEFS.map(def => ({ ...def, weight: target.data?.weights?.[def.key] ?? def.weight }))
  const score = weightedScore(defs, targets, actuals)
  const { rule, isDefault } = effectiveRule(target.data?.incentive, settings.incentives)
  const bookingStages = lists.dealStages.filter(stage => stage.countsAsBooking).map(stage => stage.id)
  const suggestion = suggestIncentive(crm.deals, email, range, bookingStages, rule)
  const applyIncentive = async () => {
    const result = await hrSubmit({ type: 'incentive', payload: { empId: subject.id, month: range.start.slice(0, 7), amount: suggestion.amount, label: '', note: `Suggested from ${suggestion.deals} deals, ${range.start} to ${range.end}` } })
    notify(result.ok ? `${settings.incentives.label} sent to admin for approval` : result.error)
  }
  const saveManual = async (key: string, value: number) => {
    try { await setDoc(doc(db, 'hr_kpi_actuals', `${subject.id}_${key}_${period}_${range.start}`), { empId: subject.id, key, period, start: range.start, value }) } catch { notify('Could not save') }
  }
  return (<>
    <div className="pf-bar">
      <label className="sel"><select aria-label="Period" value={period} onChange={event => setPeriod(event.target.value as KpiPeriodKind)}>{PERIODS.map(item => <option key={item}>{item}</option>)}</select></label>
      <span className="muted">{fmtDate(range.start)} to {fmtDate(range.end)}</span>
      <span className="pf-score">Score <b>{score}%</b></span>
    </div>
    {settings.incentives.enabled && suggestion.amount > 0 && (
      <div className="pf-bar">
        <span>Suggested {inr(suggestion.amount)} ({suggestion.deals} {suggestion.deals === 1 ? 'deal' : 'deals'}){isDefault ? ' (default rule)' : ''}</span>
        {canApplyIncentive && <button className="btn" onClick={() => void applyIncentive()}>Apply</button>}
      </div>
    )}
    <ul className="pf-list">
      {defs.map(def => {
        const goal = targets[def.key] ?? 0
        const actual = actuals[def.key] ?? 0
        const behind = goal > 0 && behindPlan(actual, goal, range, today())
        return (
          <li key={def.key} className="pf-row">
            <b>{kpiLabel(def)}</b>
            <span className="muted">Target {goal ? money(def.key, goal) : 'not set'} · Weight {def.weight}%</span>
            {def.source === 'manual' && canEditManual
              ? <input type="number" min={0} aria-label={`${def.label} actual`} defaultValue={actual} key={actual} onBlur={event => { const value = Number(event.target.value); if (value !== actual && value >= 0) void saveManual(def.key, value) }} />
              : <span className="pf-actual">{money(def.key, actual)}</span>}
            {goal > 0 && <div className="bar"><i style={{ width: Math.min(100, Math.round((actual / goal) * 100)) + '%' }} /></div>}
            {behind && <Chip v="Behind plan" color="red" />}
          </li>
        )
      })}
    </ul>
  </>)
}

function Targets({ employees, notify }: { employees: Employee[]; notify: Props['notify'] }) {
  const [period, setPeriod] = useState<KpiPeriodKind>('monthly')
  const [scope, setScope] = useState<'employee' | 'dept'>('employee')
  const [scopeId, setScopeId] = useState('')
  const departments = [...new Set(employees.map(item => item.department).filter((value): value is string => Boolean(value)))]
  const id = scopeId
  const current = useDocument<Targets>('hr_kpis', id ? targetId(scope, id, period) : '', Boolean(id))
  const [draft, setDraft] = useState<{ key: string; targets: Record<string, string>; weights: Record<string, string>; incentive: Record<string, string> } | null>(null)
  const key = `${scope}_${id}_${period}`
  const values = draft?.key === key ? draft : { key, targets: Object.fromEntries(KPI_DEFS.map(def => [def.key, String(current.data?.targets?.[def.key] ?? '')])), weights: Object.fromEntries(KPI_DEFS.map(def => [def.key, String(current.data?.weights?.[def.key] ?? def.weight)])), incentive: { perDeal: String(current.data?.incentive?.perDeal ?? ''), percentOfValue: String(current.data?.incentive?.percentOfValue ?? '') } }
  const edit = (kind: 'targets' | 'weights' | 'incentive', name: string, value: string) => setDraft({ ...values, [kind]: { ...values[kind], [name]: value } })
  const numbers = (map: Record<string, string>) => Object.fromEntries(Object.entries(map).map(([name, value]) => [name, Math.max(0, Number(value) || 0)]))
  const totalWeight = Object.values(numbers(values.weights)).reduce((sum, value) => sum + value, 0)
  const save = async () => {
    if (scope === 'employee' && totalWeight !== 100) return notify('Weights must add up to 100%')
    try {
      await setDoc(doc(db, 'hr_kpis', targetId(scope, id, period)), { scope, scopeId: id, period, targets: numbers(values.targets), ...(scope === 'employee' ? { weights: numbers(values.weights), incentive: numbers(values.incentive) } : {}), updatedAt: Date.now() })
      notify('Targets saved')
    } catch { notify('Could not save') }
  }
  const roll = async () => {
    const team = employees.filter(item => item.department === id)
    try {
      const shares = Object.fromEntries(KPI_DEFS.map(def => [def.key, rollDown(numbers(values.targets)[def.key], team.map(item => item.id))]))
      for (const member of team) {
        const existing = await getDoc(doc(db, 'hr_kpis', targetId('employee', member.id, period)))
        await setDoc(doc(db, 'hr_kpis', targetId('employee', member.id, period)), { scope: 'employee', scopeId: member.id, period, targets: Object.fromEntries(KPI_DEFS.map(def => [def.key, shares[def.key][member.id]])), ...(existing.data()?.incentive ? { incentive: existing.data()?.incentive } : {}), weights: existing.data()?.weights ?? Object.fromEntries(KPI_DEFS.map(def => [def.key, def.weight])), updatedAt: Date.now() })
      }
      notify(`Rolled down to ${team.length} people`)
    } catch { notify('Could not roll down') }
  }
  return (
    <div className="panel pf-form">
      <div className="two-col">
        <label className="in"><span>Level</span><select value={scope} onChange={event => { setScope(event.target.value as 'employee' | 'dept'); setScopeId('') }}><option value="employee">Individual</option><option value="dept">Department</option></select></label>
        <label className="in"><span>Period</span><select value={period} onChange={event => setPeriod(event.target.value as KpiPeriodKind)}>{PERIODS.map(item => <option key={item}>{item}</option>)}</select></label>
      </div>
      <label className="in"><span>{scope === 'dept' ? 'Department' : 'Employee'}</span>
        <select value={scopeId} onChange={event => setScopeId(event.target.value)}><option value="">Choose…</option>{scope === 'dept' ? departments.map(name => <option key={name}>{name}</option>) : employees.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      {id && KPI_DEFS.map(def => (
        <div key={def.key} className="two-col">
          <label className="in"><span>{kpiLabel(def)} target</span><input type="number" min={0} value={values.targets[def.key]} onChange={event => edit('targets', def.key, event.target.value)} /></label>
          {scope === 'employee' && <label className="in"><span>Weight %</span><input type="number" min={0} max={100} value={values.weights[def.key]} onChange={event => edit('weights', def.key, event.target.value)} /></label>}
        </div>
      ))}
      {id && scope === 'employee' && (
        <div className="two-col">
          <label className="in"><span>Incentive per booking (Rs.)</span><input type="number" min={0} value={values.incentive.perDeal} onChange={event => edit('incentive', 'perDeal', event.target.value)} /></label>
          <label className="in"><span>Incentive % of booked value</span><input type="number" min={0} max={100} value={values.incentive.percentOfValue} onChange={event => edit('incentive', 'percentOfValue', event.target.value)} /></label>
        </div>
      )}
      {id && scope === 'employee' && <div className={totalWeight === 100 ? 'muted' : 'err'}>Weights total {totalWeight}%</div>}
      {id && <div className="pf-actions"><button className="btn pri" onClick={() => void save()}>Save targets</button>{scope === 'dept' && <button className="btn" onClick={() => void roll()}>Roll down to employees</button>}</div>}
    </div>
  )
}

type Appraisal = { cycleId: string; empId: string; email: string; managerEmail: string; status: 'self' | 'manager' | 'review'; selfRatings?: Record<string, number>; selfComment?: string; managerRatings?: Record<string, number>; managerComment?: string; kpiScore?: number; recommendation?: string }

function RatingForm({ initial, submit, label, withScore }: { initial?: Record<string, number>; submit: (ratings: Record<string, number>, comment: string, score: number, recommendation: string) => void; label: string; withScore?: boolean }) {
  const [ratings, setRatings] = useState<Record<string, number>>(initial ?? Object.fromEntries(COMPETENCIES.map(name => [name, 3])))
  const [comment, setComment] = useState('')
  const [score, setScore] = useState(0)
  const [recommendation, setRecommendation] = useState(RECOMMENDATIONS[0])
  return (
    <div className="pf-form">
      {COMPETENCIES.map(name => <label key={name} className="in"><span>{name}</span><select value={ratings[name]} onChange={event => setRatings({ ...ratings, [name]: Number(event.target.value) })}>{[1, 2, 3, 4, 5].map(n => <option key={n}>{n}</option>)}</select></label>)}
      {withScore && <><label className="in"><span>KPI score % (see Tracking)</span><input type="number" min={0} max={100} value={score} onChange={event => setScore(Math.min(100, Math.max(0, Number(event.target.value) || 0)))} /></label>
        <label className="in"><span>Recommendation</span><select value={recommendation} onChange={event => setRecommendation(event.target.value)}>{RECOMMENDATIONS.map(item => <option key={item}>{item}</option>)}</select></label></>}
      <label className="in"><span>Comment</span><textarea rows={3} maxLength={500} value={comment} onChange={event => setComment(event.target.value)} /></label>
      <button className="btn pri" onClick={() => submit(ratings, comment.trim(), score, recommendation)}>{label}</button>
    </div>
  )
}

function Appraisals({ me, employees, isHr, user, settings, notify }: { me: Employee | null; employees: Employee[]; isHr: boolean; user: Props['user']; settings: HrSettings; notify: Props['notify'] }) {
  const cycles = settings.appraisalCycles
  const [cycleId, setCycleId] = useState(cycles[0]?.id ?? '')
  const email = user.email.toLowerCase()
  const all = useCollection<Appraisal>('hr_appraisals', [], 'all', isHr)
  const mine = useCollection<Appraisal>('hr_appraisals', [where('email', '==', email)], 'mine' + email, !isHr)
  const managed = useCollection<Appraisal>('hr_appraisals', [where('managerEmail', '==', email)], 'team' + email, !isHr)
  const rows = (isHr ? all.rows : [...mine.rows, ...managed.rows.filter(row => !mine.rows.some(item => item.id === row.id))]).filter(row => row.cycleId === cycleId)
  const nameOf = (empId: string) => employees.find(item => item.id === empId)?.name ?? empId
  const ref = (row: WithId<Appraisal>) => doc(db, 'hr_appraisals', row.id)
  const guard = async (work: () => Promise<unknown>) => { try { await work() } catch { notify('Could not save') } }
  const start = async () => {
    const existing = new Set(all.rows.filter(row => row.cycleId === cycleId).map(row => row.empId))
    const people = employees.filter(item => item.email && ['probation', 'confirmed'].includes(item.status) && !existing.has(item.id))
    await guard(async () => { for (const person of people) await setDoc(doc(db, 'hr_appraisals', `${cycleId}_${person.id}`), { cycleId, empId: person.id, email: person.email!.toLowerCase(), managerEmail: (person.managerEmail ?? '').toLowerCase(), status: 'self' }) })
    notify(`Started for ${people.length} people`)
  }
  type Salary = { basic: number; hra: number; allowances?: { name: string; amount: number }[] }
  const [revising, setRevising] = useState<{ row: WithId<Appraisal>; salary: Salary } | null>(null)
  const [newBasic, setNewBasic] = useState('')
  const [effectiveDate, setEffectiveDate] = useState(today())
  const [review, setReview] = useState(false)
  const [sending, setSending] = useState(false)
  const propose = async (row: WithId<Appraisal>) => {
    const snapshot = await getDoc(doc(db, 'hr_private', row.empId))
    const salary = snapshot.data()?.salary as Salary | undefined
    if (!salary?.basic) return notify('No salary structure on file')
    setNewBasic('')
    setEffectiveDate(today())
    setReview(false)
    setRevising({ row, salary })
  }
  const sendRevision = async () => {
    if (!revising) return
    const { row, salary } = revising
    const basic = Number(newBasic)
    const ratio = basic / salary.basic
    const structure = { ...salary, basic, hra: Math.round(salary.hra * ratio), allowances: (salary.allowances ?? []).map(item => ({ ...item, amount: Math.round(item.amount * ratio) })) }
    setSending(true)
    const result = await hrSubmit({ type: 'revision', payload: { empId: row.empId, effectiveDate, structure, reason: `Appraisal ${cycleId}: ${row.recommendation ?? ''}` } })
    setSending(false)
    if (result.ok) setRevising(null)
    notify(result.ok ? 'Revision proposed' : result.error)
  }
  const preview = revising ? revisionPreview(revising.salary.basic, Number(newBasic)) : null
  const canReview = !!preview?.valid && isIsoDay(effectiveDate)
  return (<>
    {revising && preview && (
      <Dialog title={`Salary revision: ${nameOf(revising.row.empId)}`} busy={sending} onClose={() => setRevising(null)}
        footer={review
          ? <><button className="btn" disabled={sending} onClick={() => setReview(false)}>Back</button><button className="btn pri" disabled={sending} onClick={() => void sendRevision()}>Propose revision</button></>
          : <><button className="btn" onClick={() => setRevising(null)}>Cancel</button><button className="btn pri" disabled={!canReview} onClick={() => setReview(true)}>Review</button></>}>
        {review ? (
          <div className="pf-review">
            <div><span className="muted">Current monthly basic</span> <b>{inr(revising.salary.basic)}</b></div>
            <div><span className="muted">New monthly basic</span> <b>{inr(Number(newBasic))}</b></div>
            <div><span className="muted">Change</span> <b>{preview.diff >= 0 ? '+' : '-'}{inr(Math.abs(preview.diff))} ({preview.percent}%)</b></div>
            <div><span className="muted">Effective from</span> <b>{fmtDate(effectiveDate)}</b></div>
            <p className="muted">HRA and allowances scale by the same ratio. This goes to admin for approval.</p>
          </div>
        ) : (<>
          <div className="pf-review"><span className="muted">Current monthly basic</span> <b>{inr(revising.salary.basic)}</b></div>
          <label className="in"><span>New monthly basic (Rs.)</span><input type="number" inputMode="numeric" min={1} value={newBasic} onChange={event => setNewBasic(event.target.value)} /></label>
          {preview.valid && <div className="muted" aria-live="polite">{inr(Number(newBasic))} ({preview.diff >= 0 ? '+' : '-'}{inr(Math.abs(preview.diff))}, {preview.percent}%)</div>}
          <label className="in"><span>Effective date</span><input type="date" value={effectiveDate} onChange={event => setEffectiveDate(event.target.value)} /></label>
          {!isIsoDay(effectiveDate) && <div className="muted">Pick a valid date.</div>}
        </>)}
      </Dialog>
    )}
    <div className="pf-bar">
      <label className="sel"><select aria-label="Cycle" value={cycleId} onChange={event => setCycleId(event.target.value)}>{cycles.map(cycle => <option key={cycle.id} value={cycle.id}>{cycle.name}</option>)}</select></label>
      {isHr && cycleId && <button className="btn" onClick={() => void start()}>Start cycle</button>}
    </div>
    {!cycles.length && <EmptyState message="No appraisal cycles. HR adds them in HR Settings." action={{ label: 'Open HR Settings', onClick: () => { location.hash = '#/hr-settings' } }} />}
    <ul className="pf-list">
      {rows.map(row => {
        const mineRow = row.email === email
        const managing = row.managerEmail === email
        return (
          <li key={row.id} className="pf-row">
            <b>{nameOf(row.empId)}</b><Chip v={row.status === 'self' ? 'Self review' : row.status === 'manager' ? 'Manager review' : 'In review'} color={row.status === 'review' ? 'green' : 'yellow'} />
            {row.status === 'self' && mineRow && <RatingForm label="Submit self review" submit={(ratings, comment) => void guard(() => updateDoc(ref(row), { selfRatings: ratings, selfComment: comment, selfSubmittedAt: Date.now(), status: 'manager' }))} />}
            {row.status === 'manager' && managing && <RatingForm withScore label="Submit manager review" submit={(ratings, comment, score, recommendation) => void guard(() => updateDoc(ref(row), { managerRatings: ratings, managerComment: comment, managerSubmittedAt: Date.now(), kpiScore: score, recommendation, status: 'review' }))} />}
            {row.status === 'review' && <span className="muted">KPI {row.kpiScore ?? 0}% · {row.recommendation}</span>}
            {row.status === 'review' && isHr && <button className="btn" onClick={() => void propose(row)}>Propose revision</button>}
          </li>
        )
      })}
      {!rows.length && cycleId && <EmptyState message="No appraisals in this cycle for you." />}
    </ul>
    {me === null && !isHr && <div className="muted">No employee record is linked to your login.</div>}
  </>)
}

function Probation({ employees, isHr, settings, user, notify }: { employees: Employee[]; isHr: boolean; settings: HrSettings; user: Props['user']; notify: Props['notify'] }) {
  const [templateId, setTemplateId] = useState('')
  const approvals = useApprovalsForMe(user.email.toLowerCase())
  const list = employees.filter(item => item.status === 'probation' && (isHr || (item.managerEmail ?? '').toLowerCase() === user.email.toLowerCase()))
    .sort((a, b) => (a.probationEnd ?? '9999').localeCompare(b.probationEnd ?? '9999'))
  const [asking, setAsking] = useState<{ employee: Employee; outcome: 'extend' | 'terminate' } | null>(null)
  const [days, setDays] = useState('30')
  const [lastDay, setLastDay] = useState(today())
  const submit = async (employee: Employee, outcome: 'confirm' | 'extend' | 'terminate') => {
    const payload: Row = { empId: employee.id, outcome }
    if (outcome === 'extend') payload.extendDays = extendDays(days)
    if (outcome === 'terminate') payload.lastWorkingDay = lastDay
    const result = await hrSubmit({ type: 'probation', payload })
    if (result.ok) setAsking(null)
    notify(result.ok ? 'Probation review submitted' : result.error)
  }
  const ask = (employee: Employee, outcome: 'extend' | 'terminate') => { setDays('30'); setLastDay(today()); setAsking({ employee, outcome }) }
  const letter = async (employee: Employee) => {
    if (!templateId) return notify('Choose a letter template first')
    const result = await hrIssueLetter({ empId: employee.id, templateId })
    notify(result.ok ? 'Letter issued' : result.error)
  }
  const waiting = approvals.rows.filter(row => row.type === 'probation').length
  return (<>
    {asking && (
      <Dialog title={asking.outcome === 'extend' ? `Extend probation: ${asking.employee.name}` : `Terminate: ${asking.employee.name}`} onClose={() => setAsking(null)}
        footer={<><button className="btn" onClick={() => setAsking(null)}>Cancel</button>
          <button className={`btn pri${asking.outcome === 'terminate' ? ' danger' : ''}`} disabled={asking.outcome === 'extend' ? !extendDays(days) : !isIsoDay(lastDay)} onClick={() => void submit(asking.employee, asking.outcome)}>{asking.outcome === 'extend' ? 'Submit extension' : 'Submit termination'}</button></>}>
        {asking.outcome === 'extend'
          ? <label className="in"><span>Extend by (days, 1 to 365)</span><input type="number" inputMode="numeric" min={1} max={365} step={1} value={days} onChange={event => setDays(event.target.value)} /></label>
          : <label className="in"><span>Last working day</span><input type="date" value={lastDay} onChange={event => setLastDay(event.target.value)} /></label>}
        <div className="muted">This goes to admin for approval.</div>
      </Dialog>
    )}
    {waiting > 0 && <div className="note">{waiting} probation review{waiting === 1 ? '' : 's'} waiting for your approval in My HR.</div>}
    {isHr && <label className="in"><span>Letter template</span><select value={templateId} onChange={event => setTemplateId(event.target.value)}><option value="">Choose…</option>{settings.letterTemplates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
    <ul className="pf-list">
      {list.map(employee => {
        const days = employee.probationEnd ? Math.ceil((Date.parse(employee.probationEnd) - Date.parse(today())) / 86400000) : null
        return (
          <li key={employee.id} className="pf-row">
            <b>{employee.name}</b><span className="muted">{employee.designation ?? ''} · ends {employee.probationEnd ? fmtDate(employee.probationEnd) : 'not set'}{days !== null ? ` (${days < 0 ? `${-days} days over` : `${days} days left`})` : ''}</span>
            <div className="pf-actions">
              <button className="btn" onClick={() => void submit(employee, 'confirm')}>Confirm</button>
              <button className="btn" onClick={() => ask(employee, 'extend')}>Extend</button>
              <button className="btn" onClick={() => ask(employee, 'terminate')}>Terminate</button>
              {isHr && <button className="btn" onClick={() => void letter(employee)}>Issue letter</button>}
            </div>
          </li>
        )
      })}
      {!list.length && <EmptyState message="No one is on probation." />}
    </ul>
  </>)
}

export function Performance({ role, user, settings, crm, notify }: Props) {
  const isHr = canCreate(role, 'hr-performance')
  const employees = useEmployees()
  const email = user.email.toLowerCase()
  const me = employees.rows.find(item => (item.email ?? '').toLowerCase() === email) ?? null
  const team = isHr ? employees.rows : employees.rows.filter(item => (item.managerEmail ?? '').toLowerCase() === email)
  const subjects = [...(me ? [me] : []), ...team.filter(item => item.id !== me?.id)]
  const [subjectId, setSubjectId] = useState('')
  const [tab, setTab] = useState<Tab>('tracking')
  const subject = subjects.find(item => item.id === subjectId) ?? subjects[0] ?? null
  const tabs: [Tab, string, boolean][] = [['tracking', 'Tracking', true], ['targets', 'Targets', isHr], ['appraisals', 'Appraisals', true], ['probation', 'Probation', isHr || team.length > 0]]
  return (<>
    <TopBar title="Performance" icon={<Target size={16} />}>
      <Tabs tabs={tabs.filter(item => item[2]).map(([id, label]) => ({ id, label }))} active={tab} onChange={setTab} label="Performance sections" />
    </TopBar>
    <div className="pad">
      {tab === 'tracking' && (<>
        {subjects.length > 1 && <label className="in"><span>Person</span><select value={subject?.id ?? ''} onChange={event => setSubjectId(event.target.value)}>{subjects.map(item => <option key={item.id} value={item.id}>{item.id === me?.id ? `${item.name} (me)` : item.name}</option>)}</select></label>}
        {subject ? <Tracking key={subject.id} subject={subject} canEditManual={isHr || (subject.managerEmail ?? '').toLowerCase() === email} canApplyIncentive={canCreate(role, 'hr-payroll')} settings={settings} crm={crm} notify={notify} /> : <EmptyState message="No employee record is linked to your login. Ask HR to add you in Employees." />}
      </>)}
      {tab === 'targets' && isHr && <Targets employees={employees.rows} notify={notify} />}
      {tab === 'appraisals' && <Appraisals me={me} employees={employees.rows} isHr={isHr} user={user} settings={settings} notify={notify} />}
      {tab === 'probation' && <Probation employees={employees.rows} isHr={isHr} settings={settings} user={user} notify={notify} />}
    </div>
  </>)
}
