import { useEffect, useState, type FormEvent } from 'react'
import { fmtDate, inrExact } from '../data/util'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList } from '../ui/DataList'
import { EmptyState } from '../ui/EmptyState'
import { Field } from '../ui/Field'
import { LoadError } from '../ui/LoadError'
import { Panel } from '../ui/Panel'
import { Select } from '../ui/Select'
import { SkeletonRows } from '../ui/Skeleton'
import { StatTile } from '../ui/StatTile'
import { Tabs } from '../ui/Tabs'
import { TopBar } from '../ui/TopBar'
import { advanceHeldPaise, documentUrl, loadPortalData, loadServiceCategories, raiseServiceRequest, respondToQuote, scheduleSummary, usePortalAuth, visibleReceipts, type PortalData, type ServiceCategory } from './portalClient'
import './portal.css'

type Row = Record<string, any> & { id: string }
type TabId = 'bookings' | 'payments' | 'receipts' | 'documents' | 'service'
const TABS: { id: TabId; label: string }[] = [{ id: 'bookings', label: 'Bookings' }, { id: 'payments', label: 'Payments' }, { id: 'receipts', label: 'Receipts' }, { id: 'documents', label: 'Documents' }, { id: 'service', label: 'Service' }]
const paise = (value: unknown) => inrExact((Number(value) || 0) / 100)

function SignIn({ auth }: { auth: ReturnType<typeof usePortalAuth> }) {
  const [email, setEmail] = useState(auth.storedEmail)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async (work: () => Promise<unknown>) => { setBusy(true); await work(); setBusy(false) }
  const submit = (event: FormEvent) => { event.preventDefault(); void run(() => auth.linkPending ? auth.finishLink(email) : auth.signIn(email, password)) }
  return (
    <main className="portal portal-narrow">
      <TopBar title="Customer portal" />
      <Panel title="Sign in">
        <form className="portal-form" onSubmit={submit}>
          <Field label="Email" required><input type="email" autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} /></Field>
          {!auth.linkPending && <Field label="Password" required><input type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} /></Field>}
          {auth.error && <Banner tone="bad">{auth.error}</Banner>}
          {auth.linkSent && <Banner tone="good">A sign-in link has been sent to {email}. Open it on this device.</Banner>}
          <div className="portal-actions">
            <Button type="submit" variant="primary" busy={busy} busyLabel="Signing in…" disabled={!email.trim() || (!auth.linkPending && !password)}>{auth.linkPending ? 'Finish sign-in' : 'Sign in'}</Button>
            {!auth.linkPending && <Button disabled={busy || !email.trim()} onClick={() => void run(() => auth.sendLink(email))}>Email me a sign-in link</Button>}
          </div>
        </form>
      </Panel>
    </main>
  )
}

function BookingsTab({ data }: { data: PortalData }) {
  return <DataList label="Your bookings" rows={data.bookings} rowKey={row => row.id} empty={{ message: 'No bookings are linked to your account yet.' }}
    columns={[
      { key: 'number', header: 'Booking', render: row => String(row.number ?? row.id) },
      { key: 'bookedOn', header: 'Booked on', render: row => fmtDate(row.bookedOn) },
      { key: 'value', header: 'Agreed value', render: row => paise(row.agreedValuePaise) },
      { key: 'status', header: 'Status', render: row => String(row.status ?? '—') },
    ]} />
}

function PaymentsTab({ data }: { data: PortalData }) {
  return (
    <>
      {data.bookings.length === 0 && <EmptyState message="No bookings are linked to your account yet." />}
      {data.bookings.map(booking => {
        const summary = scheduleSummary(data, booking.id)
        const held = advanceHeldPaise(data, booking.id)
        // Without the server's figure nothing says what is left, so no instalment is quoted.
        const nextDue = data.balances?.[booking.id] === undefined ? null : summary.nextDue
        return (
          <Panel key={booking.id} title={`Booking ${booking.number ?? booking.id}`} actions={<Button disabled>Pay online</Button>}>
            <div className="stat-grid">
              <StatTile label="Agreed value, before GST" value={paise(summary.agreedPaise)} />
              <StatTile label="Paid so far, including GST" value={paise(summary.receivedPaise)} />
              <StatTile label="Balance to pay, including GST" value={data.balances?.[booking.id] === undefined ? '—' : paise(data.balances[booking.id])} note={!data.balances ? 'Could not load. Reload to try again.' : held > 0 ? `${paise(held)} received and not yet set against an instalment` : undefined} />
              <StatTile label="Next payment due" value={nextDue ? fmtDate(nextDue.dueOn) : '—'} note={nextDue ? paise(nextDue.amountPaise) : undefined} />
            </div>
            <p className="portal-note">Online payment is not available yet. Please pay as per your demand letter.</p>
          </Panel>
        )
      })}
    </>
  )
}

function ReceiptsTab({ data }: { data: PortalData }) {
  return <DataList label="Your receipts" rows={visibleReceipts(data)} rowKey={row => row.id} empty={{ message: 'No receipts yet.' }}
    columns={[
      { key: 'number', header: 'Receipt', render: row => String(row.number ?? '—') },
      { key: 'receivedOn', header: 'Received on', render: row => fmtDate(row.receivedOn) },
      { key: 'amount', header: 'Amount', render: row => paise(row.amountPaise) },
      { key: 'mode', header: 'Mode', render: row => String(row.mode ?? '—') },
      { key: 'status', header: 'Status', render: row => row.status === 'active' ? 'Received' : String(row.status ?? '—') },
    ]} />
}

