import { NameText } from '../crm/mask'
import { useState } from 'react'
import { useCrm } from '../crm/context'
import { useCrmSettings, type CrmSettings } from '../crm/crmSettings'
import { useSubmit } from '../crm/useSubmit'
import { archiveBooking, confirmBooking, mayDo, useBookings, useCustomer, type BookingRow, type MissingKycItem } from '../crm/booking/bookingClient'
import { AgreementsPanel } from '../crm/booking/AgreementsPanel'
import { ChecklistsPanel } from '../crm/booking/ChecklistsPanel'
import { CollectionsPanel } from '../crm/booking/CollectionsPanel'
import { RefundPanel } from '../crm/booking/RefundPanel'
import { downloadCsv, refundedOf, useCollection, type Row } from '../crm/receivablesClient'
import { toCsv } from '../crm/csvExport'
import { CustomerKycPanel } from '../crm/booking/CustomerKycPanel'
import { DesignChangePanel } from '../crm/booking/DesignChangePanel'
import { DocumentsPanel } from '../crm/booking/DocumentsPanel'
import { HandoverPanel } from '../crm/booking/HandoverPanel'
import { fmtDate, inr } from '../data/util'
import { labelOf } from '../../functions/src/crm/listsLib'
import { mayFinance } from '../../functions/src/crm/financeSettingsLib'
import type { Role } from '../auth/roles'
import { Badge, type BadgeTone } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList } from '../ui/DataList'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { FilterBar } from '../ui/FilterBar'
import { Panel } from '../ui/Panel'
import { Select } from '../ui/Select'
import { StatTile } from '../ui/StatTile'
import { Tabs } from '../ui/Tabs'
import { TopBar } from '../ui/TopBar'
import '../styles/pages.css'
import '../styles/bookings.css'


type StatusFilter = 'all' | 'provisional' | 'confirmed' | 'cancelled'
const STATUS_TONE: Record<BookingRow['status'], BadgeTone> = { provisional: 'warn', confirmed: 'good', cancelled: 'bad' }
const STATUS_LABEL: Record<BookingRow['status'], string> = { provisional: 'Provisional', confirmed: 'Confirmed', cancelled: 'Cancelled' }
const STATUS_OPTIONS = [{ value: 'all', label: 'All statuses' }, { value: 'provisional', label: 'Provisional' }, { value: 'confirmed', label: 'Confirmed' }, { value: 'cancelled', label: 'Cancelled' }]

// The paise on a booking are shown through inr(), which takes rupees.
const money = (paise: number) => inr(paise / 100)

export function filterBookings(rows: BookingRow[], search: string, status: StatusFilter): BookingRow[] {
  const needle = search.trim().toLowerCase()
  return rows
    .filter(row => (status === 'all' ? true : row.status === status))
    .filter(row => !needle || [row.number, row.unitId, row.dealId, row.execEmail].some(value => value.toLowerCase().includes(needle)))
    .sort((a, b) => b.bookedOn.localeCompare(a.bookedOn))
}

// Paid refunds of one booking and the state of its latest refund, for the register.
const refundStatusOf = (refunds: Row[], bookingId: string) => String(refunds.filter(item => item.bookingId === bookingId).sort((a, b) => String(b.paidOn ?? '').localeCompare(String(a.paidOn ?? '')))[0]?.status ?? '')
export const bookingsCsv = (rows: BookingRow[], refunds: Row[]) => toCsv([
  { header: 'Booking', value: (row: BookingRow) => row.number || row.id },
  { header: 'Unit', value: row => row.unitId },
  { header: 'Agreed value (INR)', value: row => (row.agreedValuePaise / 100).toFixed(2) },
  { header: 'Booked on', value: row => row.bookedOn },
  { header: 'Status', value: row => STATUS_LABEL[row.status] },
  { header: 'Refund status', value: row => refundStatusOf(refunds, row.id) },
  { header: 'Refunded (INR)', value: row => (refundedOf(refunds, row.id) / 100).toFixed(2) },
], rows)

type BookingListProps = {
  refunds?: Row[]
  rows: BookingRow[]
  loading: boolean
  failed: boolean
  retry: () => void
  settings: CrmSettings
  onOpen: (row: BookingRow) => void
}

