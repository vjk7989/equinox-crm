import { afterAll, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToPipeableStream, renderToStaticMarkup } from 'react-dom/server'
import { Writable } from 'node:stream'

const state = vi.hoisted(() => ({ documents: {} as Record<string, unknown> }))

vi.mock('./firebase', () => ({ app: {}, db: {}, auth: { currentUser: { email: 'info@sterlitee.com' }, onAuthStateChanged: () => () => undefined }, storage: {}, functions: {}, googleProvider: {} }))
vi.mock('./auth/useSharedDocuments', () => ({
  useSharedDocuments: () => ({ data: state.documents, update: () => Promise.resolve(), status: { offline: false, lastSynced: 1 }, toast: '', toastAction: null, toastKind: null, notify: () => undefined, need: () => undefined, loading: () => false }),
}))
vi.mock('./crm/receivablesClient', async importOriginal => {
  const actual = await importOriginal<typeof import('./crm/receivablesClient')>()
  const bookings = { rows: [{ id: 'B-D1', status: 'cancelled' }, { id: 'B-D2', archived: true }], loading: false, failed: false, retry: () => undefined }
  return { ...actual, useCollection: (...args: Parameters<typeof actual.useCollection>) => (args[0] === 'crm_bookings' ? bookings : actual.useCollection(...args)) }
})

import App, { Drawer } from './App'
import { DOCUMENT_SPECS } from './auth/documents'
import { DOCUMENT_IDS } from './config'
import { RECORD_IDS, RECORD_STORES } from './data/records'

const row = (id: string, bookingId: string, status: string) => ({ id, bookingId, booking: bookingId, customer: id, milestone: 'Slab', due: '2026-01-01', amount: 1000, paid: 0, status })
const payments = [row('P1', 'B-D1', 'Overdue'), row('P2', 'B-D2', 'Due'), row('P3', 'B-D1', 'Paid'), row('P4', 'B-D9', 'Due')]

afterAll(() => { vi.unstubAllGlobals() })

describe('collections list', () => {
  it('reads "Booking cancelled" on the open instalments of a cancelled or archived booking only', async () => {
    const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('sessionStorage', storage)
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }), addEventListener: () => undefined, removeEventListener: () => undefined })
    vi.stubGlobal('location', { hash: '#/payments', reload: () => undefined })
    state.documents = {
      ...Object.fromEntries(DOCUMENT_IDS.map(id => [id, DOCUMENT_SPECS[id].empty])),
      access: { roles: [], users: [], overrides: {}, removed: [] },
      ...Object.fromEntries(RECORD_IDS.map(id => [id, id === 'payments' ? RECORD_STORES[id].fromRemote({ added: payments }) : RECORD_STORES[id].empty])),
    }
    let html = ''
    await new Promise<void>((resolve, reject) => {
      const sink = new Writable({ write(chunk, _encoding, done) { html += chunk; done() }, final(done) { resolve(); done() } })
      const props = { email: 'info@sterlitee.com', onSignOut: () => Promise.resolve(), onLinkGoogle: null, passwordOnly: false, onSetOwnLogin: () => Promise.resolve('') }
      const stream = renderToPipeableStream(createElement(App, props), { onAllReady: () => void stream.pipe(sink), onError: reject })
    })
    const chips = [...html.matchAll(/<tr[^>]*>.*?<\/tr>/g)].map(found => found[0]).filter(line => /P\d/.test(line))
      .map(line => `${/P\d/.exec(line)?.[0]} ${/Booking cancelled|Overdue|Paid|Due(?=<)/.exec(line.slice(line.indexOf('chip')))?.[0]}`).sort()
    expect(chips).toEqual(['P1 Booking cancelled', 'P2 Booking cancelled', 'P3 Paid', 'P4 Due'])
  })
})

describe('collections drawer', () => {
  it.each([
    [{ loading: true, failed: false }, 'Checking this booking', false],
    [{ loading: false, failed: true }, 'Could not check this booking. Reload to try again.', false],
    [{ loading: false, failed: false }, 'Record payment', true],
  ])('says why there is no payment button: bookings %o', (bookings, text, button) => {
    const cfg = { id: 'payments', label: 'Collections', singular: 'Payment', titleKey: 'customer', statusKey: 'status', statusOpts: [], cols: [], fields: [] }
    const props = { bookings, cfg, staff: [], row: row('P4', 'B-D9', 'Due'), manage: true, canAssign: false, actions: {}, notify: () => undefined, onClose: () => undefined }
    const html = renderToStaticMarkup(createElement(Drawer, props as never))
    expect(html).toContain(text)
    expect(html.includes('Record payment')).toBe(button)
  })
})
