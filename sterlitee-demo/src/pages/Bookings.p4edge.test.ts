// Phase 4 U3 edge cases: list filtering and states, executive query, booking file tabs, confirm/cancel and the KYC banner.
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CRM_SETTINGS } from '../crm/crmSettings'
import { ROLES } from '../auth/roles'

const firestoreCalls = vi.hoisted(() => ({ where: [] as unknown[][], query: [] as unknown[][] }))
vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/firestore')>()
  return {
    ...actual,
    where: (...args: Parameters<typeof actual.where>) => { firestoreCalls.where.push(args); return actual.where(...args) },
    query: (...args: Parameters<typeof actual.query>) => { firestoreCalls.query.push(args); return actual.query(...args) },
  }
})

const { bookingsQuery, mayDo, parseBooking } = await import('../crm/booking/bookingClient')
const { BookingFile, BookingList, Overview, filterBookings } = await import('./Bookings')

const row = (id: string, over: Record<string, unknown> = {}) => parseBooking(id, { number: `SDL/BKG/26-27/${id}`, unitId: `V-${id}`, dealId: `deal-${id}`, agreedValuePaise: 100000, bookedOn: '2026-12-05', status: 'provisional', kycComplete: true, execEmail: 'exec@x.com', ...over })
const admin = ROLES.find(item => item.id === 'admin')!
const executive = ROLES.find(item => item.id === 'executive')!
const manager = ROLES.find(item => item.id === 'manager')!
const list = (rows: ReturnType<typeof row>[], over: Partial<{ loading: boolean; failed: boolean }> = {}) =>
  renderToStaticMarkup(createElement(BookingList, { rows, loading: false, failed: false, retry: () => {}, settings: DEFAULT_CRM_SETTINGS, onOpen: () => {}, ...over }))
const overview = (role = admin, booking = row('1'), settings = DEFAULT_CRM_SETTINGS) => renderToStaticMarkup(createElement(Overview, { booking, settings, role, notify: () => {} }))
const count = (html: string, needle: string) => html.split(needle).length - 1

describe('parseBooking', () => {
  it('defaults an unknown or missing status to provisional and bad money to 0', () => {
    expect(parseBooking('x', { status: 'archived' }).status).toBe('provisional')
    expect(parseBooking('x', {}).status).toBe('provisional')
    expect(parseBooking('x', { agreedValuePaise: Number.NaN }).agreedValuePaise).toBe(0)
    expect(parseBooking('x', { agreedValuePaise: '100' }).agreedValuePaise).toBe(0)
  })
  it('treats missing kycComplete as complete and only true as archived', () => {
    expect(parseBooking('x', {}).kycComplete).toBe(true)
    expect(parseBooking('x', { kycComplete: false }).kycComplete).toBe(false)
    expect(parseBooking('x', { archived: 'yes' }).archived).toBe(false)
  })
})

