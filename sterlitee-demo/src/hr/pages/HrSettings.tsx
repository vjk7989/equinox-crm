import { useState, type ReactNode } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type { Shift } from '../../../functions/src/hr/types'
import type { PtSlab, TaxSlab } from '../../../functions/src/hr/statutoryLib'
import { CHAIN_TYPES, MAX_LETTER_BODY, sanitizeHrSettings, type ChainStep, type HrSettings, type LeaveType } from '../settings'
import { REQUEST_LABELS } from '../hrUi'
import type { HrEnv } from '../env'
import { Banner } from '../../ui/Banner'
import '../../styles/hr.css'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const PLACEHOLDERS = ['{{name}}', '{{designation}}', '{{joinDate}}', '{{entity}}', '{{ctc}}', '{{lastWorkingDay}}', '{{date}}']
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'item'
const uniqueId = (text: string, taken: string[]) => {
  const base = slug(text)
  let id = base
  for (let count = 2; taken.includes(id); count++) id = `${base}-${count}`
  return id
}
const STEP_LABELS: Record<string, string> = { manager: 'Reporting manager', managersManager: "Manager's manager", hr: 'HR', admin: 'Admin' }
const percent = (value: number) => String(Math.round(value * 10000) / 100)
const fromPercent = (text: string) => (Number(text) || 0) / 100

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <details className="hr-card hr-section"><summary><b>{title}</b>{hint && <span className="hr-muted">{hint}</span>}</summary><div className="hr-section-body">{children}</div></details>
}

