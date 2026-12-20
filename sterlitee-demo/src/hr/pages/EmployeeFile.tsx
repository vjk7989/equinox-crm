import { useEffect, useState } from 'react'
import { addDoc, arrayUnion, collection, deleteDoc, doc, setDoc, updateDoc, where } from 'firebase/firestore'
import { deleteObject, ref, uploadBytes } from 'firebase/storage'
import { ArrowLeft, Trash2 } from 'lucide-react'
import type { SalaryStructure } from '../../../functions/src/hr/payrollLib'
import { db, storage } from '../../firebase'
import { fmtDate } from '../../data/util'
import { hrIssueLetter, hrSubmit, openStoredFile } from '../api'
import { addDays, defaultStructure, expiryState, toEmployeeDoc, validateEmployee, validatePrivate, structureGross, EMPLOYEE_STATUSES, type EmployeeForm, type PrivateForm } from '../employeeForm'
import type { HrEnv } from '../env'
import { Empty, Pill, Tabs, money, todayIst } from '../hrUi'
import { useCollection, useDocument, useEmployees, type AssetRecord, type EmployeeRecord, type LetterRecord } from '../store'
import { Banner } from '../../ui/Banner'
import { ConfirmDialog } from '../../ui/Dialog'
import { SkeletonRows } from '../../ui/Skeleton'
import '../../styles/hr.css'

type Stored = { documents?: { type: string; name: string; path: string; expiry?: string }[]; salary?: SalaryStructure; history?: { effectiveDate: string; structure: SalaryStructure; reason?: string; approvedAt?: number; by?: string }[] } & Record<string, any>
const TABS = [
  { id: 'job', label: 'Job' }, { id: 'personal', label: 'Personal & bank' }, { id: 'salary', label: 'Salary' }, { id: 'documents', label: 'Documents' },
  { id: 'onboarding', label: 'Onboarding' }, { id: 'assets', label: 'Assets' }, { id: 'letters', label: 'Letters' },
] as const
type FileTab = (typeof TABS)[number]['id']

const formOf = (employee: EmployeeRecord): EmployeeForm => ({
  name: employee.name, email: employee.email ?? '', crmName: employee.crmName ?? '', entity: employee.entity ?? '', department: employee.department ?? '', designation: employee.designation ?? '',
  managerEmpId: employee.managerEmpId ?? '', joinDate: employee.joinDate, status: employee.status, probationEnd: employee.probationEnd ?? '', shiftId: employee.shiftId ?? '',
  probationDays: employee.probationDays === undefined ? '' : String(employee.probationDays), noticeDays: employee.noticeDays === undefined ? '' : String(employee.noticeDays), regime: employee.regime ?? 'new',
})

export const stateTone = (status: string) => (status === 'confirmed' ? 'good' : status === 'probation' || status === 'pre-joining' ? 'info' : status === 'notice' ? 'warn' : 'mute') as 'good' | 'info' | 'warn' | 'mute'

