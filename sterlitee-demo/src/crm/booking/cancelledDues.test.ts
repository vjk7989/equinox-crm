import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Role } from '../../auth/roles'
import { withoutLapsed } from '../../../functions/src/crm/demandLib'
import { DEFAULT_CRM_SETTINGS } from '../crmSettings'
import type { BookingRow } from './bookingClient'

const bookings = vi.hoisted(() => ({ failed: false }))
vi.mock('../receivablesClient', async importOriginal => ({
  ...await importOriginal<typeof import('../receivablesClient')>(),
  useCollection: () => ({ rows: bookings.failed ? [] : [{ id: 'B-gone', status: 'cancelled' }], loading: false, failed: bookings.failed, retry: () => undefined }),
}))
const { CollectionsView } = await import('./CollectionsPanel')
const { ReceiptDialog } = await import('./ReceiptDialog')
const { ReceivablesView } = await import('../../pages/Receivables')
const { CollectionsOverview } = await import('../../pages/Homes')
const { PAYMENTS_STORE } = await import('../../data/records')
const { CrmSettingsContext } = await import('../crmSettings')
const { RecordPaymentDialog } = await import('../RecordPaymentDialog')
const { paymentColumns, toCsv } = await import('../csvExport')
const { dueItems } = await import('../../command/commandDrill')
const { sanitizeFinance } = await import('../../../functions/src/crm/financeSettingsLib')

const tile = (html: string, label: string) => html.match(new RegExp(`<span class="stat-label">${label}</span><strong class="stat-value">([^<]+)</strong>`))?.[1]
const row = (id: string, bookingId: string, status: string, amount: number, paid = 0) => ({ id, bookingId, status, amount, paid, customer: id, booking: id, milestone: 'Slab', due: '2026-12-01', mode: '' })

describe('client dues and cancelled bookings', () => {
  it('drops only the rows of cancelled or archived bookings', () => {
    const rows = [{ bookingId: 'a' }, { bookingId: 'b' }, { bookingId: 'c' }, {}]
    expect(withoutLapsed(rows, [{ id: 'a', status: 'cancelled' }, { id: 'b', archived: true }, { id: 'c', status: 'confirmed' }])).toEqual([{ bookingId: 'c' }, {}])
  })
  it('the payments store keeps the booking a row belongs to', () => {
    expect(PAYMENTS_STORE.fromRemote({ added: [row('P1', 'B-1', 'Due', 5)] }).added[0]).toMatchObject({ bookingId: 'B-1' })
  })
  it('collections overview: no dues for a cancelled booking, money received stays', () => {
    const payments = [row('P1', 'B-gone', 'Overdue', 100), row('P2', 'B-gone', 'Due', 200), row('P3', 'B-gone', 'Paid', 300, 300), row('P4', 'B-live', 'Overdue', 400)]
    const html = renderToStaticMarkup(h(CollectionsOverview, { store: { payments } as never, onOpenCollections: () => undefined }))
    expect([tile(html, 'Collected'), tile(html, 'Due'), tile(html, 'Overdue')]).toEqual(['₹300', '₹0', '₹400'])
  })
  it('collections overview says so when the bookings cannot be read', () => {
    const render = () => renderToStaticMarkup(h(CollectionsOverview, { store: { payments: [] } as never, onOpenCollections: () => undefined }))
    expect(render()).not.toContain('could not be checked')
    bookings.failed = true
    expect(render()).toContain('Cancelled bookings could not be checked')
    bookings.failed = false
  })
  it('booking file: a cancelled booking shows no balance, billed and received stay', () => {
    const view = (booking: object) => renderToStaticMarkup(h(CollectionsView, { booking: booking as BookingRow, customer: null, settings: DEFAULT_CRM_SETTINGS, role: { id: 'accounts' } as Role, payments: [row('P1', 'B-1', 'Partial', 500, 200)], receipts: [] } as never))
    const gone = view({ id: 'B-1', status: 'cancelled', archived: true })
    expect([tile(gone, 'Billed'), tile(gone, 'Received'), tile(gone, 'Balance')]).toEqual(['₹500', '₹200', '₹0'])
    expect(tile(view({ id: 'B-1', status: 'confirmed' }), 'Balance')).toBe('₹300')
  })
})