function Num({ label, value, onChange, step = 1 }: { label: string; value: number; onChange: (value: number) => void; step?: number }) {
  return <label className="in"><span>{label}</span><input inputMode="decimal" step={step} value={Number.isFinite(value) ? value : ''} onChange={event => onChange(Number(event.target.value))} /></label>
}
function Pct({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return <label className="in"><span>{label} (%)</span><input inputMode="decimal" value={percent(value)} onChange={event => onChange(fromPercent(event.target.value))} /></label>
}

function StringList({ items, onChange, placeholder }: { items: string[]; onChange: (items: string[]) => void; placeholder: string }) {
  const [text, setText] = useState('')
  const add = () => {
    const value = text.trim()
    if (value && !items.includes(value)) onChange([...items, value])
    setText('')
  }
  return (
    <>
      <div className="hr-chips">{items.map(item => <span className="hr-chip" key={item}>{item}<button aria-label={`Remove ${item}`} onClick={() => onChange(items.filter(entry => entry !== item))}>×</button></span>)}</div>
      <div className="hr-line two"><input value={text} placeholder={placeholder} onChange={event => setText(event.target.value)} onKeyDown={event => event.key === 'Enter' && add()} /><button className="btn" onClick={add}><Plus size={14} />Add</button></div>
    </>
  )
}

export function HrSettingsPage({ env }: { env: HrEnv }) {
  const [draft, setDraft] = useState<HrSettings>(env.settings)
  const [notice, setNotice] = useState('')
  const set = (patch: Partial<HrSettings>) => { setNotice(''); setDraft({ ...draft, ...patch }) }
  const statutory = draft.statutory
  const setStat = (patch: Partial<HrSettings['statutory']>) => set({ statutory: { ...statutory, ...patch } })
  const dirty = JSON.stringify(draft) !== JSON.stringify(env.settings)
  const roles = env.directory.roles

  const errors = [
    ...(draft.shifts.some(shift => !shift.name.trim()) ? ['Every shift needs a name'] : []),
    ...(draft.leaveTypes.some(type => !type.name.trim()) ? ['Every leave type needs a name'] : []),
    ...(draft.entities.some(item => !item.name.trim()) ? ['Every entity needs a name'] : []),
    ...(draft.exitClearances.some(item => !item.label.trim()) ? ['Every exit clearance needs a name'] : []),
    ...(draft.departments.some(item => !item.name.trim()) ? ['Every department needs a name'] : []),
    ...(draft.letterTemplates.some(item => !item.name.trim() || !item.body.trim()) ? ['Every letter template needs a name and a body'] : []),
    ...(draft.appraisalCycles.some(item => !item.name.trim() || !item.from || !item.to || item.to < item.from) ? ['Appraisal cycles need a name and a valid date range'] : []),
    ...(draft.holidays.some(item => !item.name.trim() || !item.date) ? ['Every holiday needs a date and a name'] : []),
    ...(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.senderEmail) ? ['Sender email is not valid'] : []),
  ]

  const save = () => {
    const clean = sanitizeHrSettings(draft)
    // Any change to the numbers must be re-checked by the accountant before payroll can run.
    const statutoryChanged = JSON.stringify({ ...clean.statutory, verified: 0, verifiedBy: 0, verifiedAt: 0 }) !== JSON.stringify({ ...env.settings.statutory, verified: 0, verifiedBy: 0, verifiedAt: 0 })
    const next = statutoryChanged ? { ...clean, statutory: { ...clean.statutory, verified: false, verifiedBy: '', verifiedAt: 0 } } : clean
    env.updateSettings(() => next)
    setDraft(next)
    setNotice(statutoryChanged ? 'Saved. Statutory figures changed, so they need to be verified again.' : 'Saved.')
  }
  const verify = () => {
    const next = { ...env.settings, statutory: { ...env.settings.statutory, verified: true, verifiedBy: env.user.email, verifiedAt: Date.now() } }
    env.updateSettings(() => next)
    setDraft(next)
  }

  const shiftRow = (shift: Shift, index: number) => {
    const update = (patch: Partial<Shift>) => set({ shifts: draft.shifts.map((item, at) => (at === index ? { ...item, ...patch } : item)) })
    return (
      <div className="hr-card" key={shift.id}>
        <div className="hr-form">
          <label className="in"><span>Name</span><input value={shift.name} onChange={event => update({ name: event.target.value })} /></label>
          <label className="in"><span>Start</span><input type="time" value={shift.start} onChange={event => update({ start: event.target.value })} /></label>
          <label className="in"><span>End</span><input type="time" value={shift.end} onChange={event => update({ end: event.target.value })} /></label>
          <Num label="Grace (minutes)" value={shift.graceMinutes} onChange={value => update({ graceMinutes: value })} />
          <Num label="Half day below (minutes)" value={shift.halfDayMinutes} onChange={value => update({ halfDayMinutes: value })} />
          <Num label="Full day from (minutes)" value={shift.fullDayMinutes} onChange={value => update({ fullDayMinutes: value })} />
          <Num label="Late marks per half day (0 = off)" value={shift.latesPerHalfDay ?? 0} onChange={value => update({ latesPerHalfDay: value })} />
        </div>
        <div className="hr-checks">{DAYS.map((label, day) => <label className="hr-check" key={label}><input type="checkbox" checked={shift.weeklyOffs.includes(day)} onChange={event => update({ weeklyOffs: event.target.checked ? [...shift.weeklyOffs, day].sort() : shift.weeklyOffs.filter(item => item !== day) })} />{label} off</label>)}</div>
        <div className="hr-actions"><button className="btn" disabled={draft.shifts.length < 2 || draft.defaultShiftId === shift.id} onClick={() => set({ shifts: draft.shifts.filter((_, at) => at !== index) })}><Trash2 size={14} />Remove</button></div>
      </div>
    )
  }

  const leaveRow = (type: LeaveType, index: number) => {
    const update = (patch: Partial<LeaveType>) => set({ leaveTypes: draft.leaveTypes.map((item, at) => (at === index ? { ...item, ...patch } : item)) })
    return (
      <div className="hr-card" key={type.id}>
        <div className="hr-form">
          <label className="in"><span>Name</span><input value={type.name} onChange={event => update({ name: event.target.value })} /></label>
          <Num label="Days per year" value={type.perYear} onChange={value => update({ perYear: value })} />
          <label className="in"><span>Credited</span><select value={type.accrual} onChange={event => update({ accrual: event.target.value as LeaveType['accrual'] })}><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></label>
          <Num label="Carry-forward cap (days)" value={type.carryForwardCap} onChange={value => update({ carryForwardCap: value })} />
        </div>
        <div className="hr-checks">
          <label className="hr-check"><input type="checkbox" checked={type.paid} onChange={event => update({ paid: event.target.checked })} />Paid</label>
          <label className="hr-check"><input type="checkbox" checked={Boolean(type.encashable)} onChange={event => update({ encashable: event.target.checked })} />Encashable at exit</label>
          <label className="hr-check"><input type="checkbox" checked={type.probationAllowed} onChange={event => update({ probationAllowed: event.target.checked })} />Usable during probation</label>
        </div>
        <div className="hr-actions"><button className="btn" onClick={() => set({ leaveTypes: draft.leaveTypes.filter((_, at) => at !== index) })}><Trash2 size={14} />Remove</button></div>
      </div>
    )
  }

  const taxRows = (key: 'newSlabs' | 'oldSlabs') => statutory.tds[key].map((slab, index) => {
    const update = (patch: Partial<TaxSlab>) => setStat({ tds: { ...statutory.tds, [key]: statutory.tds[key].map((item, at) => (at === index ? { ...item, ...patch } : item)) } })
    return (
      <div className="hr-line three" key={index}>
        <input aria-label="From" inputMode="decimal" value={slab.from} onChange={event => update({ from: Number(event.target.value) || 0 })} />
        <input aria-label="To (blank = no limit)" inputMode="decimal" placeholder="No limit" value={slab.to ?? ''} onChange={event => update({ to: event.target.value ? Number(event.target.value) : undefined })} />
        <input aria-label="Rate (%)" inputMode="decimal" value={percent(slab.rate)} onChange={event => update({ rate: fromPercent(event.target.value) })} />
      </div>
    )
  })
  const ptRows = statutory.ptSlabs.map((slab, index) => {
    const update = (patch: Partial<PtSlab>) => setStat({ ptSlabs: statutory.ptSlabs.map((item, at) => (at === index ? { ...item, ...patch } : item)) })
    return (
      <div className="hr-line four" key={index}>
        <input aria-label="From (gross)" inputMode="decimal" value={slab.from} onChange={event => update({ from: Number(event.target.value) || 0 })} />
        <input aria-label="To (blank = no limit)" inputMode="decimal" placeholder="No limit" value={slab.to ?? ''} onChange={event => update({ to: event.target.value ? Number(event.target.value) : undefined })} />
        <input aria-label="Monthly PT" inputMode="decimal" value={slab.amount} onChange={event => update({ amount: Number(event.target.value) || 0 })} />
        <input aria-label="February PT (optional)" inputMode="decimal" placeholder="Same" value={slab.febAmount ?? ''} onChange={event => update({ febAmount: event.target.value ? Number(event.target.value) : undefined })} />
      </div>
    )
  })

  return (
    <div className="hr-page">
      <Section title="Entities and departments">
        {draft.entities.map((item, index) => {
          const update = (patch: Partial<typeof item>) => set({ entities: draft.entities.map((row, at) => (at === index ? { ...row, ...patch } : row)) })
          return (
            <div className="hr-card" key={item.id}>
              <div className="hr-form">
                <label className="in"><span>Company name</span><input value={item.name} onChange={event => update({ name: event.target.value })} /></label>
                <label className="in"><span>Address (registered address on letters)</span><input value={item.address} onChange={event => update({ address: event.target.value })} /></label>
                <label className="in"><span>Phone</span><input inputMode="tel" value={item.phone ?? ''} onChange={event => update({ phone: event.target.value })} /></label>
                <label className="in"><span>Website</span><input value={item.website ?? ''} onChange={event => update({ website: event.target.value })} /></label>
                <label className="in"><span>RERA number (shown on letter footers)</span><input value={item.rera ?? ''} onChange={event => update({ rera: event.target.value })} /></label>
              </div>
              <div className="hr-actions"><button className="btn" disabled={draft.entities.length < 2} onClick={() => set({ entities: draft.entities.filter((_, at) => at !== index) })}><Trash2 size={14} />Remove</button></div>
            </div>
          )
        })}
        <div className="hr-actions"><button className="btn" onClick={() => set({ entities: [...draft.entities, { id: uniqueId('entity', draft.entities.map(item => item.id)), name: '', address: '' }] })}><Plus size={14} />Add entity</button></div>
        {draft.departments.map((item, index) => (
          <div className="hr-line two" key={item.id}>
            <input aria-label="Department name" placeholder="Department" value={item.name} onChange={event => set({ departments: draft.departments.map((row, at) => (at === index ? { ...row, name: event.target.value } : row)) })} />
            <select aria-label="Department head" value={item.headEmail} onChange={event => set({ departments: draft.departments.map((row, at) => (at === index ? { ...row, headEmail: event.target.value } : row)) })}><option value="">No head</option>{env.directory.users.map(user => <option key={user.email} value={user.email}>{user.name}</option>)}</select>
            <button className="ico" aria-label="Remove department" onClick={() => set({ departments: draft.departments.filter((_, at) => at !== index) })}><Trash2 size={14} /></button>
          </div>
        ))}
        <div className="hr-actions"><button className="btn" onClick={() => set({ departments: [...draft.departments, { id: uniqueId('department', draft.departments.map(item => item.id)), name: '', headEmail: '' }] })}><Plus size={14} />Add department</button></div>
        <b>Exit clearances (who signs off an exit)</b>
        {draft.exitClearances.map((item, index) => (
          <div className="hr-line two" key={item.id}>
            <input aria-label="Clearance name" value={item.label} onChange={event => set({ exitClearances: draft.exitClearances.map((row, at) => (at === index ? { ...row, label: event.target.value } : row)) })} />
            <span className="hr-muted">{item.id}</span>
            <button className="ico" aria-label="Remove clearance" disabled={draft.exitClearances.length < 2} onClick={() => set({ exitClearances: draft.exitClearances.filter((_, at) => at !== index) })}><Trash2 size={14} /></button>
          </div>
        ))}
        <div className="hr-actions"><button className="btn" onClick={() => set({ exitClearances: [...draft.exitClearances, { id: uniqueId('clearance', draft.exitClearances.map(item => item.id)), label: '' }] })}><Plus size={14} />Add clearance</button></div>
        <b>Designations</b>
        <StringList items={draft.designations} onChange={designations => set({ designations })} placeholder="Add a designation" />
      </Section>

      <Section title="Shifts" hint="Default shift, and shift by role">
        {draft.shifts.map(shiftRow)}
        <div className="hr-actions"><button className="btn" onClick={() => set({ shifts: [...draft.shifts, { id: uniqueId('shift', draft.shifts.map(item => item.id)), name: 'New shift', start: '09:30', end: '18:30', graceMinutes: 15, halfDayMinutes: 240, fullDayMinutes: 480, weeklyOffs: [0], latesPerHalfDay: 3 }] })}><Plus size={14} />Add shift</button></div>
        <label className="in"><span>Default shift</span><select value={draft.defaultShiftId} onChange={event => set({ defaultShiftId: event.target.value })}>{draft.shifts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <b>Shift by role</b>
        <p className="hr-muted">An employee's own shift wins, then the role's shift, then the default.</p>
        {roles.map(role => (
          <label className="in" key={role.id}><span>{role.label}</span>
            <select value={draft.roleShiftDefaults[role.id] ?? ''} onChange={event => { const next = { ...draft.roleShiftDefaults }; if (event.target.value) next[role.id] = event.target.value; else delete next[role.id]; set({ roleShiftDefaults: next }) }}>
              <option value="">Use default</option>{draft.shifts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
        ))}
      </Section>

      <Section title="Leave types and holidays">
        {draft.leaveTypes.map(leaveRow)}
        <div className="hr-actions"><button className="btn" onClick={() => set({ leaveTypes: [...draft.leaveTypes, { id: uniqueId('leave', draft.leaveTypes.map(item => item.id)), name: '', perYear: 0, accrual: 'monthly', carryForwardCap: 0, paid: true, probationAllowed: false }] })}><Plus size={14} />Add leave type</button></div>
        <b>Holidays</b>
        {draft.holidays.map((item, index) => (
          <div className="hr-line two" key={index}>
            <input type="date" aria-label="Date" value={item.date} onChange={event => set({ holidays: draft.holidays.map((row, at) => (at === index ? { ...row, date: event.target.value } : row)) })} />
            <input aria-label="Holiday name" placeholder="Name" value={item.name} onChange={event => set({ holidays: draft.holidays.map((row, at) => (at === index ? { ...row, name: event.target.value } : row)) })} />
            <button className="ico" aria-label="Remove holiday" onClick={() => set({ holidays: draft.holidays.filter((_, at) => at !== index) })}><Trash2 size={14} /></button>
          </div>
        ))}
        <div className="hr-actions"><button className="btn" onClick={() => set({ holidays: [...draft.holidays, { date: '', name: '' }] })}><Plus size={14} />Add holiday</button></div>
      </Section>

      <Section title="Policies and payroll dates">
        <div className="hr-form">
          <Num label="Probation (days)" value={draft.probationDays} onChange={value => set({ probationDays: value })} />
          <Num label="Probation reminder (days before end)" value={draft.probationReminderDays} onChange={value => set({ probationReminderDays: value })} />
          <Num label="Notice period (days)" value={draft.noticeDays} onChange={value => set({ noticeDays: value })} />
          <Num label="Notice during probation (days)" value={draft.probationNoticeDays} onChange={value => set({ probationNoticeDays: value })} />
          <Num label="Payroll day of month" value={draft.payrollDay} onChange={value => set({ payrollDay: value })} />
          <Num label="Payslip email day" value={draft.payslipEmailDay} onChange={value => set({ payslipEmailDay: value })} />
          <Pct label="Basic share of gross" value={draft.salaryDefaults.basicPercent / 100} onChange={value => set({ salaryDefaults: { ...draft.salaryDefaults, basicPercent: value * 100 } })} />
          <Pct label="HRA share of basic" value={draft.salaryDefaults.hraPercentOfBasic / 100} onChange={value => set({ salaryDefaults: { ...draft.salaryDefaults, hraPercentOfBasic: value * 100 } })} />
        </div>
      </Section>

      <Section title="Statutory (PF, ESI, PT, TDS)" hint={statutory.verified ? 'Verified' : 'Not verified: payroll cannot run'}>
        <div className="hr-form">
          <Pct label="EPF employee rate" value={statutory.epf.rate} onChange={value => setStat({ epf: { ...statutory.epf, rate: value } })} />
          <Num label="EPF wage cap (monthly)" value={statutory.epf.wageCap} onChange={value => setStat({ epf: { ...statutory.epf, wageCap: value } })} />
          <Pct label="EPS rate" value={statutory.epf.epsRate} onChange={value => setStat({ epf: { ...statutory.epf, epsRate: value } })} />
          <Num label="EPS wage cap" value={statutory.epf.epsWageCap} onChange={value => setStat({ epf: { ...statutory.epf, epsWageCap: value } })} />
          <Pct label="ESI employee rate" value={statutory.esi.employeeRate} onChange={value => setStat({ esi: { ...statutory.esi, employeeRate: value } })} />
          <Pct label="ESI employer rate" value={statutory.esi.employerRate} onChange={value => setStat({ esi: { ...statutory.esi, employerRate: value } })} />
          <Num label="ESI gross limit (monthly)" value={statutory.esi.grossLimit} onChange={value => setStat({ esi: { ...statutory.esi, grossLimit: value } })} />
          <Pct label="Cess" value={statutory.tds.cess} onChange={value => setStat({ tds: { ...statutory.tds, cess: value } })} />
          <Num label="Standard deduction, new regime" value={statutory.tds.stdDeductionNew} onChange={value => setStat({ tds: { ...statutory.tds, stdDeductionNew: value } })} />
          <Num label="Standard deduction, old regime" value={statutory.tds.stdDeductionOld} onChange={value => setStat({ tds: { ...statutory.tds, stdDeductionOld: value } })} />
          <Num label="87A income limit, new" value={statutory.tds.rebateLimitNew} onChange={value => setStat({ tds: { ...statutory.tds, rebateLimitNew: value } })} />
          <Num label="87A rebate, new" value={statutory.tds.rebateMaxNew} onChange={value => setStat({ tds: { ...statutory.tds, rebateMaxNew: value } })} />
          <Num label="87A income limit, old" value={statutory.tds.rebateLimitOld} onChange={value => setStat({ tds: { ...statutory.tds, rebateLimitOld: value } })} />
          <Num label="87A rebate, old" value={statutory.tds.rebateMaxOld} onChange={value => setStat({ tds: { ...statutory.tds, rebateMaxOld: value } })} />
        </div>
        <b>Professional tax slabs (monthly gross)</b>
        {ptRows}
        <div className="hr-actions"><button className="btn" onClick={() => setStat({ ptSlabs: [...statutory.ptSlabs, { from: 0, amount: 0 }] })}><Plus size={14} />Add slab</button></div>
        <b>Income tax slabs, new regime (annual)</b>
        {taxRows('newSlabs')}
        <b>Income tax slabs, old regime (annual)</b>
        {taxRows('oldSlabs')}
        <p className="hr-muted">Defaults are indicative. {statutory.verified ? `Verified by ${statutory.verifiedBy}.` : 'Have the accountant check every figure, then verify.'} Changing any figure clears the verification.</p>
        <div className="hr-actions"><button className="btn pri" disabled={statutory.verified || dirty} title={dirty ? 'Save your changes first' : ''} onClick={verify}>Mark statutory config verified</button></div>
      </Section>

      <Section title="Recruitment and onboarding">
        <b>Candidate stages</b>
        <StringList items={draft.candidateStages} onChange={candidateStages => set({ candidateStages })} placeholder="Add a stage" />
        <b>Onboarding checklist</b>
        <StringList items={draft.onboardingChecklist} onChange={onboardingChecklist => set({ onboardingChecklist })} placeholder="Add a checklist item" />
      </Section>

      <Section title="Approval chains" hint="Who approves each kind of request, in order">
        <p className="hr-muted">A missing manager is skipped, and nobody approves their own request. A chain must have at least one step.</p>
        {CHAIN_TYPES.map(type => {
          const steps = draft.approvalChains[type]
          const setSteps = (next: ChainStep[]) => set({ approvalChains: { ...draft.approvalChains, [type]: next } })
          return (
            <div className="hr-card" key={type}>
              <b>{REQUEST_LABELS[type] ?? type}</b>
              {steps.map((step, index) => (
                <div className="hr-line steps" key={index}>
                  <span className="hr-muted">{index + 1}.</span>
                  <select aria-label={`Step ${index + 1}`} value={step} onChange={event => setSteps(steps.map((item, at) => (at === index ? (event.target.value as ChainStep) : item)))}>
                    {Object.entries(STEP_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                    {roles.map(role => <option key={role.id} value={`role:${role.id}`}>Anyone with role: {role.label}</option>)}
                  </select>
                  <button className="ico" aria-label="Move up" disabled={index === 0} onClick={() => setSteps(steps.map((item, at) => (at === index - 1 ? steps[index] : at === index ? steps[index - 1] : item)))}>↑</button>
                  <button className="ico" aria-label="Move down" disabled={index === steps.length - 1} onClick={() => setSteps(steps.map((item, at) => (at === index + 1 ? steps[index] : at === index ? steps[index + 1] : item)))}>↓</button>
                  <button className="ico" aria-label="Remove step" disabled={steps.length < 2} onClick={() => setSteps(steps.filter((_, at) => at !== index))}><Trash2 size={14} /></button>
                </div>
              ))}
              <div className="hr-actions"><button className="btn" disabled={steps.length >= 6} onClick={() => setSteps([...steps, 'hr'])}><Plus size={14} />Add step</button></div>
            </div>
          )
        })}
      </Section>

      <Section title="Comp-off, attendance fixes and incentives">
        <b>Comp-off</b>
        <label className="hr-check"><input type="checkbox" checked={draft.compOff.enabled} onChange={event => set({ compOff: { ...draft.compOff, enabled: event.target.checked } })} />Employees can claim comp-off for working a weekly off or holiday</label>
        <div className="hr-form">
          <Num label="Claim within (days)" value={draft.compOff.claimWindowDays} onChange={value => set({ compOff: { ...draft.compOff, claimWindowDays: value } })} />
          <Num label="Expires after (days, 0 = never)" value={draft.compOff.expiryDays} onChange={value => set({ compOff: { ...draft.compOff, expiryDays: value } })} />
        </div>
        <label className="hr-check"><input type="checkbox" checked={draft.compOff.halfDayAllowed} onChange={event => set({ compOff: { ...draft.compOff, halfDayAllowed: event.target.checked } })} />Allow half-day claims</label>
        <b>Attendance regularization</b>
        <label className="hr-check"><input type="checkbox" checked={draft.regularize.enabled} onChange={event => set({ regularize: { ...draft.regularize, enabled: event.target.checked } })} />Employees can request attendance fixes</label>
        <div className="hr-form"><Num label="Allowed back (days)" value={draft.regularize.maxDaysBack} onChange={value => set({ regularize: { ...draft.regularize, maxDaysBack: value } })} /></div>
        <b>Incentives and bonuses</b>
        <label className="hr-check"><input type="checkbox" checked={draft.incentives.enabled} onChange={event => set({ incentives: { ...draft.incentives, enabled: event.target.checked } })} />Pay incentives through payroll</label>
        <div className="hr-form"><label className="in"><span>Payslip label</span><input value={draft.incentives.label} maxLength={40} onChange={event => set({ incentives: { ...draft.incentives, label: event.target.value } })} /></label></div>
        <div className="hr-form">
          <Num label="Default incentive per booking (Rs.)" value={draft.incentives.defaultPerBooking} onChange={value => set({ incentives: { ...draft.incentives, defaultPerBooking: value } })} />
          <Num label="Default incentive % of booked value" value={draft.incentives.defaultPercent} onChange={value => set({ incentives: { ...draft.incentives, defaultPercent: value } })} />
        </div>
        <p className="hr-muted">Used in Performance suggestions for anyone without their own rule in Targets.</p>
        <div className="hr-checks">
          {([['inEsi', 'Counts for ESI'], ['inPt', 'Counts for professional tax'], ['inTds', 'Counts for TDS'], ['inPf', 'Counts for PF']] as const).map(([key, label]) => (
            <label className="hr-check" key={key}><input type="checkbox" checked={draft.incentives[key]} onChange={event => set({ incentives: { ...draft.incentives, [key]: event.target.checked } })} />{label}</label>
          ))}
        </div>
      </Section>

      <Section title="Who sees what" hint="Dashboard tiles and payroll access by role">
        {([['celebrationsRoles', 'Birthdays and work anniversaries'], ['hrTilesRoles', 'HR dashboard tiles (leave today, approvals, who is out)'], ['payrollViewerRoles', 'Can view payroll runs and payslips (Admin and HR always can)']] as const).map(([key, title]) => (
          <div key={key}>
            <b>{title}</b>
            <div className="hr-checks">
              {roles.map(role => (
                <label className="hr-check" key={role.id}>
                  <input type="checkbox" checked={draft.visibility[key].includes(role.id)} onChange={event => set({ visibility: { ...draft.visibility, [key]: event.target.checked ? [...draft.visibility[key], role.id] : draft.visibility[key].filter(item => item !== role.id) } })} />{role.label}
                </label>
              ))}
            </div>
          </div>
        ))}
      </Section>

      <Section title="Interviews">
        <label className="hr-check"><input type="checkbox" checked={draft.interviews.addToCalendar} onChange={event => set({ interviews: { ...draft.interviews, addToCalendar: event.target.checked } })} />Put scheduled interviews on the interviewer's Google Calendar</label>
        <label className="hr-check"><input type="checkbox" checked={draft.interviews.showPosition} onChange={event => set({ interviews: { ...draft.interviews, showPosition: event.target.checked } })} />Show the position (not only the name) on the calendar and task</label>
      </Section>

      <Section title="Letter templates" hint={`${draft.letterTemplates.length} template(s)`}>
        <p className="hr-muted">Placeholders: {PLACEHOLDERS.join(' ')}. Unknown ones stay visible in the letter.</p>
        {draft.letterTemplates.map((item, index) => (
          <div className="hr-card" key={item.id}>
            <input aria-label="Template name" placeholder="Template name" value={item.name} onChange={event => set({ letterTemplates: draft.letterTemplates.map((row, at) => (at === index ? { ...row, name: event.target.value } : row)) })} />
            <textarea aria-label="Template body" rows={8} maxLength={MAX_LETTER_BODY} value={item.body} onChange={event => set({ letterTemplates: draft.letterTemplates.map((row, at) => (at === index ? { ...row, body: event.target.value } : row)) })} />
            <div className="hr-row"><span className="hr-muted">{item.body.length}/{MAX_LETTER_BODY}</span><button className="btn" onClick={() => set({ letterTemplates: draft.letterTemplates.filter((_, at) => at !== index) })}><Trash2 size={14} />Remove</button></div>
          </div>
        ))}
        <div className="hr-actions"><button className="btn" disabled={draft.letterTemplates.length >= 20} onClick={() => set({ letterTemplates: [...draft.letterTemplates, { id: uniqueId('letter', draft.letterTemplates.map(item => item.id)), name: '', body: '' }] })}><Plus size={14} />Add template</button></div>
      </Section>

      <Section title="Email sender and appraisal cycles">
        <label className="in"><span>Send payslips and letters from</span><input type="email" inputMode="email" value={draft.senderEmail} onChange={event => set({ senderEmail: event.target.value })} /></label>
        {draft.appraisalCycles.map((item, index) => (
          <div className="hr-line three" key={item.id}>
            <input aria-label="Cycle name" placeholder="Name" value={item.name} onChange={event => set({ appraisalCycles: draft.appraisalCycles.map((row, at) => (at === index ? { ...row, name: event.target.value } : row)) })} />
            <input type="date" aria-label="From" value={item.from} onChange={event => set({ appraisalCycles: draft.appraisalCycles.map((row, at) => (at === index ? { ...row, from: event.target.value } : row)) })} />
            <input type="date" aria-label="To" value={item.to} onChange={event => set({ appraisalCycles: draft.appraisalCycles.map((row, at) => (at === index ? { ...row, to: event.target.value } : row)) })} />
            <button className="ico" aria-label="Remove cycle" onClick={() => set({ appraisalCycles: draft.appraisalCycles.filter((_, at) => at !== index) })}><Trash2 size={14} /></button>
          </div>
        ))}
        <div className="hr-actions"><button className="btn" onClick={() => set({ appraisalCycles: [...draft.appraisalCycles, { id: uniqueId('cycle', draft.appraisalCycles.map(item => item.id)), name: '', from: '', to: '' }] })}><Plus size={14} />Add cycle</button></div>
      </Section>

      <div className="hr-savebar">
        {errors.slice(0, 3).map(error => <Banner key={error} tone="bad">{error}</Banner>)}
        {notice && <span className="hr-muted">{notice}</span>}
        <button className="btn pri" disabled={!dirty || errors.length > 0} onClick={save}>Save settings</button>
      </div>
    </div>
  )
}
