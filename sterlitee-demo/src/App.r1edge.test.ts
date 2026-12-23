import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToPipeableStream } from 'react-dom/server'
import { Writable } from 'node:stream'
import type { PageId } from './auth/roles'
import type { RecordId } from './data/records'

const state = vi.hoisted(() => ({ documents: {} as Record<string, unknown>, loaded: new Set<string>(), needed: [] as string[][]}))

vi.mock('./firebase', () => ({ app: {}, db: {}, auth: { currentUser: { email: 'info@sterlitee.com' }, onAuthStateChanged: () => () => undefined }, storage: {}, functions: {}, googleProvider: {} }))
vi.mock('./auth/useSharedDocuments', () => ({
  useSharedDocuments: () => ({
    data: state.documents, update: () => Promise.resolve(), status: { offline: false, lastSynced: 1 }, toast: '', toastAction: null, toastKind: null, notify: () => undefined,
    need: (ids: string[]) => { state.needed.push([...ids]) },
    loading: (ids: string[]) => ids.some(id => !state.loaded.has(id)),
  }),
}))

// The collections overview shows no dues until the cancelled bookings are loaded.
vi.mock('./crm/receivablesClient', async importOriginal => {
  const actual = await importOriginal<typeof import('./crm/receivablesClient')>()
  const loaded = { rows: [], loading: false, failed: false, retry: () => undefined }
  return { ...actual, useCollection: (...args: Parameters<typeof actual.useCollection>) => (args[0] === 'crm_bookings' ? loaded : actual.useCollection(...args)) }
})

import App from './App'
import { PAGE_LABELS, ROLES } from './auth/roles'
import { DOCUMENT_SPECS } from './auth/documents'
import { DOCUMENT_IDS } from './config'
import { pageNeeds } from './data/pageNeeds'
import { RECORD_IDS, RECORD_STORES } from './data/records'
import { inrShort } from './data/util'
import { SETTINGS_TABS, resolveLegacyPage } from './nav'

const ADMIN = 'info@sterlitee.com'
const today = new Date().toISOString()
const project = 'Sterlitee Regal Park'
const leads = Array.from({ length: 60 }, (_, index) => ({ id: `L${index + 1}`, name: `LeadPerson${index + 1}`, phone: `98765${String(43210 + index)}`, email: `p${index}@x.in`, status: 'new', exec: 'Admin', project, created: today, source: 'Website', budget: 5000000 }))
const ROWS: Record<RecordId, object[]> = {
  leads: [...leads, { ...leads[0], id: 'LA', name: 'ArchivedPerson', archived: 1 }],
  deals: Array.from({ length: 55 }, (_, index) => ({ id: `D${index + 1}`, unit: `Villa ${index + 1}`, unitId: `U${index + 1}`, customer: `DealPerson${index + 1}`, phone: '9876543210', value: 100000, exec: 'Admin', stage: 'Enquiry', project, created: today })),
  visits: [{ id: 'V1', when: today, lead: 'VisitPerson', leadId: 'L1', project, exec: 'Admin', status: 'Scheduled' }],
  tasks: [{ id: 'T1', title: 'CallPerson', kind: 'call', leadId: 'L1', exec: 'Admin', start: today, status: 'Open' }, { id: 'T2', title: 'ArchivedLeadTask', kind: 'call', leadId: 'LA', exec: 'Admin', start: today, status: 'Open' }],
  payments: [{ id: 'P1', booking: 'D1', customer: 'PayPerson', milestone: 'Booking', due: '2026-01-01', amount: 777000, paid: 0, status: 'Overdue' }],
  inventory: [{ id: 'U1', unitNo: 'V-1', project, status: 'Available', plotArea: 2400, config: '4 BHK' }],
}

