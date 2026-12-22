import { useEffect, useState, type FormEvent } from 'react'
import { onAuthStateChanged, signOut as firebaseSignOut } from 'firebase/auth'
import { securitySettings } from '../../functions/src/security/securitySettingsLib'
import { ChangePassword } from '../auth/Login'
import { useSession } from '../auth/session'
import { noteSignOut } from '../auth/signOutReason'
import { fmtDate, inrExact } from '../data/util'
import { auth } from '../firebase'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList } from '../ui/DataList'
import { Field } from '../ui/Field'
import { LoadError } from '../ui/LoadError'
import { Panel } from '../ui/Panel'
import { Select } from '../ui/Select'
import { SkeletonRows } from '../ui/Skeleton'
import { Tabs } from '../ui/Tabs'
import { TopBar } from '../ui/TopBar'
import { changePartnerPassword, loadPartnerData, PARTNER_MIN_PASSWORD, registerCustomer, rupeesToPaise, submitClaim, type AgencyContract, type ClaimInput, type PartnerPortalData, type RegisterInput } from './partnerClient'
import './portal.css'

type TabId = 'registrations' | 'visits' | 'commissions' | 'register' | 'contracts' | 'targets' | 'claims' | 'claim'
const CHANNEL_TABS: { id: TabId; label: string }[] = [{ id: 'registrations', label: 'Customers' }, { id: 'visits', label: 'Visits' }, { id: 'commissions', label: 'Commissions' }, { id: 'register', label: 'Register' }]
const AGENCY_TABS: { id: TabId; label: string }[] = [{ id: 'contracts', label: 'Contracts' }, { id: 'targets', label: 'Targets' }, { id: 'claims', label: 'Claims' }, { id: 'claim', label: 'New claim' }]
const paise = (value: unknown) => inrExact((Number(value) || 0) / 100)
const day = (value: string | undefined) => (value ? fmtDate(value) : '—')
const words = (value: string) => (value ? value.charAt(0).toUpperCase() + value.slice(1).replace(/-/g, ' ') : '—')

function Registrations({ data }: { data: PartnerPortalData }) {
  return <DataList label="Your customers" rows={data.registrations ?? []} rowKey={row => row.id} empty={{ message: 'You have not registered any customers yet.' }}
    columns={[
      { key: 'customer', header: 'Customer', render: row => row.customerName },
      { key: 'status', header: 'Status', render: row => <Badge tone={row.status === 'registered' ? 'good' : 'mute'}>{row.status === 'registered' ? 'Registered' : 'Already registered'}</Badge> },
      { key: 'stage', header: 'Stage', render: row => row.stage || '—' },
      { key: 'phone', header: 'Phone', render: row => row.phone },
      { key: 'project', header: 'Project', render: row => row.project || '—' },
      { key: 'submittedAt', header: 'Submitted', render: row => day(row.submittedAt) },
      { key: 'protectedUntil', header: 'Protected until', render: row => day(row.protectedUntil) },
    ]} />
}

function Visits({ data }: { data: PartnerPortalData }) {
  const visits = data.visits ?? []
  return <DataList label="Site visits" rows={visits} rowKey={row => String(visits.indexOf(row))} empty={{ message: 'No site visits for your customers yet.' }}
    columns={[
      { key: 'customer', header: 'Customer', render: row => row.customerName },
      { key: 'when', header: 'Date', render: row => day(row.when) },
      { key: 'status', header: 'Status', render: row => row.status || '—' },
    ]} />
}

function Commissions({ data }: { data: PartnerPortalData }) {
  return <DataList label="Your commissions" rows={data.commissions ?? []} rowKey={row => row.id} empty={{ message: 'No commission yet.' }}
    columns={[
      { key: 'customer', header: 'Customer', render: row => row.customerName || '—' },
      { key: 'amount', header: 'Amount', render: row => paise(row.amountPaise) },
      { key: 'kind', header: 'Type', render: row => words(row.kind) },
      { key: 'status', header: 'Status', render: row => <>{words(row.status)}{row.disputed && <> <Badge tone="warn">Disputed</Badge></>}</> },
      { key: 'accruedOn', header: 'Earned', render: row => day(row.accruedOn) },
      { key: 'paidOn', header: 'Paid', render: row => day(row.paidOn) },
    ]} />
}

// The login was disabled or reset, or the partner closed: the server refuses every call, so leave.
const leaveRemoved = () => { noteSignOut('remote'); void firebaseSignOut(auth) }