describe('payments on a cancelled booking, and the figures that explain it', () => {
  const view = (booking: object) => renderToStaticMarkup(h(CollectionsView, { booking: booking as unknown as BookingRow, customer: null, settings: DEFAULT_CRM_SETTINGS, role: { id: 'accounts' } as Role, payments: [row('P1', 'B-1', 'Due', 500)] as never, receipts: [] }))
  it.each([{ status: 'cancelled' }, { archived: true }])('the booking file offers no receipt when %o', state => {
    expect(view({ id: 'B-1', ...state })).not.toContain('Record receipt')
    const dialog = renderToStaticMarkup(h(ReceiptDialog, { booking: { id: 'B-1', ...state } as unknown as BookingRow, payments: [row('P1', 'B-1', 'Due', 500)] as never, settings: DEFAULT_CRM_SETTINGS, onClose: () => undefined, onDone: () => undefined }))
    expect(dialog).not.toContain('(owes')
  })
  it('a live booking still offers it', () => expect(view({ id: 'B-1', status: 'confirmed' })).toContain('Record receipt'))
  it('Add charge goes the same way as Record receipt', () => {
    for (const state of [{ status: 'cancelled' }, { archived: true }]) expect(view({ id: 'B-1', ...state })).not.toContain('Add charge')
    expect(view({ id: 'B-1', status: 'confirmed' })).toContain('Add charge')
  })
  it('ATS vs ATB says how much of the money received sits on cancelled bookings', () => {
    const render = (cancelled: object[]) => renderToStaticMarkup(h(ReceivablesView, { settings: DEFAULT_CRM_SETTINGS, role: 'accounts', payments: [], cancelled: cancelled as never, receipts: [], certs: [], loading: false, failed: false, initialTab: 'atsatb' }))
    expect(render([row('P1', 'B-gone', 'Partial', 500, 200)])).toContain('received, including GST<br/>of which ₹200 on cancelled bookings')
    expect(render([])).not.toContain('on cancelled bookings')
  })
})

describe('charge names', () => {
  const charge = { ...row('C1', 'B-live', 'Overdue', 50), kind: 'charge', chargeType: 'Legal', milestone: 'Legal' }
  const lists = { ...DEFAULT_CRM_SETTINGS.lists, chargeTypes: [{ id: 'Legal', label: 'Advocate fee', active: false, taxable: true }] }
  it('booking file shows the label, renamed or retired', () => {
    const html = renderToStaticMarkup(h(CollectionsView, { booking: { id: 'B-live', status: 'confirmed' } as BookingRow, customer: null, settings: { ...DEFAULT_CRM_SETTINGS, lists }, role: { id: 'accounts' } as Role, payments: [charge], receipts: [] } as never))
    expect(html).toContain('Advocate fee')
  })
  it('the record payment dialog shows the label', () => {
    const settings = { ...DEFAULT_CRM_SETTINGS, lists }
    const html = renderToStaticMarkup(h(CrmSettingsContext.Provider, { value: settings }, h(RecordPaymentDialog, { row: charge, modes: lists.paymentModes, onRecorded: () => undefined, onClose: () => undefined })))
    expect(html).toContain('Advocate fee')
  })
  it('the store keeps what marks a charge, so the export and the drill-down can name it', () => {
    const stored = PAYMENTS_STORE.fromRemote({ added: [charge] }).added as never[]
    expect(stored[0]).toMatchObject({ kind: 'charge', chargeType: 'Legal' })
    expect(toCsv(paymentColumns({ lists, statuses: [] }), stored)).toContain('Advocate fee')
    const tax = { finance: sanitizeFinance(undefined), taxableCharges: [] }
    expect(dueItems([charge], [], lists, tax, [], { overdueBefore: '2026-12-31' })[0].label).toBe('Advocate fee')
  })
})