const documentsWith = (loaded: readonly string[], roleId = 'admin') => ({
  ...Object.fromEntries(DOCUMENT_IDS.map(id => [id, DOCUMENT_SPECS[id].empty])),
  access: { roles: [], users: [], overrides: roleId === 'admin' ? {} : { [ADMIN]: { roleId } }, removed: [] },
  ...Object.fromEntries(RECORD_IDS.map(id => [id, loaded.includes(id) ? RECORD_STORES[id].fromRemote({ added: ROWS[id] }) : RECORD_STORES[id].empty])),
})

const render = (hash: string, options: { rows?: readonly string[]; loaded?: readonly string[]; roleId?: string; documents?: object } = {}) => new Promise<string>((resolve, reject) => {
  const loaded = options.loaded ?? RECORD_IDS
  state.documents = { ...documentsWith(options.rows ?? loaded, options.roleId), ...options.documents }
  state.loaded = new Set(loaded)
  state.needed = []
  vi.stubGlobal('location', { hash: '#/' + hash, reload: () => undefined })
  let html = ''
  const sink = new Writable({ write(chunk, _encoding, done) { html += chunk; done() }, final(done) { resolve(html); done() } })
  const props = { email: ADMIN, onSignOut: () => Promise.resolve(), onLinkGoogle: null, passwordOnly: false, onSetOwnLogin: () => Promise.resolve('') }
  const stream = renderToPipeableStream(createElement(App, props), { onAllReady: () => void stream.pipe(sink), onError: reject })
})
// Suspense ids and React useId values differ between renders without any difference on screen.
const visible = (html: string) => html.replace(/<script>.*?<\/script>/gs, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')

beforeAll(() => {
  const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('sessionStorage', storage)
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }), addEventListener: () => undefined, removeEventListener: () => undefined, location: { hash: '' }, localStorage: storage })
  vi.useFakeTimers({ now: new Date(), toFake: ['Date'] })
})
afterAll(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const PAGES = [
  ...Object.keys(PAGE_LABELS).filter(page => page !== 'gre-desk' && page !== 'settings'),
  'settings', ...SETTINGS_TABS.map(tab => 'settings/' + tab.id), 'settings/crm/forms', 'settings/crm/finance',
  'leads/L1', 'leads/L60', 'leads/LA', 'deals/D1', 'inventory/U1', 'my-hr/kpis', 'my-hr/approvals', 'hr-employees/emp1/salary', 'meta/ads',
]

describe('R1.3 each page draws the same with only what pageNeeds opens as with everything loaded', () => {
  it.each(PAGES)('%s', async hash => {
    const all = visible(await render(hash))
    const needs = state.needed[state.needed.length - 1]
    expect(visible(await render(hash, { rows: needs, loaded: needs }))).toBe(all)
  }, 60000)
  it.each(ROLES.filter(role => role.id !== 'gre-desk').map(role => [role.id, role.home] as const))('home page of %s (%s)', async (roleId, home) => {
    const all = visible(await render('', { roleId }))
    const needs = state.needed[state.needed.length - 1]
    expect([...needs].sort()).toEqual([...pageNeeds(resolveLegacyPage(home as PageId))].sort())
    expect(visible(await render('', { roleId, rows: needs, loaded: needs }))).toBe(all)
  }, 60000)
  it.each([['collections-overview', 'accounts', 'payments'], ['my-day', 'executive', 'tasks'], ['settings/users', 'admin', 'deals'], ['inventory', 'admin', 'inventory']])('the comparison notices when %s (%s) lacks %s', async (hash, roleId, missing) => {
    const all = visible(await render(hash, { roleId }))
    expect(visible(await render(hash, { roleId, rows: RECORD_IDS.filter(id => id !== missing) }))).not.toBe(all)
  }, 60000)
})

describe('R1.3 nothing is claimed before the rows arrive', () => {
  it.each(['leads/L1', 'leads/L60', 'deals/D1', 'inventory/U1'])('%s opened by link shows a skeleton, never "not found"', async hash => {
    const html = await render(hash, { loaded: [] })
    expect(html).not.toMatch(/not found|No access/i)
    expect(html).toContain('aria-busy')
  }, 60000)
  it.each(['dashboard', 'my-day', 'collections-overview', 'team', 'whatsapp', 'settings/users', 'settings/data', 'settings/statuses', 'hr-performance'])('%s shows a skeleton, not totals', async hash => {
    const html = await render(hash, { loaded: [], roleId: ['my-day', 'collections-overview'].includes(hash) ? (hash === 'my-day' ? 'executive' : 'accounts') : 'admin' })
    expect(html).toContain('aria-busy')
    expect(html).not.toMatch(/Export|Import|Overdue/)
  }, 60000)
  it.each(['leads', 'deals', 'visits', 'inventory', 'payments', 'tasks'])('%s does not say it is empty', async hash => {
    const text = visible(await render(hash, { loaded: [] }))
    expect(text.match(/.{0,30}(No (?!tags)[a-z ]{1,20} yet|Nothing here|matches these filters).{0,20}/g) ?? []).toEqual([])
  }, 60000)
  it.each(['leads', 'deals', 'visits', 'payments'])('%s does not show a zero count in its top bar', async hash => {
    expect(await render(hash, { loaded: [] })).not.toMatch(/<span class="count">0<\/span>/)
  }, 60000)
  // The New form checks duplicate phone and email against the rows it was given.
  it('New lead is not offered while leads are still loading', async () => {
    const buttons = (await render('leads', { loaded: [] })).match(/<button[^>]*class="btn pri"[^>]*>.*?<\/button>/g) ?? []
    expect(buttons.filter(button => button.endsWith('New</button>') && !/ disabled/.test(button))).toEqual([])
  }, 60000)
  it('a task of an archived lead does not appear while leads are still loading', async () => {
    expect(await render('tasks', { loaded: ['tasks', 'visits', 'deals', 'inventory'] })).not.toContain('ArchivedLeadTask')
  }, 60000)
})

describe('R1.2 long lists', () => {
  it('leads: 50 rows drawn, the full count shown, archived left out', async () => {
    const html = await render('leads')
    expect(html.match(/aria-label="Select LeadPerson/g)).toHaveLength(50)
    expect(html).toContain('Load more (10 left)')
    expect(html).toContain('<span class="count">60</span>')
    expect(html).not.toContain('ArchivedPerson')
  }, 60000)
  it('deals board: 50 cards in the column, the full count and total', async () => {
    const html = await render('deals')
    expect(html.match(/DealPerson/g)).toHaveLength(50)
    expect(html).toContain('Load more (5 left)')
    expect(html).toContain('<span class="count">55</span>')
    expect(html).toContain(`<span class="sum">${inrShort(5500000)}</span>`)
  }, 60000)
  it('a record past row 50 opens by link', async () => {
    const html = await render('leads/L60')
    expect(html).toContain('LeadPerson60')
    expect(html).not.toContain('not found')
  }, 60000)
})

describe('a charge row is named by the admin label of its type', () => {
  const charge = { id: 'C1', booking: 'D1', customer: 'ChargePerson', kind: 'charge', chargeType: 'Legal', milestone: 'Legal', due: '2026-01-01', amount: 5000, paid: 0, status: 'Overdue' }
  const settings = DOCUMENT_SPECS.crm_settings.empty
  const typed = (id: string, label: string) => ({ crm_settings: { ...settings, lists: { ...settings.lists, chargeTypes: [{ id, label, active: true, taxable: true }] } } })
  const named = typed('Legal', 'Advocate fee')
  beforeAll(() => { ROWS.payments.push(charge) })
  afterAll(() => { ROWS.payments.pop() })
  it.each([['payments', 'accounts'], ['collections-overview', 'accounts']])('%s', async (hash, roleId) => {
    expect(visible(await render(hash, { roleId, documents: named }))).toContain('Advocate fee')
  })
  it('a removed type shows its id', async () => {
    expect(visible(await render('payments', { roleId: 'accounts', documents: typed('Other', 'Other') }))).toContain('Legal')
  })
})
