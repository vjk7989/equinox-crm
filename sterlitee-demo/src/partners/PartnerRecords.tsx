// Portal logins for every partner; contracts, targets, people, claims and termination for agencies.
import { useCallback, useEffect, useRef, useState } from 'react'
import { percentToBp } from '../pages/crmSettings/financeSettingsForm'
import { useCrmSettings } from '../crm/crmSettings'
import { maskName, maskPhone, usePhoneMasked } from '../crm/mask'
import { fmtDate, fmtDT, inrExact } from '../data/util'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList } from '../ui/DataList'
import { ConfirmDialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { LoadError } from '../ui/LoadError'
import { Panel } from '../ui/Panel'
import { SkeletonRows } from '../ui/Skeleton'
import { FormDialog, useCall } from './PartnerDialogs'
import {
  billClaim, createLogin, partnerRecords, rejectClaim, resetLogin, saveContract, saveStaff, saveTarget, setLoginActive, terminateAgency,
  type Claim, type Contract, type Partner, type PartnerLogin, type PartnerRecordsData, type StaffPerson,
} from './partnersClient'

const TEMP_PASSWORD_HINT = 'At least 12 characters. The person must change it at first sign-in.'
const paise = (value: number) => inrExact((Number(value) || 0) / 100)
const day = (value: string | undefined) => (value ? fmtDate(value) : '–')
const toPaise = (text: string) => (/^\d{1,10}(\.\d{1,2})?$/.test(text.trim()) ? Math.round(Number(text) * 100) : null)

type DialogProps = { partnerId: string; onClose: () => void; onDone: (message: string) => void }

function LoginDialog({ partnerId, onClose, onDone }: DialogProps) {
  const [form, setForm] = useState({ name: '', username: '', tempPassword: '' })
  const { busy, error, run } = useCall(() => onDone('Login created. Give the username and temporary password to the person.'))
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change })
  return (
    <FormDialog title="Add portal login" save="Create login" busy={busy} error={error} disabled={!form.name.trim() || !form.username.trim() || form.tempPassword.length < 12}
      onClose={onClose} onSave={() => void run(() => createLogin({ partnerId, ...form }))}>
      <Field label="Person's name" required><input value={form.name} maxLength={120} onChange={event => set({ name: event.target.value })} /></Field>
      <Field label="Username" required hint="3-30 characters: a-z, 0-9, dot, dash or underscore"><input value={form.username} autoCapitalize="none" autoComplete="off" onChange={event => set({ username: event.target.value })} /></Field>
      <Field label="Temporary password" required hint={TEMP_PASSWORD_HINT}><input type="password" autoComplete="new-password" value={form.tempPassword} onChange={event => set({ tempPassword: event.target.value })} /></Field>
    </FormDialog>
  )
}

function ResetDialog({ login, onClose, onDone }: { login: PartnerLogin; onClose: () => void; onDone: (message: string) => void }) {
  const [password, setPassword] = useState('')
  const { busy, error, run } = useCall(() => onDone('Password reset. Open sessions are closed.'))
  return (
    <FormDialog title={`Reset password for ${login.username}`} save="Reset password" busy={busy} error={error} disabled={password.length < 12} onClose={onClose} onSave={() => void run(() => resetLogin(login.uid, password))}>
      <Field label="Temporary password" required hint={TEMP_PASSWORD_HINT}><input type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} /></Field>
    </FormDialog>
  )
}