describe('filterBookings', () => {
  const rows = [
    row('1', { bookedOn: '2026-12-01' }),
    row('2', { status: 'confirmed', bookedOn: '2026-12-09', execEmail: 'Priya@Sterlitee.in' }),
    row('3', { status: 'cancelled', archived: true, bookedOn: '2026-12-05', unitId: 'Villa-42' }),
    row('4', { bookedOn: '' }),
  ]
  it('searches case-insensitively by booking number, unit, deal and executive', () => {
    expect(filterBookings(rows, 'sdl/bkg/26-27/2', 'all').map(item => item.id)).toEqual(['2'])
    expect(filterBookings(rows, 'VILLA-42', 'all').map(item => item.id)).toEqual(['3'])
    expect(filterBookings(rows, 'DEAL-4', 'all').map(item => item.id)).toEqual(['4'])
    expect(filterBookings(rows, 'priya@sterlitee', 'all').map(item => item.id)).toEqual(['2'])
  })
  it('treats an empty or blank query as no filter, newest first, undated last', () => {
    expect(filterBookings(rows, '', 'all').map(item => item.id)).toEqual(['2', '3', '1', '4'])
    expect(filterBookings(rows, '   ', 'all').map(item => item.id)).toEqual(['2', '3', '1', '4'])
  })
  it('trims the query', () => expect(filterBookings(rows, '  villa-42 ', 'all').map(item => item.id)).toEqual(['3']))
  it('finds cancelled (archived) bookings under the Cancelled status, and only there', () => {
    expect(filterBookings(rows, '', 'cancelled').map(item => item.id)).toEqual(['3'])
    expect(filterBookings(rows, '', 'provisional').map(item => item.id)).toEqual(['1', '4'])
  })
  it('returns nothing for an empty list or no match', () => {
    expect(filterBookings([], 'x', 'all')).toEqual([])
    expect(filterBookings(rows, 'zzz', 'all')).toEqual([])
  })
  it('does not mutate the input order', () => {
    const before = rows.map(item => item.id)
    filterBookings(rows, '', 'all')
    expect(rows.map(item => item.id)).toEqual(before)
  })
  // GAP (no seam): a booking document carries no customer name or phone (bookings.ts writes neither), so the list cannot search by
  // them; the search box says "Booking, unit or executive". Pinned so adding it is a conscious change.
  it('does not search by customer name or phone, which are not on the booking row', () => {
    const withName = [row('9', { customerName: 'Anita Rao', phone: '9876543210' })]
    expect(filterBookings(withName, 'anita', 'all')).toEqual([])
    expect(filterBookings(withName, '98765', 'all')).toEqual([])
  })
})

describe('booking list', () => {
  it('counts tiles; KYC incomplete ignores cancelled bookings', () => {
    const out = list([row('1', { kycComplete: false }), row('2', { status: 'confirmed', kycComplete: false }), row('3', { status: 'cancelled', kycComplete: false })])
    const tile = (name: string) => out.match(new RegExp(`stat-label">${name}</span><strong class="stat-value">(\\d+)<`))?.[1]
    expect([tile('Provisional'), tile('Confirmed'), tile('KYC incomplete')]).toEqual(['1', '1', '2'])
    expect(count(out, 'KYC pending')).toBe(4) // two rows, each drawn in the wide table and the narrow cards
  })
  it('has a search box and a status filter with cancelled', () => {
    const out = list([row('1')])
    expect(out).toContain('aria-label="Search bookings"')
    expect(out).toContain('Cancelled')
  })
  it('shows error over loading and loading over empty', () => {
    expect(list([], { loading: true, failed: true })).toContain('Could not load bookings')
    expect(list([row('1')], { loading: true })).not.toContain('SDL/BKG')
    expect(list([])).toContain('No bookings yet')
  })
  it('falls back to the id and a dash when number and unit are missing', () => {
    const out = list([parseBooking('B-raw', {})])
    expect(out).toContain('B-raw')
    expect(out).toContain('–')
  })
  it('escapes HTML in booking fields', () => {
    const out = list([row('1', { number: '<img src=x onerror=alert(1)>', unitId: '<script>alert(2)</script>' })])
    expect(out).not.toContain('<img src=x')
    expect(out).not.toContain('<script>')
    expect(out).toContain('&lt;script&gt;')
  })
})

describe('executive query', () => {
  beforeEach(() => { firestoreCalls.where.length = 0; firestoreCalls.query.length = 0 })
  it('gives an own-only role a query filtered by its normalised email', () => {
    bookingsQuery('  Exec@X.COM ', true)
    expect(firestoreCalls.where).toEqual([['execEmail', '==', 'exec@x.com']])
    expect(firestoreCalls.query[firestoreCalls.query.length - 1]).toHaveLength(2)
  })
  it('still filters (and matches nothing) when the executive has no email', () => {
    bookingsQuery('', true)
    expect(firestoreCalls.where).toEqual([['execEmail', '==', '']])
  })
  it('gives staff an unfiltered query', () => {
    bookingsQuery('admin@x.com', false)
    expect(firestoreCalls.where).toEqual([])
    expect(firestoreCalls.query[firestoreCalls.query.length - 1]).toHaveLength(1)
  })
  it('marks the executive role own-only and wires ownOnly into useBookings', () => {
    expect(executive.ownOnly).toBe(true)
    expect(admin.ownOnly).toBe(false)
    const source = readFileSync(new URL('./Bookings.tsx', import.meta.url), 'utf8')
    expect(source).toContain('useBookings(user.email, role.ownOnly === true)')
  })
})