function DocumentsTab({ data }: { data: PortalData }) {
  return <DataList label="Your documents" rows={data.documents} rowKey={row => row.id} empty={{ message: 'No documents have been shared with you yet.' }}
    columns={[
      { key: 'kind', header: 'Document', render: row => String(row.kind ?? row.templateId ?? '—') },
      { key: 'number', header: 'Number', render: row => String(row.number ?? '—') },
      { key: 'issuedAt', header: 'Issued', render: row => fmtDate(row.issuedAt) },
      { key: 'open', header: '', render: row => row.pdfPath && row.pdfToken ? <Button size="sm" href={documentUrl(row)} target="_blank" rel="noreferrer">Download</Button> : '—' },
    ]} />
}

function ServiceTab({ data, onChanged }: { data: PortalData; onChanged: () => void }) {
  const [bookingId, setBookingId] = useState(data.bookings[0]?.id ?? '')
  const [categories, setCategories] = useState<ServiceCategory[]>([])
  const [chosen, setChosen] = useState('')
  useEffect(() => { void loadServiceCategories().then(setCategories) }, [])
  const category = chosen || categories[0]?.value || ''
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null)
  const act = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key)
    setMessage(null)
    try { await work(); setMessage({ tone: 'good', text: done }); onChanged() } catch (caught) { setMessage({ tone: 'bad', text: caught instanceof Error && caught.message ? caught.message : 'Something went wrong. Try again.' }) }
    setBusy('')
  }
  const raise = (event: FormEvent) => { event.preventDefault(); void act('raise', async () => { await raiseServiceRequest(bookingId, category, description.trim()); setDescription('') }, 'Your service request has been raised.') }
  const quotes = data.designChanges.filter(change => change.status === 'quoted')
  return (
    <>
      {message && <Banner tone={message.tone}>{message.text}</Banner>}
      {quotes.map(change => (
        <Panel key={change.id} title="Design change quote">
          <p>{String(change.request ?? '')}</p>
          <p><b>{paise(change.quotePaise)}</b></p>
          <div className="portal-actions">
            <Button variant="primary" disabled={!!busy} busy={busy === `a${change.id}`} onClick={() => void act(`a${change.id}`, () => respondToQuote(change.id, 'approve'), 'Quote approved.')}>Approve quote</Button>
            <Button disabled={!!busy} onClick={() => void act(`r${change.id}`, () => respondToQuote(change.id, 'reject'), 'Quote declined.')}>Decline</Button>
          </div>
        </Panel>
      ))}
      <Panel title="Raise a service request">
        {data.bookings.length === 0 ? <EmptyState message="You need a booking before you can raise a request." /> : (
          <form className="portal-form" onSubmit={raise}>
            {data.bookings.length > 1 && <Select label="Booking" value={bookingId} onChange={setBookingId} options={data.bookings.map(booking => ({ value: booking.id, label: String(booking.number ?? booking.id) }))} />}
            <Select label="Category" value={category} onChange={setChosen} options={categories} />
            <Field label="What needs attention?" required><textarea rows={4} maxLength={1000} value={description} onChange={event => setDescription(event.target.value)} /></Field>
            <div className="portal-actions"><Button type="submit" variant="primary" busy={busy === 'raise'} busyLabel="Sending…" disabled={!description.trim() || !category}>Raise request</Button></div>
          </form>
        )}
      </Panel>
      <Panel title="Your requests">
        <DataList label="Your service requests" rows={data.services} rowKey={row => row.id} empty={{ message: 'You have not raised any service requests.' }}
          columns={[
            { key: 'number', header: 'Request', render: row => String(row.number ?? row.id) },
            { key: 'category', header: 'Category', render: row => String(row.category ?? '—') },
            { key: 'createdAt', header: 'Raised', render: row => fmtDate(row.createdAt) },
            { key: 'status', header: 'Status', render: row => String(row.status ?? '—') },
          ]} />
      </Panel>
    </>
  )
}

function Home({ customerId, email, onSignOut }: { customerId: string; email: string; onSignOut: () => void }) {
  const [tab, setTab] = useState<TabId>('bookings')
  const [data, setData] = useState<PortalData | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let current = true
    loadPortalData(customerId).then(loaded => { if (current) { setData(loaded); setFailed(false) } }, () => { if (current) setFailed(true) })
    return () => { current = false }
  }, [customerId, attempt])
  const reload = () => setAttempt(value => value + 1)
  return (
    <main className="portal">
      <TopBar title="My bookings"><span className="portal-note">{email}</span><Button size="sm" onClick={onSignOut}>Sign out</Button></TopBar>
      <Tabs label="Portal sections" tabs={TABS} active={tab} onChange={setTab} />
      {failed ? <LoadError message="Could not load your records." onRetry={reload} />
        : !data ? <SkeletonRows />
        : tab === 'bookings' ? <BookingsTab data={data} />
        : tab === 'payments' ? <PaymentsTab data={data} />
        : tab === 'receipts' ? <ReceiptsTab data={data} />
        : tab === 'documents' ? <DocumentsTab data={data} />
        : <ServiceTab data={data} onChanged={reload} />}
    </main>
  )
}

// Portal tokens get this and nothing else: no staff navigation or data is ever mounted here.
export function PortalApp() {
  const auth = usePortalAuth()
  const { state } = auth
  if (state.status === 'loading') return null
  if (state.status === 'signedOut') return <SignIn auth={auth} />
  if (state.status === 'notPortal') return (
    <main className="portal portal-narrow">
      <TopBar title="Customer portal" />
      <Banner tone="warn" action={{ label: 'Sign out', onClick: () => void auth.signOut() }}>{state.email} is not a customer account. Sign in with the email your sales executive invited.</Banner>
    </main>
  )
  return <Home customerId={state.customerId} email={state.email} onSignOut={() => void auth.signOut()} />
}