function ContractDialog({ partnerId, contract, onClose, onDone }: DialogProps & { contract?: Contract }) {
  const [form, setForm] = useState({ title: contract?.title ?? '', from: contract?.from ?? '', to: contract?.to ?? '', amount: contract ? String(contract.amountPaise / 100) : '', terms: contract?.terms ?? '', status: contract?.status === 'ended' ? 'ended' : 'active' })
  const { busy, error, run } = useCall(() => onDone('Contract saved'))
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change })
  const amountPaise = form.amount.trim() ? toPaise(form.amount) : 0
  return (
    <FormDialog title={contract ? 'Edit contract' : 'Add contract'} save="Save" busy={busy} error={error} disabled={!form.title.trim() || !form.from || amountPaise === null} onClose={onClose}
      onSave={() => void run(() => saveContract({ partnerId, id: contract?.id, title: form.title, from: form.from, to: form.to, amountPaise: amountPaise ?? 0, terms: form.terms, status: form.status }))}>
      <Field label="Title" required><input value={form.title} maxLength={120} onChange={event => set({ title: event.target.value })} /></Field>
      <Field label="Starts" required><input type="date" value={form.from} onChange={event => set({ from: event.target.value })} /></Field>
      <Field label="Ends"><input type="date" value={form.to} onChange={event => set({ to: event.target.value })} /></Field>
      <Field label="Value (₹)" error={amountPaise === null ? 'Enter an amount, at most two decimals' : undefined}><input inputMode="decimal" value={form.amount} onChange={event => set({ amount: event.target.value })} /></Field>
      <Field label="Terms"><textarea rows={3} maxLength={2000} value={form.terms} onChange={event => set({ terms: event.target.value })} /></Field>
      <Field label="Status"><select value={form.status} onChange={event => set({ status: event.target.value })}><option value="active">Active</option><option value="ended">Ended</option></select></Field>
    </FormDialog>
  )
}

function TargetDialog({ partnerId, onClose, onDone }: DialogProps) {
  const [form, setForm] = useState({ month: '', leads: '', visits: '', bookings: '' })
  const { busy, error, run } = useCall(() => onDone('Target saved'))
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change })
  const whole = (text: string) => /^\d{1,7}$/.test(text.trim())
  return (
    <FormDialog title="Set monthly target" save="Save target" busy={busy} error={error} disabled={!form.month || ![form.leads, form.visits, form.bookings].every(whole)} onClose={onClose}
      onSave={() => void run(() => saveTarget({ partnerId, month: form.month, leads: Number(form.leads), visits: Number(form.visits), bookings: Number(form.bookings) }))}>
      <Field label="Month" required hint="Saving a month again replaces it"><input type="month" value={form.month} onChange={event => set({ month: event.target.value })} /></Field>
      <Field label="Leads" required><input inputMode="numeric" value={form.leads} onChange={event => set({ leads: event.target.value })} /></Field>
      <Field label="Visits" required><input inputMode="numeric" value={form.visits} onChange={event => set({ visits: event.target.value })} /></Field>
      <Field label="Bookings" required><input inputMode="numeric" value={form.bookings} onChange={event => set({ bookings: event.target.value })} /></Field>
    </FormDialog>
  )
}

const NO_PERSON: StaffPerson = { name: '', role: '', phone: '', email: '' }
const PERSON_FIELDS: [keyof StaffPerson, string][] = [['name', 'Name'], ['role', 'Role'], ['phone', 'Phone'], ['email', 'Email']]

function StaffDialog({ partnerId, staff, onClose, onDone }: DialogProps & { staff: StaffPerson[] }) {
  const [people, setPeople] = useState(staff)
  const masked = usePhoneMasked()
  // A saved number stays read only behind the mask, so the mask can never be saved over it.
  const hidden = (key: keyof StaffPerson, value: string) => masked && key === 'phone' && value !== '' && staff.some(saved => saved.phone === value)
  const { busy, error, run } = useCall(() => onDone('People saved'))
  return (
    <FormDialog title="Agency people" save="Save people" busy={busy} error={error} disabled={people.some(person => !person.name.trim())} onClose={onClose} onSave={() => void run(() => saveStaff(partnerId, people))}>
      {people.map((person, index) => (
        <Panel key={index} title={`Person ${index + 1}`} actions={<Button size="sm" onClick={() => setPeople(people.filter((_, at) => at !== index))}>Remove</Button>}>
          {PERSON_FIELDS.map(([key, label]) => <Field key={key} label={label} required={key === 'name'}><input value={hidden(key, person[key]) ? maskPhone(person[key]) : person[key]} readOnly={hidden(key, person[key])} onChange={event => setPeople(people.map((item, at) => (at === index ? { ...item, [key]: event.target.value } : item)))} /></Field>)}
        </Panel>
      ))}
      <Button disabled={people.length >= 100} onClick={() => setPeople([...people, NO_PERSON])}>Add person</Button>
    </FormDialog>
  )
}