describe('booking file and overview', () => {
  it('has the 8 tabs, Overview first', () => {
    const out = renderToStaticMarkup(createElement(BookingFile, { booking: row('1'), settings: DEFAULT_CRM_SETTINGS, role: admin, notify: () => {}, onBack: () => {} }))
    expect(count(out, 'role="tab"')).toBe(8)
    for (const label of ['Overview', 'Customer &amp; KYC', 'Collections', 'Documents', 'Agreements', 'Checklists', 'Handover', 'Design changes']) expect(out, label).toContain(label)
    expect(out).toContain('Back to bookings')
  })
  it('offers Confirm and Cancel on a provisional booking, only Cancel once confirmed, nothing once cancelled', () => {
    expect(overview(admin, row('1'))).toContain('Confirm booking')
    const confirmed = overview(admin, row('1', { status: 'confirmed' }))
    expect(confirmed).not.toContain('Confirm booking')
    expect(confirmed).toContain('Cancel booking')
    const cancelled = overview(admin, row('1', { status: 'cancelled', archived: true }))
    expect(cancelled).not.toContain('Confirm booking')
    expect(cancelled).not.toContain('Cancel booking')
  })
  it('follows the admin-edited confirm roles; admin always passes', () => {
    expect(overview(manager)).toContain('Confirm booking')
    const noManager = { ...DEFAULT_CRM_SETTINGS, bookings: { ...DEFAULT_CRM_SETTINGS.bookings, roles: { ...DEFAULT_CRM_SETTINGS.bookings.roles, confirm: [] } } }
    expect(overview(manager, row('1'), noManager)).not.toContain('Confirm booking')
    expect(overview(admin, row('1'), noManager)).toContain('Confirm booking')
    expect(mayDo(admin, noManager, 'handover')).toBe(true)
    expect(mayDo(executive, DEFAULT_CRM_SETTINGS, 'confirm')).toBe(false)
  })
  it('shows the KYC warning without ever disabling Confirm, and hides it when complete or cancelled', () => {
    const out = overview(admin, row('1', { kycComplete: false }))
    expect(out).toContain('never stops the booking')
    expect(out).not.toMatch(/disabled=""><span class="ds-btn-label">Confirm booking/)
    expect(overview(admin, row('1', { kycComplete: true }))).not.toContain('KYC documents are missing')
    expect(overview(admin, row('1', { kycComplete: false, status: 'cancelled' }))).not.toContain('KYC documents are missing')
  })
  it('keeps the cancel dialog closed until asked, and requires a reason in code', () => {
    // No DOM here, so the dialog cannot be opened; the guard is pinned in the source instead.
    expect(overview(admin)).not.toContain('Cancel this booking?')
    const source = readFileSync(new URL('./Bookings.tsx', import.meta.url), 'utf8')
    expect(source).toContain('if (!reason.trim()) return')
    expect(source).toContain('disabled={!reason.trim()}')
  })
  it('escapes HTML in the overview facts', () => {
    const out = overview(admin, row('1', { execEmail: '<b>x</b>@x.com', dealId: '<i>d</i>' }))
    expect(out).not.toContain('<b>x</b>')
    expect(out).toContain('&lt;b&gt;x&lt;/b&gt;')
  })
  it('shows a dash for a company id that no longer exists', () => {
    expect(overview(admin, row('1', { entityId: 'gone' }))).toMatch(/Company<\/dt><dd>–/)
  })
})

describe('design system', () => {
  it('uses no native confirm, prompt or alert, and no inline style', () => {
    const source = readFileSync(new URL('./Bookings.tsx', import.meta.url), 'utf8')
    expect(source).not.toMatch(/\b(window\.)?(confirm|prompt|alert)\(/)
    expect(source).not.toMatch(/style=\{\{/)
  })
})