function Field({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return <label className="in"><span>{label}</span>{children}{error && <em className="err">{error}</em>}</label>
}

export function EmployeeFields({ form, setForm, errors, env, employees, empId }: { form: EmployeeForm; setForm: (form: EmployeeForm) => void; errors: Record<string, string>; env: HrEnv; employees: EmployeeRecord[]; empId: string }) {
  const set = (patch: Partial<EmployeeForm>) => setForm({ ...form, ...patch })
  const crmUsers = env.directory.users
  return (
    <div className="hr-form">
      <Field label="Full name" error={errors.name}><input value={form.name} onChange={event => set({ name: event.target.value })} /></Field>
      <Field label="Work email (login)" error={errors.email}>
        <input type="email" inputMode="email" autoCapitalize="none" value={form.email} onChange={event => {
          const email = event.target.value
          const match = crmUsers.find(user => user.email === email.trim().toLowerCase())
          set({ email, ...(match && !form.crmName ? { crmName: match.name } : {}) })
        }} />
      </Field>
      <Field label="CRM user (name on leads and visits)" error={errors.crmName}>
        <select value={form.crmName} onChange={event => set({ crmName: event.target.value })}><option value="">Not a CRM user</option>{crmUsers.map(user => <option key={user.email} value={user.name}>{user.name}</option>)}</select>
      </Field>
      <Field label="Entity"><select value={form.entity} onChange={event => set({ entity: event.target.value })}><option value="">None</option>{env.settings.entities.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
      <Field label="Department"><select value={form.department} onChange={event => set({ department: event.target.value })}><option value="">None</option>{env.settings.departments.map(item => <option key={item.id} value={item.name}>{item.name}</option>)}</select></Field>
      <Field label="Designation"><input list="hr-designations" value={form.designation} onChange={event => set({ designation: event.target.value })} /><datalist id="hr-designations">{env.settings.designations.map(item => <option key={item} value={item} />)}</datalist></Field>
      <Field label="Reports to" error={errors.managerEmpId}>
        <select value={form.managerEmpId} onChange={event => set({ managerEmpId: event.target.value })}><option value="">Nobody</option>{employees.filter(item => item.id !== empId).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
      </Field>
      <Field label="Join date" error={errors.joinDate}><input type="date" value={form.joinDate} onChange={event => set({ joinDate: event.target.value, ...(form.status === 'probation' && !form.probationEnd && event.target.value ? { probationEnd: addDays(event.target.value, env.settings.probationDays) } : {}) })} /></Field>
      <Field label="Status"><select value={form.status} onChange={event => set({ status: event.target.value as EmployeeForm['status'] })}>{EMPLOYEE_STATUSES.map(status => <option key={status}>{status}</option>)}</select></Field>
      <Field label="Probation ends" error={errors.probationEnd}><input type="date" value={form.probationEnd} onChange={event => set({ probationEnd: event.target.value })} /></Field>
      <Field label="Shift (blank = role default)"><select value={form.shiftId} onChange={event => set({ shiftId: event.target.value })}><option value="">Inherit</option>{env.settings.shifts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
      <Field label={`Probation days (blank = ${env.settings.probationDays})`} error={errors.probationDays}><input inputMode="numeric" value={form.probationDays} onChange={event => set({ probationDays: event.target.value })} /></Field>
      <Field label={`Notice days (blank = ${env.settings.noticeDays})`} error={errors.noticeDays}><input inputMode="numeric" value={form.noticeDays} onChange={event => set({ noticeDays: event.target.value })} /></Field>
      <Field label="Tax regime"><select value={form.regime} onChange={event => set({ regime: event.target.value as EmployeeForm['regime'] })}><option value="new">New regime</option><option value="old">Old regime</option></select></Field>
    </div>
  )
}

function JobTab({ env, employee, employees }: { env: HrEnv; employee: EmployeeRecord; employees: EmployeeRecord[] }) {
  const [form, setForm] = useState(() => formOf(employee))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const save = async () => {
    const found = validateEmployee(form, employee.id, employees, env.directory.users.map(user => user.name))
    setErrors(found)
    if (Object.keys(found).length) return
    setBusy(true)
    try {
      await setDoc(doc(db, 'hr_employees', employee.id), { id: employee.id, ...toEmployeeDoc(form, employees.find(item => item.id === form.managerEmpId)?.email ?? ''), ...(employee.onboarding ? { onboarding: employee.onboarding } : {}) })
      env.notify('Saved')
    } catch { env.notify('Could not save') }
    setBusy(false)
  }
  return (
    <div className="hr-card">
      <EmployeeFields form={form} setForm={setForm} errors={errors} env={env} employees={employees} empId={employee.id} />
      <div className="hr-actions"><button className="btn pri" disabled={busy} onClick={() => void save()}>Save</button></div>
    </div>
  )
}

const BLANK_PRIVATE: PrivateForm = { pan: '', aadhaar: '', uan: '', esiNo: '', bankHolder: '', bankName: '', account: '', ifsc: '', phone: '', address: '', dob: '', emergencyContact: '' }

function PersonalTab({ env, employee }: { env: HrEnv; employee: EmployeeRecord }) {
  const stored = useDocument<Stored>('hr_private', employee.id)
  const [form, setForm] = useState<PrivateForm>(BLANK_PRIVATE)
  const [errors, setErrors] = useState<Record<string, string>>({})
  useEffect(() => {
    const data = stored.data
    if (!data) return
    setForm({
      pan: data.ids?.pan ?? '', aadhaar: data.ids?.aadhaar ?? '', uan: data.ids?.uan ?? '', esiNo: data.ids?.esiNo ?? '', bankHolder: data.bank?.holder ?? '', bankName: data.bank?.bankName ?? '',
      account: data.bank?.account ?? '', ifsc: data.bank?.ifsc ?? '', phone: data.personal?.phone ?? '', address: data.personal?.address ?? '', dob: data.personal?.dob ?? '', emergencyContact: data.personal?.emergencyContact ?? '',
    })
  }, [stored.data])
  const set = (patch: Partial<PrivateForm>) => setForm({ ...form, ...patch })
  const save = async () => {
    const found = validatePrivate(form)
    setErrors(found)
    if (Object.keys(found).length) return
    try {
      await setDoc(doc(db, 'hr_private', employee.id), {
        personal: { dob: form.dob, phone: form.phone.trim(), address: form.address.trim(), emergencyContact: form.emergencyContact.trim() },
        bank: { holder: form.bankHolder.trim(), bankName: form.bankName.trim(), account: form.account.replace(/\s/g, ''), ifsc: form.ifsc.toUpperCase() },
        ids: { pan: form.pan.toUpperCase(), aadhaar: form.aadhaar.replace(/\s/g, ''), uan: form.uan, esiNo: form.esiNo.trim() },
      }, { merge: true })
      env.notify('Saved')
    } catch { env.notify('Could not save') }
  }
  if (stored.error) return <Banner tone="bad">{stored.error}</Banner>
  return (
    <div className="hr-card">
      <p className="hr-muted">Restricted: only HR, admin and the employee can see this.</p>
      <div className="hr-form">
        <Field label="Date of birth" error={errors.dob}><input type="date" value={form.dob} onChange={event => set({ dob: event.target.value })} /></Field>
        <Field label="Phone"><input inputMode="tel" value={form.phone} onChange={event => set({ phone: event.target.value })} /></Field>
        <Field label="Emergency contact"><input value={form.emergencyContact} onChange={event => set({ emergencyContact: event.target.value })} /></Field>
        <Field label="Address"><input value={form.address} onChange={event => set({ address: event.target.value })} /></Field>
        <Field label="PAN" error={errors.pan}><input autoCapitalize="characters" value={form.pan} onChange={event => set({ pan: event.target.value.toUpperCase() })} placeholder="ABCDE1234F" /></Field>
        <Field label="Aadhaar" error={errors.aadhaar}><input inputMode="numeric" value={form.aadhaar} onChange={event => set({ aadhaar: event.target.value })} /></Field>
        <Field label="UAN (EPF)" error={errors.uan}><input inputMode="numeric" value={form.uan} onChange={event => set({ uan: event.target.value })} /></Field>
        <Field label="ESI number"><input value={form.esiNo} onChange={event => set({ esiNo: event.target.value })} /></Field>
        <Field label="Account holder"><input value={form.bankHolder} onChange={event => set({ bankHolder: event.target.value })} /></Field>
        <Field label="Bank"><input value={form.bankName} onChange={event => set({ bankName: event.target.value })} /></Field>
        <Field label="Account number" error={errors.account}><input inputMode="numeric" value={form.account} onChange={event => set({ account: event.target.value })} /></Field>
        <Field label="IFSC" error={errors.ifsc}><input autoCapitalize="characters" value={form.ifsc} onChange={event => set({ ifsc: event.target.value.toUpperCase() })} placeholder="HDFC0001234" /></Field>
      </div>
      <div className="hr-actions"><button className="btn pri" onClick={() => void save()}>Save</button></div>
    </div>
  )
}

function SalaryTab({ env, employee }: { env: HrEnv; employee: EmployeeRecord }) {
  const stored = useDocument<Stored>('hr_private', employee.id)
  const [structure, setStructure] = useState<SalaryStructure>({ basic: 0, hra: 0, allowances: [], epf: true, esi: false, pt: true, tds: true })
  const [gross, setGross] = useState('')
  const [effective, setEffective] = useState(todayIst())
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [designation, setDesignation] = useState(employee.designation ?? '')
  const [department, setDepartment] = useState(employee.department ?? '')
  useEffect(() => { if (stored.data?.salary) setStructure(stored.data.salary) }, [stored.data])
  const hasSalary = Boolean(stored.data?.salary)
  const set = (patch: Partial<SalaryStructure>) => setStructure({ ...structure, ...patch })
  const save = async () => {
    if (!(structure.basic > 0)) return setError('Basic must be above zero')
    if (structure.allowances.some(item => !item.name.trim() || !(item.amount >= 0))) return setError('Every allowance needs a name and an amount')
    setError('')
    // Once a structure exists, changes go through the approval chain; only the first structure is entered directly.
    if (hasSalary) {
      const changed = { ...(designation.trim() !== (employee.designation ?? '') ? { designation: designation.trim() } : {}), ...(department !== (employee.department ?? '') ? { department } : {}) }
      const result = await hrSubmit({ type: 'revision', payload: { empId: employee.id, effectiveDate: effective, structure, reason: reason.trim(), ...changed } })
      if (!result.ok) return setError(result.error)
      env.notify('Revision submitted for approval')
      return setReason('')
    }
    try {
      await setDoc(doc(db, 'hr_private', employee.id), { salary: structure, history: arrayUnion({ effectiveDate: effective, structure, reason: reason.trim(), by: env.user.email, approvedAt: Date.now() }) }, { merge: true })
      env.notify('Salary structure saved')
      setReason('')
    } catch { setError('Could not save') }
  }
  if (stored.error) return <Banner tone="bad">{stored.error}</Banner>
  const history = [...(stored.data?.history ?? [])].sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate))
  return (
    <>
      <div className="hr-card">
        <div className="hr-form">
          <Field label="Monthly gross (to split by default)"><input inputMode="decimal" value={gross} onChange={event => setGross(event.target.value)} /></Field>
          <div className="hr-actions"><button className="btn" disabled={!(Number(gross) > 0)} onClick={() => setStructure(defaultStructure(Number(gross), env.settings))}>Apply default split</button></div>
        </div>
        <div className="hr-form">
          <Field label="Basic (monthly)"><input inputMode="decimal" value={structure.basic || ''} onChange={event => set({ basic: Number(event.target.value) || 0 })} /></Field>
          <Field label="HRA (monthly)"><input inputMode="decimal" value={structure.hra || ''} onChange={event => set({ hra: Number(event.target.value) || 0 })} /></Field>
        </div>
        {structure.allowances.map((item, index) => (
          <div className="hr-line" key={index}>
            <input aria-label="Allowance name" value={item.name} onChange={event => set({ allowances: structure.allowances.map((row, at) => (at === index ? { ...row, name: event.target.value } : row)) })} />
            <input aria-label="Allowance amount" inputMode="decimal" value={item.amount || ''} onChange={event => set({ allowances: structure.allowances.map((row, at) => (at === index ? { ...row, amount: Number(event.target.value) || 0 } : row)) })} />
            <button className="ico" aria-label="Remove allowance" onClick={() => set({ allowances: structure.allowances.filter((_, at) => at !== index) })}><Trash2 size={14} /></button>
          </div>
        ))}
        <div className="hr-actions"><button className="btn" onClick={() => set({ allowances: [...structure.allowances, { name: '', amount: 0 }] })}>Add allowance</button></div>
        <div className="hr-checks">
          {(['epf', 'esi', 'pt', 'tds'] as const).map(key => <label className="hr-check" key={key}><input type="checkbox" checked={structure[key]} onChange={event => set({ [key]: event.target.checked })} />{key.toUpperCase()}</label>)}
        </div>
        <p className="hr-muted">Gross {money(structureGross(structure))} per month.</p>
        <div className="hr-form">
          <Field label="Effective from"><input type="date" value={effective} onChange={event => setEffective(event.target.value)} /></Field>
          <Field label="Reason (optional)"><input value={reason} onChange={event => setReason(event.target.value)} /></Field>
          {hasSalary && <Field label="Designation (promotion, optional)"><input list="hr-revision-designations" value={designation} onChange={event => setDesignation(event.target.value)} /><datalist id="hr-revision-designations">{env.settings.designations.map(item => <option key={item} value={item} />)}</datalist></Field>}
          {hasSalary && <Field label="Department (transfer, optional)"><select value={department} onChange={event => setDepartment(event.target.value)}><option value="">None</option>{env.settings.departments.map(item => <option key={item.id} value={item.name}>{item.name}</option>)}</select></Field>}
        </div>
        {error && <Banner tone="bad">{error}</Banner>}
        <div className="hr-actions"><button className="btn pri" onClick={() => void save()}>{hasSalary ? 'Submit revision for approval' : 'Save structure'}</button></div>
      </div>
      <h3 className="hr-h">History</h3>
      {history.length ? <div className="hr-list">{history.map((item, index) => <div className="hr-card hr-row" key={index}><div><b>From {fmtDate(item.effectiveDate)}</b><div className="hr-muted">Gross {money(structureGross(item.structure))}{item.reason ? ` - ${item.reason}` : ''}</div></div></div>)}</div> : <Empty>No changes recorded yet.</Empty>}
    </>
  )
}

const DOC_TYPES = ['PAN', 'Aadhaar', 'Offer letter', 'Education', 'Experience', 'Bank proof', 'Other']

function DocumentsTab({ env, employee }: { env: HrEnv; employee: EmployeeRecord }) {
  const stored = useDocument<Stored>('hr_private', employee.id)
  const [type, setType] = useState(DOC_TYPES[0])
  const [expiry, setExpiry] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const documents = stored.data?.documents ?? []
  const upload = async () => {
    if (!file) return
    if (file.size > 10 * 1024 * 1024) return env.notify('Files must be 10 MB or smaller')
    setBusy(true)
    try {
      const path = `hr/${employee.id}/documents/${Date.now()}-${file.name.replace(/[^\w.-]+/g, '_')}`
      await uploadBytes(ref(storage, path), file)
      await setDoc(doc(db, 'hr_private', employee.id), { documents: arrayUnion({ type, name: file.name, path, ...(expiry ? { expiry } : {}) }) }, { merge: true })
      setFile(null)
      setExpiry('')
      env.notify('Uploaded')
    } catch { env.notify('Could not upload') }
    setBusy(false)
  }
  const [deleting, setDeleting] = useState<{ path: string } | null>(null)
  const remove = async (item: { path: string }) => {
    setDeleting(null)
    try {
      await updateDoc(doc(db, 'hr_private', employee.id), { documents: documents.filter(entry => entry.path !== item.path) })
      await deleteObject(ref(storage, item.path)).catch(() => undefined)
    } catch { env.notify('Could not delete') }
  }
  return (
    <>
      <div className="hr-card">
        <div className="hr-form">
          <Field label="Type"><select value={type} onChange={event => setType(event.target.value)}>{DOC_TYPES.map(item => <option key={item}>{item}</option>)}</select></Field>
          <Field label="Expiry (optional)"><input type="date" value={expiry} onChange={event => setExpiry(event.target.value)} /></Field>
          <Field label="File"><input type="file" onChange={event => setFile(event.target.files?.[0] ?? null)} /></Field>
        </div>
        <div className="hr-actions"><button className="btn pri" disabled={!file || busy} onClick={() => void upload()}>Upload</button></div>
      </div>
      {documents.length ? <div className="hr-list">{documents.map(item => {
        const state = expiryState(item.expiry, todayIst())
        return (
          <div className="hr-card hr-row" key={item.path}>
            <div><b>{item.type}</b><div className="hr-muted">{item.name}{item.expiry ? ` - expires ${fmtDate(item.expiry)}` : ''}</div></div>
            <div className="hr-end">
              {state === 'expired' && <Pill tone="bad">Expired</Pill>}{state === 'soon' && <Pill tone="warn">Expires soon</Pill>}
              <button className="btn" onClick={() => void openStoredFile(item.path)}>Open</button>
              <button className="ico" aria-label="Delete document" onClick={() => setDeleting(item)}><Trash2 size={14} /></button>
            </div>
          </div>
        )
      })}</div> : <Empty>No documents uploaded.</Empty>}
      {deleting && <ConfirmDialog title="Delete document" body="The file is removed from this employee's record and storage. This cannot be undone." confirmLabel="Delete document" destructive onConfirm={() => void remove(deleting)} onCancel={() => setDeleting(null)} />}
    </>
  )
}

function OnboardingTab({ env, employee }: { env: HrEnv; employee: EmployeeRecord }) {
  const items = env.settings.onboardingChecklist
  const done = employee.onboarding ?? {}
  const toggle = async (item: string, value: boolean) => {
    try { await updateDoc(doc(db, 'hr_employees', employee.id), { onboarding: { ...done, [item]: value } }) } catch { env.notify('Could not save') }
  }
  if (!items.length) return <Empty>No onboarding checklist is set up. Add one in HR Settings.</Empty>
  const count = items.filter(item => done[item]).length
  return (
    <div className="hr-card">
      <b>{count} of {items.length} done</b>
      {items.map(item => <label className="hr-check" key={item}><input type="checkbox" checked={Boolean(done[item])} onChange={event => void toggle(item, event.target.checked)} />{item}</label>)}
    </div>
  )
}

function AssetsTab({ env, employee }: { env: HrEnv; employee: EmployeeRecord }) {
  const assets = useCollection<AssetRecord>('hr_assets', [where('empId', '==', employee.id)], employee.id)
  const [name, setName] = useState('')
  const [tag, setTag] = useState('')
  const [deletingAsset, setDeletingAsset] = useState<string | null>(null)
  const [assetError, setAssetError] = useState('')
  const removeAsset = async (id: string) => {
    setAssetError('')
    setDeletingAsset(null)
    try { await deleteDoc(doc(db, 'hr_assets', id)) } catch { setAssetError('Could not delete the asset record') }
  }
  const add = async () => {
    if (!name.trim()) return
    try {
      await addDoc(collection(db, 'hr_assets'), { empId: employee.id, email: (employee.email ?? '').toLowerCase(), name: name.trim(), tag: tag.trim(), issuedOn: todayIst() })
      setName('')
      setTag('')
    } catch { env.notify('Could not save') }
  }
  return (
    <>
      <div className="hr-card">
        <div className="hr-form">
          <Field label="Asset"><input value={name} placeholder="Laptop, phone, SIM…" onChange={event => setName(event.target.value)} /></Field>
          <Field label="Tag or serial (optional)"><input value={tag} onChange={event => setTag(event.target.value)} /></Field>
        </div>
        <div className="hr-actions"><button className="btn pri" disabled={!name.trim()} onClick={() => void add()}>Issue asset</button></div>
      </div>
      {assets.rows.length ? <div className="hr-list">{assets.rows.map(asset => (
        <div className="hr-card hr-row" key={asset.id}>
          <div><b>{asset.name}{asset.tag ? ` (${asset.tag})` : ''}</b><div className="hr-muted">{asset.issuedOn ? `Issued ${fmtDate(asset.issuedOn)}` : ''}{asset.returnedOn ? ` - returned ${fmtDate(asset.returnedOn)}` : ''}</div></div>
          <div className="hr-end">
            {!asset.returnedOn && <button className="btn" onClick={() => void updateDoc(doc(db, 'hr_assets', asset.id), { returnedOn: todayIst() })}>Mark returned</button>}
            <button className="ico" aria-label="Delete asset" onClick={() => setDeletingAsset(asset.id)}><Trash2 size={14} /></button>
          </div>
        </div>
      ))}</div> : <Empty>No assets recorded.</Empty>}
      {assetError && <Banner tone="bad">{assetError}</Banner>}
      {deletingAsset && <ConfirmDialog title="Delete asset record" body="The asset history for this employee loses this entry. This cannot be undone." confirmLabel="Delete record" destructive onConfirm={() => void removeAsset(deletingAsset)} onCancel={() => setDeletingAsset(null)} />}
    </>
  )
}

function LettersTab({ env, employee }: { env: HrEnv; employee: EmployeeRecord }) {
  const letters = useCollection<LetterRecord>('hr_letters', [where('empId', '==', employee.id)], employee.id)
  const [templateId, setTemplateId] = useState(env.settings.letterTemplates[0]?.id ?? '')
  const [email, setEmail] = useState(Boolean(employee.email))
  const [busy, setBusy] = useState(false)
  const issue = async () => {
    setBusy(true)
    const result = await hrIssueLetter({ empId: employee.id, templateId, email: email && Boolean(employee.email) })
    setBusy(false)
    env.notify(result.ok ? 'Letter issued' : result.error)
  }
  if (!env.settings.letterTemplates.length) return <Empty>No letter templates yet. Add them in HR Settings.</Empty>
  return (
    <>
      <div className="hr-card">
        <div className="hr-form">
          <Field label="Template"><select value={templateId} onChange={event => setTemplateId(event.target.value)}>{env.settings.letterTemplates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
          <label className="hr-check"><input type="checkbox" checked={email} disabled={!employee.email} onChange={event => setEmail(event.target.checked)} />Email a copy to {employee.email || 'the employee (no email on file)'}</label>
        </div>
        <div className="hr-actions"><button className="btn pri" disabled={busy || !templateId} onClick={() => void issue()}>Issue letter</button></div>
      </div>
      {letters.rows.length ? <div className="hr-list">{[...letters.rows].sort((a, b) => b.issuedAt - a.issuedAt).map(letter => (
        <div className="hr-card hr-row" key={letter.id}><div><b>{letter.title}</b><div className="hr-muted">{fmtDate(new Date(letter.issuedAt).toISOString())} by {letter.issuedBy}</div></div><button className="btn" onClick={() => void openStoredFile(letter.path)}>Download</button></div>
      ))}</div> : <Empty>No letters issued yet.</Empty>}
    </>
  )
}

export function EmployeeFile({ env, empId, tab, onTab }: { env: HrEnv; empId: string; tab: string; onTab: (tab: FileTab) => void }) {
  const live = useDocument<EmployeeRecord>('hr_employees', empId)
  const all = useEmployees()
  const active = (TABS.some(item => item.id === tab) ? tab : 'job') as FileTab
  if (live.loading) return <SkeletonRows rows={4} label="Loading employee" />
  if (!live.data) return <Empty>This employee was not found.</Empty>
  const employee = { ...live.data, id: empId }
  return (
    <div className="hr-page">
      <div className="hr-row">
        <a className="btn" href="#/hr-employees"><ArrowLeft size={14} />Employees</a>
        <Pill tone={stateTone(employee.status)}>{employee.status}</Pill>
      </div>
      <div><h2 className="hr-title">{employee.name}</h2><span className="hr-muted">{[employee.designation, employee.department, employee.email].filter(Boolean).join(' - ')}</span></div>
      <Tabs tabs={[...TABS]} active={active} onChange={onTab} label="Employee sections" />
      {active === 'job' && <JobTab key={empId + JSON.stringify(live.data)} env={env} employee={employee} employees={all.rows} />}
      {active !== 'job' && !env.isHr && active !== 'onboarding' && <Empty>Restricted. Only HR and admin can see this.</Empty>}
      {env.isHr && active === 'personal' && <PersonalTab env={env} employee={employee} />}
      {env.isHr && active === 'salary' && <SalaryTab env={env} employee={employee} />}
      {env.isHr && active === 'documents' && <DocumentsTab env={env} employee={employee} />}
      {active === 'onboarding' && <OnboardingTab env={env} employee={employee} />}
      {env.isHr && active === 'assets' && <AssetsTab env={env} employee={employee} />}
      {env.isHr && active === 'letters' && <LettersTab env={env} employee={employee} />}
    </div>
  )
}