function ReasonForm({ title, save, label, warning, call, onClose, onDone, done }: { title: string; save: string; label: string; warning?: string; call: (reason: string) => ReturnType<typeof rejectClaim>; onClose: () => void; onDone: (message: string) => void; done: string }) {
  const [reason, setReason] = useState('')
  const { busy, error, run } = useCall(() => onDone(done))
  return (
    <FormDialog title={title} save={save} busy={busy} error={error} disabled={!reason.trim()} onClose={onClose} onSave={() => void run(() => call(reason.trim()))}>
      {warning && <Banner tone="bad">{warning}</Banner>}
      <Field label={label} required><textarea rows={3} maxLength={300} value={reason} onChange={event => setReason(event.target.value)} /></Field>
    </FormDialog>
  )
}

function BillClaimDialog({ claim, onClose, onDone }: { claim: Claim; onClose: () => void; onDone: (message: string) => void }) {
  const settings = useCrmSettings()
  const [form, setForm] = useState({ projectId: '', departmentId: '', headId: '', gstPercent: '', tdsSection: '' })
  // A ref: the call below was started by the render from before the answer.
  const made = useRef('')
  const { busy, error, run } = useCall(() => onDone(made.current))
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change })
  const gstRateBp = form.gstPercent.trim() ? percentToBp(form.gstPercent) : 0
  const active = (items: { id: string; label: string; active: boolean }[]) => items.filter(item => item.active)
  const projects = active(settings.lists.projects).filter(project => settings.projectMeta[project.id]?.archived !== true)
  const pick = (label: string, key: 'projectId' | 'departmentId' | 'headId', items: { id: string; label: string }[]) => (
    <Field label={label} required><select value={form[key]} onChange={event => set({ [key]: event.target.value })}><option value="">Choose…</option>{items.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></Field>
  )
  const create = async () => {
    const result = await billClaim({ id: claim.id, projectId: form.projectId, departmentId: form.departmentId, headId: form.headId, gstRateBp: gstRateBp ?? 0, ...(form.tdsSection ? { tdsSection: form.tdsSection } : {}) })
    if (result.ok) {
      const { number, billStatus, holdReason, warning } = result.data
      const note = holdReason ? ` It is on hold and cannot be paid: ${holdReason}.` : warning ? ` Check it: ${warning}.` : ''
      made.current = `Bill ${number} recorded.${billStatus === 'pending-approval' ? ' It is over budget and waits for approval.' : ''}${note}`
    }
    return result
  }
  return (
    <FormDialog title={`Create bill for ${claim.invoiceNo}`} save="Create bill" busy={busy} error={error} disabled={!form.projectId || !form.departmentId || !form.headId || gstRateBp === null} onClose={onClose} onSave={() => void run(create)}>
      <p>{paise(claim.amountPaise)} dated {day(claim.invoiceDate)}, before GST.</p>
      {pick('Project', 'projectId', projects)}
      {pick('Department', 'departmentId', active(settings.lists.departments))}
      {pick('Expense head', 'headId', active(settings.lists.expenseHeads))}
      <Field label="GST (%)" error={gstRateBp === null ? 'Enter a percentage' : undefined}><input inputMode="decimal" value={form.gstPercent} onChange={event => set({ gstPercent: event.target.value })} /></Field>
      <Field label="TDS section"><select value={form.tdsSection} onChange={event => set({ tdsSection: event.target.value })}><option value="">The vendor’s usual one</option>{settings.finance.tax.tdsSections.filter(section => section.active).map(section => <option key={section.id} value={section.id}>{section.label}</option>)}</select></Field>
    </FormDialog>
  )
}

type Open =
  | { type: 'login' } | { type: 'reset'; login: PartnerLogin } | { type: 'toggle'; login: PartnerLogin }
  | { type: 'contract'; contract?: Contract } | { type: 'target' } | { type: 'staff' }
  | { type: 'reject'; claim: Claim } | { type: 'bill'; claim: Claim } | { type: 'terminate' }

