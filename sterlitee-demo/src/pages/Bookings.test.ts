import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_CRM_SETTINGS } from '../crm/crmSettings'
import { parseBooking } from '../crm/booking/bookingClient'
import { ROLES } from '../auth/roles'
import { BookingList, Overview, filterBookings } from './Bookings'

const row = (id: string, over: Record<string, unknown> = {}) => parseBooking(id, { number: `SDL/BKG/${id}`, unitId: `V-${id}`, agreedValuePaise: 12000000000, bookedOn: '2026-12-05', status: 'provisional', kycComplete: false, execEmail: 'a@x.com', ...over })

describe('bookings list', () => {
  const rows = [row('1'), row('2', { status: 'confirmed', kycComplete: true, bookedOn: '2026-12-09' }), row('3', { status: 'cancelled' })]
  it('filters by status and search, newest first', () => {
    expect(filterBookings(rows, '', 'all').map(item => item.id)).toEqual(['2', '1', '3'])
    expect(filterBookings(rows, '', 'confirmed').map(item => item.id)).toEqual(['2'])
    expect(filterBookings(rows, 'v-3', 'all').map(item => item.id)).toEqual(['3'])
  })
  it('renders money in rupees and flags pending KYC', () => {
    const out = renderToStaticMarkup(createElement(BookingList, { rows, loading: false, failed: false, retry: () => {}, settings: DEFAULT_CRM_SETTINGS, onOpen: () => {} }))
    expect(out).toContain('₹12,00,00,000')
    expect(out).toContain('KYC pending')
    expect(out).toContain('05 Dec 2026')
  })
  it('has loading, error and empty states', () => {
    const base = { rows: [], retry: () => {}, settings: DEFAULT_CRM_SETTINGS, onOpen: () => {} }
    expect(renderToStaticMarkup(createElement(BookingList, { ...base, loading: true, failed: false }))).toContain('Loading')
    expect(renderToStaticMarkup(createElement(BookingList, { ...base, loading: false, failed: true }))).toContain('Could not load bookings')
    expect(renderToStaticMarkup(createElement(BookingList, { ...base, loading: false, failed: false }))).toContain('No bookings yet')
  })
})

describe('booking overview', () => {
  const admin = ROLES.find(item => item.id === 'admin')!
  const executive = ROLES.find(item => item.id === 'executive')!
  const overview = (role: typeof admin, booking = row('1')) => renderToStaticMarkup(createElement(Overview, { booking, settings: DEFAULT_CRM_SETTINGS, role, notify: () => {} }))
  it('offers confirm to a role that may confirm, with the KYC warning', () => {
    const out = overview(admin)
    expect(out).toContain('Confirm booking')
    expect(out).toContain('never stops the booking')
  })
  it('hides actions from a role that may not', () => expect(overview(executive)).not.toContain('Confirm booking'))
  it('hides actions once cancelled', () => expect(overview(admin, row('1', { status: 'cancelled' }))).not.toContain('Cancel booking'))
})