export function BookingList({ rows, loading, failed, retry, settings, onOpen, refunds = [] }: BookingListProps) {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<StatusFilter>('all')
  const shown = filterBookings(rows, search, status)
  const count = (value: BookingRow['status']) => rows.filter(row => row.status === value).length
  return (
    <>
      <div className="stat-grid">
        <StatTile label="Provisional" value={String(count('provisional'))} pressed={status === 'provisional'} onClick={() => setStatus(status === 'provisional' ? 'all' : 'provisional')} />
        <StatTile label="Confirmed" value={String(count('confirmed'))} pressed={status === 'confirmed'} onClick={() => setStatus(status === 'confirmed' ? 'all' : 'confirmed')} />
        <StatTile label="KYC incomplete" value={String(rows.filter(row => row.status !== 'cancelled' && !row.kycComplete).length)} />
      </div>
      <FilterBar label="Booking filters" search={<div className="ds-field"><input type="search" aria-label="Search bookings" placeholder="Booking, unit or executive" value={search} onChange={event => setSearch(event.target.value)} /></div>}>
        <Select label="Status" compact value={status} options={STATUS_OPTIONS} onChange={value => setStatus(value as StatusFilter)} />
        <Button size="sm" disabled={!shown.length} onClick={() => downloadCsv(bookingsCsv(shown, refunds), 'bookings.csv')}>Export CSV</Button>
      </FilterBar>
      <DataList
        label="Bookings"
        rows={shown}
        rowKey={row => row.id}
        loading={loading}
        error={failed ? { message: 'Could not load bookings.', onRetry: retry } : undefined}
        empty={{ message: rows.length ? 'No bookings match these filters.' : 'No bookings yet. A booking is created when a deal reaches a booking stage.' }}
        onOpen={onOpen}
        columns={[
          { key: 'number', header: 'Booking', render: row => <strong>{row.number || row.id}</strong> },
          { key: 'unit', header: 'Unit', render: row => row.unitId || '–' },
          { key: 'project', header: 'Project', render: row => (row.projectId ? labelOf(settings.lists.projects, row.projectId) : '–') },
          { key: 'value', header: 'Agreed value', render: row => money(row.agreedValuePaise) },
          { key: 'date', header: 'Booked on', render: row => fmtDate(row.bookedOn) },
          { key: 'refund', header: 'Refund', render: row => (refundedOf(refunds, row.id) > 0 ? money(refundedOf(refunds, row.id)) : refundStatusOf(refunds, row.id) || '–') },
          { key: 'status', header: 'Status', render: row => <><Badge tone={STATUS_TONE[row.status]}>{STATUS_LABEL[row.status]}</Badge>{row.status !== 'cancelled' && !row.kycComplete && <Badge tone="warn">KYC pending</Badge>}</> },
        ]}
      />
    </>
  )
}

const TABS = [
  { id: 'overview', label: 'Overview' }, { id: 'customer', label: 'Customer & KYC' }, { id: 'collections', label: 'Collections' }, { id: 'refund', label: 'Refund' }, { id: 'documents', label: 'Documents' },
  { id: 'agreements', label: 'Agreements' }, { id: 'checklists', label: 'Checklists' }, { id: 'handover', label: 'Handover' }, { id: 'design-changes', label: 'Design changes' },
] as const
type TabId = (typeof TABS)[number]['id']

type FileProps = { booking: BookingRow; settings: CrmSettings; role: Role; notify: (message: string) => void; onBack: () => void }

export function BookingFile({ booking, settings, role, notify, onBack }: FileProps) {
  const [tab, setTab] = useState<TabId>('overview')
  const customer = useCustomer(booking.customerId)
  const panel = { booking, customer, settings, role }
  return (
    <>
      <div className="bk-back"><Button size="sm" onClick={onBack}>Back to bookings</Button></div>
      <Tabs label="Booking file" tabs={TABS.filter(item => item.id !== 'refund' || booking.status === 'cancelled').map(item => ({ id: item.id, label: item.label }))} active={tab} onChange={setTab} />
      {tab === 'overview' && <Overview booking={booking} settings={settings} role={role} notify={notify} />}
      {tab === 'customer' && <CustomerKycPanel {...panel} />}
      {tab === 'collections' && <CollectionsPanel {...panel} />}
      {tab === 'refund' && <RefundPanel {...panel} />}
      {tab === 'documents' && <DocumentsPanel {...panel} />}
      {tab === 'agreements' && <AgreementsPanel {...panel} />}
      {tab === 'checklists' && <ChecklistsPanel {...panel} />}
      {tab === 'handover' && <HandoverPanel {...panel} />}
      {tab === 'design-changes' && <DesignChangePanel {...panel} />}
    </>
  )
}