export function PartnerRecords({ partner, notify }: { partner: Partner; notify: (message: string) => void }) {
  const [data, setData] = useState<PartnerRecordsData | null>(null)
  const [failed, setFailed] = useState<{ message: string } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [open, setOpen] = useState<Open | null>(null)
  const [toggling, setToggling] = useState(false)
  const masked = usePhoneMasked()
  useEffect(() => {
    let current = true
    void partnerRecords(partner.id).then(result => {
      if (!current) return
      if (result.ok) { setData(result.data); setFailed(null) } else setFailed({ message: `Couldn't load logins and agency records. ${result.error}` })
    })
    return () => { current = false }
  }, [partner.id, attempt])
  const reload = useCallback(() => setAttempt(count => count + 1), [])
  const close = () => setOpen(null)
  const done = (message: string) => { close(); notify(message); reload() }

  if (failed) return <LoadError message={failed.message} onRetry={reload} />
  if (!data) return <SkeletonRows />

  const agency = partner.kind === 'agency'
  const live = !partner.archived && partner.status === 'active'
  const editable = !partner.archived
  const toggle = async (login: PartnerLogin) => {
    setToggling(true)
    const result = await setLoginActive(login.uid, !login.active)
    setToggling(false)
    close()
    notify(result.ok ? (login.active ? 'Login disabled' : 'Login enabled') : result.error)
    reload()
  }
  return (
    <>
      <Panel title="Portal logins" actions={live && <Button size="sm" onClick={() => setOpen({ type: 'login' })}>Add login</Button>}>
        <DataList label="Portal logins" rows={data.logins} rowKey={login => login.uid} empty={{ message: 'Nobody can sign in for this partner yet.' }}
          columns={[
            { key: 'name', header: 'Name', render: login => login.name },
            { key: 'username', header: 'Username', render: login => login.username },
            { key: 'active', header: 'Access', render: login => <Badge tone={login.active ? 'good' : 'mute'}>{login.active ? 'On' : 'Off'}</Badge> },
            { key: 'actions', header: '', render: login => <><Button size="sm" onClick={() => setOpen({ type: 'reset', login })}>Reset password</Button> <Button size="sm" disabled={!login.active && !live} onClick={() => setOpen({ type: 'toggle', login })}>{login.active ? 'Disable' : 'Enable'}</Button></> },
          ]} />
      </Panel>
      {agency && <>
        <Panel title="Contracts" actions={editable && <Button size="sm" onClick={() => setOpen({ type: 'contract' })}>Add contract</Button>}>
          <DataList label="Contracts" rows={data.contracts} rowKey={contract => contract.id} empty={{ message: 'No contracts recorded.' }}
            columns={[
              { key: 'title', header: 'Contract', render: contract => contract.title },
              { key: 'period', header: 'Period', render: contract => `${day(contract.from)} to ${day(contract.to)}` },
              { key: 'amount', header: 'Value', render: contract => paise(contract.amountPaise) },
              { key: 'status', header: 'Status', render: contract => contract.status },
              { key: 'actions', header: '', render: contract => editable && <Button size="sm" onClick={() => setOpen({ type: 'contract', contract })}>Edit</Button> },
            ]} />
        </Panel>
        <Panel title="Targets" actions={editable && <Button size="sm" onClick={() => setOpen({ type: 'target' })}>Set target</Button>}>
          <DataList label="Targets" rows={data.targets} rowKey={target => target.month} empty={{ message: 'No targets set.' }}
            columns={[
              { key: 'month', header: 'Month', render: target => target.month },
              { key: 'leads', header: 'Leads', render: target => target.leads },
              { key: 'visits', header: 'Visits', render: target => target.visits },
              { key: 'bookings', header: 'Bookings', render: target => target.bookings },
            ]} />
        </Panel>
        <Panel title="People" actions={editable && <Button size="sm" onClick={() => setOpen({ type: 'staff' })}>Edit people</Button>}>
          <DataList label="Agency people" rows={partner.staff ?? []} rowKey={person => `${person.name}|${person.phone}|${person.email}`} empty={{ message: 'No people recorded.' }}
            columns={PERSON_FIELDS.map(([key, label]) => ({ key, header: label, render: (person: StaffPerson) => (key === 'phone' && masked ? maskPhone(person[key]) : maskName(masked, person[key])) || '–' }))} />
        </Panel>
        <Panel title="Invoices and claims">
          <DataList label="Invoices and claims" rows={data.claims} rowKey={claim => claim.id} empty={{ message: 'Nothing has been sent.' }}
            columns={[
              { key: 'invoiceNo', header: 'Number', render: claim => claim.invoiceNo },
              { key: 'amount', header: 'Amount', render: claim => paise(claim.amountPaise) },
              { key: 'date', header: 'Date', render: claim => day(claim.invoiceDate) },
              { key: 'status', header: 'Status', render: claim => <>{claim.status}{claim.billStatus && ` (bill ${claim.billStatus})`}{claim.reason && `: ${claim.reason}`}{claim.staffNote && <> <Badge tone="warn">{claim.staffNote}</Badge></>}</> },
              { key: 'actions', header: '', render: claim => <>
                {(claim.status === 'submitted' || claim.status === 'billing' || claim.billStatus === 'cancelled' || claim.billStatus === 'rejected') && <Button size="sm" onClick={() => setOpen({ type: 'bill', claim })}>Create bill</Button>}
                {claim.status === 'submitted' && <> <Button size="sm" onClick={() => setOpen({ type: 'reject', claim })}>Reject</Button></>}
              </> },
            ]} />
        </Panel>
        {editable && <Button variant="danger" onClick={() => setOpen({ type: 'terminate' })}>Terminate agency</Button>}
      </>}
      {data.accessLog && (
        <Panel title="Portal access log">
          <DataList label="Portal access log" rows={data.accessLog} rowKey={entry => `${entry.at}|${entry.username}|${entry.action}`} empty={{ message: 'Nobody has used the portal.' }}
            columns={[
              { key: 'at', header: 'When', render: entry => fmtDT(entry.at) },
              { key: 'username', header: 'Who', render: entry => entry.username },
              { key: 'action', header: 'What', render: entry => entry.action },
            ]} />
        </Panel>
      )}
      {open?.type === 'login' && <LoginDialog partnerId={partner.id} onClose={close} onDone={done} />}
      {open?.type === 'reset' && <ResetDialog login={open.login} onClose={close} onDone={done} />}
      {open?.type === 'toggle' && <ConfirmDialog title={open.login.active ? `Disable ${open.login.username}?` : `Enable ${open.login.username}?`} body={open.login.active ? 'The person is signed out at once and cannot sign in.' : 'The person can sign in again.'}
        confirmLabel={open.login.active ? 'Disable login' : 'Enable login'} destructive={open.login.active} busy={toggling} onConfirm={() => void toggle(open.login)} onCancel={close} />}
      {open?.type === 'contract' && <ContractDialog partnerId={partner.id} contract={open.contract} onClose={close} onDone={done} />}
      {open?.type === 'target' && <TargetDialog partnerId={partner.id} onClose={close} onDone={done} />}
      {open?.type === 'staff' && <StaffDialog partnerId={partner.id} staff={partner.staff ?? []} onClose={close} onDone={done} />}
      {open?.type === 'reject' && <ReasonForm title={`Reject ${open.claim.invoiceNo}?`} save="Reject claim" label="Reason (the agency sees it)" done="Claim rejected" call={reason => rejectClaim(open.claim.id, reason)} onClose={close} onDone={done} />}
      {open?.type === 'bill' && <BillClaimDialog claim={open.claim} onClose={close} onDone={done} />}
      {open?.type === 'terminate' && <ReasonForm title={`Terminate ${partner.name}?`} save="Terminate agency" label="Reason" done="Agency terminated" warning="All its contracts end and every one of its logins is closed at once. The agency is archived. Claims already sent can still be settled." call={reason => terminateAgency(partner.id, reason)} onClose={close} onDone={done} />}
    </>
  )
}