function RegisterForm({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState<RegisterInput>({ name: '', phone: '', email: '', project: '' })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ tone: 'good' | 'warn' | 'bad'; text: string } | null>(null)
  const set = (change: Partial<RegisterInput>) => setForm({ ...form, ...change })
  const send = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setMessage(null)
    const result = await registerCustomer(form)
    setBusy(false)
    if (!result.ok) return result.code === 'functions/unauthenticated' ? leaveRemoved() : setMessage({ tone: 'bad', text: result.error })
    const { status, registeredOn, protectedUntil } = result.data
    // A duplicate says only that it is registered, and since when.
    setMessage(status === 'registered'
      ? { tone: 'good', text: `Registered on ${day(registeredOn)}.${protectedUntil ? ` Protected until ${day(protectedUntil)}.` : ''}` }
      : { tone: 'warn', text: `Already registered on ${day(registeredOn)}.` })
    setForm({ name: '', phone: '', email: '', project: '' })
    onDone()
  }
  return (
    <Panel title="Register a customer">
      <form className="portal-form" onSubmit={send}>
        <Field label="Customer name" required><input value={form.name} maxLength={120} autoComplete="off" onChange={event => set({ name: event.target.value })} /></Field>
        <Field label="Phone" required><input type="tel" value={form.phone} maxLength={30} autoComplete="off" onChange={event => set({ phone: event.target.value })} /></Field>
        <Field label="Email"><input type="email" value={form.email} maxLength={120} autoComplete="off" onChange={event => set({ email: event.target.value })} /></Field>
        <Field label="Project"><input value={form.project} maxLength={120} onChange={event => set({ project: event.target.value })} /></Field>
        {message && <Banner tone={message.tone}>{message.text}</Banner>}
        <div className="portal-actions"><Button type="submit" variant="primary" busy={busy} busyLabel="Sending…" disabled={!form.name.trim() || !form.phone.trim()}>Register</Button></div>
      </form>
    </Panel>
  )
}

function Contracts({ data }: { data: PartnerPortalData }) {
  return <DataList label="Your contracts" rows={data.contracts ?? []} rowKey={row => row.id} empty={{ message: 'No contracts yet.' }}
    columns={[
      { key: 'title', header: 'Contract', render: row => row.title },
      { key: 'status', header: 'Status', render: row => words(row.status) },
      { key: 'from', header: 'From', render: row => day(row.from) },
      { key: 'to', header: 'To', render: row => day(row.to) },
      { key: 'amount', header: 'Value', render: row => paise(row.amountPaise) },
      { key: 'terms', header: 'Terms', render: row => row.terms || '—' },
    ]} />
}

function Targets({ data }: { data: PartnerPortalData }) {
  return <DataList label="Your targets" rows={[...(data.targets ?? [])].sort((a, b) => b.month.localeCompare(a.month))} rowKey={row => row.month} empty={{ message: 'No targets set yet.' }}
    columns={[
      { key: 'month', header: 'Month', render: row => row.month },
      { key: 'leads', header: 'Leads', render: row => row.leads },
      { key: 'visits', header: 'Visits', render: row => row.visits },
      { key: 'bookings', header: 'Bookings', render: row => row.bookings },
    ]} />
}

function Claims({ data }: { data: PartnerPortalData }) {
  return <DataList label="Your claims" rows={data.claims ?? []} rowKey={row => row.id} empty={{ message: 'You have not sent any invoices or claims.' }}
    columns={[
      { key: 'invoiceNo', header: 'Number', render: row => row.invoiceNo },
      { key: 'status', header: 'Status', render: row => <>{words(row.status)}{row.reason && `: ${row.reason}`}</> },
      { key: 'amount', header: 'Amount', render: row => paise(row.amountPaise) },
      { key: 'date', header: 'Date', render: row => day(row.invoiceDate) },
      { key: 'kind', header: 'Type', render: row => words(row.kind) },
      { key: 'paid', header: 'Paid', render: row => (row.billStatus ? `${paise(row.paidPaise)} (${words(row.billStatus)})` : '—') },
    ]} />
}

const EMPTY_CLAIM = { kind: 'invoice' as ClaimInput['kind'], invoiceNo: '', invoiceDate: '', amount: '', contractId: '', description: '' }

function ClaimForm({ contracts, onDone }: { contracts: AgencyContract[]; onDone: () => void }) {
  const [form, setForm] = useState(EMPTY_CLAIM)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null)
  const set = (change: Partial<typeof EMPTY_CLAIM>) => setForm({ ...form, ...change })
  const amountPaise = rupeesToPaise(form.amount)
  const send = async (event: FormEvent) => {
    event.preventDefault()
    if (amountPaise === null) return
    setBusy(true)
    setMessage(null)
    const { kind, invoiceNo, invoiceDate, contractId, description } = form
    const result = await submitClaim({ kind, invoiceNo, invoiceDate, contractId, description, amountPaise })
    setBusy(false)
    if (!result.ok) return result.code === 'functions/unauthenticated' ? leaveRemoved() : setMessage({ tone: 'bad', text: result.error })
    setMessage({ tone: 'good', text: 'Sent. You can follow it under Claims.' })
    setForm(EMPTY_CLAIM)
    onDone()
  }
  return (
    <Panel title="Submit an invoice or claim">
      <form className="portal-form" onSubmit={send}>
        <Select label="Type" value={form.kind} onChange={value => set({ kind: value as ClaimInput['kind'] })} options={[{ value: 'invoice', label: 'Invoice' }, { value: 'claim', label: 'Claim' }]} />
        <Field label="Number" required><input value={form.invoiceNo} maxLength={40} onChange={event => set({ invoiceNo: event.target.value })} /></Field>
        <Field label="Date" required><input type="date" value={form.invoiceDate} onChange={event => set({ invoiceDate: event.target.value })} /></Field>
        <Field label="Amount (₹)" required error={form.amount && amountPaise === null ? 'Enter an amount above zero, at most two decimals' : undefined}><input inputMode="decimal" value={form.amount} onChange={event => set({ amount: event.target.value })} /></Field>
        {contracts.length > 0 && <Select label="Contract" value={form.contractId} onChange={value => set({ contractId: value })} options={[{ value: '', label: 'None' }, ...contracts.map(contract => ({ value: contract.id, label: contract.title }))]} />}
        <Field label="Description"><textarea rows={3} maxLength={500} value={form.description} onChange={event => set({ description: event.target.value })} /></Field>
        {message && <Banner tone={message.tone}>{message.text}</Banner>}
        <div className="portal-actions"><Button type="submit" variant="primary" busy={busy} busyLabel="Sending…" disabled={!form.invoiceNo.trim() || !form.invoiceDate || amountPaise === null}>Submit</Button></div>
      </form>
    </Panel>
  )
}