export function Overview({ booking, settings, role, notify }: Omit<FileProps, 'onBack'>) {
  const [missing, setMissing] = useState<MissingKycItem[] | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const [reason, setReason] = useState('')
  const act = useSubmit()
  const entity = settings.entities.find(item => item.id === booking.entityId)
  const canConfirm = mayDo(role, settings, 'confirm')
  const confirm = () => void act.submit(async () => {
    const result = await confirmBooking(booking.id)
    if (!result.ok) { notify(result.error); return }
    setMissing(result.data.missing)
    notify('Booking confirmed')
  })
  const cancel = () => void act.submit(async () => {
    if (!reason.trim()) return
    const result = await archiveBooking(booking.id, reason.trim())
    if (!result.ok) { notify(result.error); return }
    setCancelling(false)
    notify('Booking cancelled')
  })
  const facts: [string, string][] = [
    ['Status', STATUS_LABEL[booking.status]], ['Unit', booking.unitId || '–'], ['Project', booking.projectId ? labelOf(settings.lists.projects, booking.projectId) : '–'],
    ['Company', entity?.name ?? '–'], ['Agreed value', money(booking.agreedValuePaise)], ['Booked on', fmtDate(booking.bookedOn)], ['Sales executive', booking.execEmail || '–'], ['Deal', booking.dealId || '–'],
  ]
  return (
    <Panel title={`Booking ${booking.number || booking.id}`} actions={booking.status !== 'cancelled' && canConfirm ? <>
      {booking.status === 'provisional' && <Button variant="primary" busy={act.busy} onClick={confirm}>Confirm booking</Button>}
      <Button variant="danger" disabled={act.busy} onClick={() => setCancelling(true)}>Cancel booking</Button>
    </> : undefined}>
      {booking.status !== 'cancelled' && !booking.kycComplete && <Banner tone="warn">KYC documents are missing. This never stops the booking or its letters; add or waive them under Customer & KYC.</Banner>}
      {missing && missing.length > 0 && <Banner tone="warn">Still missing: <NameText value={missing.map(item => `${item.name || 'Applicant'} – ${item.label}`).join(', ')} /></Banner>}
      <dl className="bk-facts">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      {cancelling && (
        <Dialog title="Cancel this booking?" onClose={() => setCancelling(false)} busy={act.busy}
          footer={requestClose => <><Button onClick={requestClose}>Keep booking</Button><Button variant="danger" busy={act.busy} disabled={!reason.trim()} onClick={cancel}>Cancel booking</Button></>}>
          <p>Booking {booking.number || booking.id} is cancelled and archived. Its payments and receipts stay on record.</p>
          <Field label="Reason" required error={act.error || undefined}><textarea value={reason} maxLength={300} onChange={event => setReason(event.target.value)} /></Field>
        </Dialog>
      )}
    </Panel>
  )
}

export function Bookings() {
  const { user, role, notify } = useCrm()
  const settings = useCrmSettings()
  const { rows, loading, failed, retry } = useBookings(user.email, role.ownOnly === true)
  const refunds = useCollection('crm_refunds', 'all', () => [], mayFinance(role.id, 'viewFinance', settings.finance))
  const [openId, setOpenId] = useState('')
  const open = rows.find(row => row.id === openId)
  return (
    <>
      <TopBar title="Bookings" />
      <div className="bk-page">
        {open
          ? <BookingFile booking={open} settings={settings} role={role} notify={message => notify(message)} onBack={() => setOpenId('')} />
          : <BookingList refunds={refunds.failed ? [] : refunds.rows} rows={rows} loading={loading} failed={failed} retry={retry} settings={settings} onOpen={row => setOpenId(row.id)} />}
      </div>
    </>
  )
}