export function PartnerTab({ tab, data, onChanged }: { tab: TabId; data: PartnerPortalData; onChanged: () => void }) {
  if (tab === 'registrations') return <Registrations data={data} />
  if (tab === 'visits') return <Visits data={data} />
  if (tab === 'commissions') return <Commissions data={data} />
  if (tab === 'register') return <RegisterForm onDone={onChanged} />
  if (tab === 'contracts') return <Contracts data={data} />
  if (tab === 'targets') return <Targets data={data} />
  if (tab === 'claims') return <Claims data={data} />
  return <ClaimForm contracts={(data.contracts ?? []).filter(contract => contract.status === 'active')} onDone={onChanged} />
}

type HomeProps = { onLimits: (security: unknown) => void; onSignOut: () => void; onMustChange: () => void }

function Home({ onLimits, onSignOut, onMustChange }: HomeProps) {
  const [data, setData] = useState<PartnerPortalData | null>(null)
  const [failed, setFailed] = useState<{ message: string } | null>(null)
  const [chosen, setChosen] = useState<TabId | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let current = true
    void loadPartnerData().then(result => {
      if (!current) return
      if (result.ok) { onLimits(result.data.security); setData(result.data); setFailed(null); return }
      if (result.code === 'functions/unauthenticated') return leaveRemoved()
      if (result.error === 'Change your password first') return onMustChange()
      setFailed({ message: result.error })
    })
    return () => { current = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt])
  const reload = () => setAttempt(value => value + 1)
  const tabs = data?.partner.kind === 'agency' ? AGENCY_TABS : CHANNEL_TABS
  const tab = chosen ?? tabs[0].id
  return (
    <main className="portal">
      {/* The name is cut short on a narrow screen; hovering or holding gives it in full. */}
      <div title={data?.partner.name}><TopBar title={data?.partner.name ?? 'Partner portal'}><Button size="sm" onClick={onSignOut}>Sign out</Button></TopBar></div>
      {failed && <LoadError message={failed.message} onRetry={reload} />}
      {!data ? !failed && <SkeletonRows /> : (
        <>
          <Tabs label="Portal sections" tabs={tabs} active={tab} onChange={setChosen} />
          <PartnerTab tab={tab} data={data} onChanged={reload} />
        </>
      )}
    </main>
  )
}

// Partner tokens get this and nothing else: no staff navigation, listener or device session is ever started here.
export function PartnerApp() {
  const [account, setAccount] = useState<{ uid: string; mustChange: boolean } | null>(null)
  const [error, setError] = useState('')
  const [limits] = useState(() => ({ current: securitySettings(undefined) }))
  useEffect(() => {
    let latest: unknown
    return onAuthStateChanged(auth, user => {
      latest = user
      setError('')
      if (!user) return setAccount(null)
      setAccount(current => (current?.uid === user.uid ? current : null))
      const known = (mustChange: boolean) => { if (latest === user) setAccount({ uid: user.uid, mustChange }) }
      void user.getIdTokenResult().then(token => known(token.claims.mustChangePassword === true), () => known(false))
    })
  }, [])
  const mustChange = account?.mustChange ?? null
  const setMustChange = (mustChange: boolean) => setAccount(current => current && { ...current, mustChange })
  const signOut = () => void firebaseSignOut(auth)
  useSession(mustChange !== null, () => limits.current, signOut, true)
  if (!account) return null
  const change = async (password: string) => {
    setError('')
    const result = await changePartnerPassword(password)
    if (result.ok) { setMustChange(result.mustChange); return true }
    setError(result.error)
    if (result.signOut) signOut()
    return false
  }
  // Keyed by account, so nothing of the one before stays on screen. In an array: the test renderer reads keys only there.
  return [mustChange
    ? <ChangePassword key={account.uid} minLength={PARTNER_MIN_PASSWORD} error={error} onChange={change} onSignOut={signOut} />
    : <Home key={account.uid} onLimits={security => { limits.current = securitySettings(security) }} onSignOut={signOut} onMustChange={() => setMustChange(true)} />]
}
