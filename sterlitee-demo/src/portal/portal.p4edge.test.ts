import { createElement as h } from 'react'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// U11, Ur1/Ur2 edges. No jsdom: the react mock seeds useState slots by call order and records setter calls; with
// hooks.bare a hook can be called outside a component (useState returns the seed, useEffect runs at once).
const hooks = vi.hoisted(() => ({
  seed: null as null | ((init: unknown, index: number) => unknown),
  index: 0,
  bare: false,
  sets: [] as { index: number; value: unknown }[],
  buttons: [] as Record<string, any>[],
  authListener: null as null | ((user: unknown) => void),
  store: {} as Record<string, Record<string, unknown>[]>,
  queries: [] as { name: string; filters: [string, string, unknown][] }[],
  calls: [] as { name: string; data: unknown }[],
  reply: null as null | Error,
  config: undefined as undefined | null | Error | Record<string, unknown>,
}))
vi.mock('react', async importOriginal => {
  const real = await importOriginal<typeof import('react')>()
  return {
    ...real,
    default: real,
    useEffect: (effect: () => unknown) => { if (hooks.bare) effect() },
    useState: (init: unknown) => {
      const index = hooks.index++
      const value = hooks.seed ? hooks.seed(init, index) : init
      const setter = (next: unknown) => { hooks.sets.push({ index, value: next }) }
      return hooks.bare ? [value, setter] : [real.useState(value)[0], setter]
    },
  }
})
vi.mock('../firebase', () => ({ app: { options: { storageBucket: 'bucket.test' } }, auth: {}, db: {}, functions: {} }))
vi.mock('firebase/auth', () => ({
  isSignInWithEmailLink: () => false,
  onAuthStateChanged: (_auth: unknown, listener: (user: unknown) => void) => { hooks.authListener = listener; return () => undefined },
  sendSignInLinkToEmail: vi.fn(), signInWithEmailAndPassword: vi.fn(), signInWithEmailLink: vi.fn(), signOut: vi.fn(),
}))
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, ...path: string[]) => ({ path: path.join('/') }),
  getDoc: async (ref: { path: string }) => {
    hooks.queries.push({ name: ref.path, filters: [] })
    const config = hooks.config
    if (config instanceof Error) throw config
    return { exists: () => !!config, data: () => config ?? undefined }
  },
  collection: (_db: unknown, name: string) => ({ name }),
  where: (field: string, op: string, value: unknown) => [field, op, value],
  query: (source: { name: string }, ...filters: [string, string, unknown][]) => ({ name: source.name, filters }),
  getDocs: async (target: { name: string; filters: [string, string, unknown][] }) => {
    hooks.queries.push(target)
    const rows = (hooks.store[target.name] ?? []).filter(row => target.filters.every(([field, , value]) => row[field] === value))
    return { docs: rows.map(({ id, ...data }) => ({ id, data: () => data })) }
  },
}))
vi.mock('firebase/functions', () => ({
  httpsCallable: (_functions: unknown, name: string) => async (data: unknown) => { hooks.calls.push({ name, data }); if (hooks.reply) throw hooks.reply; return { data: { ok: true } } },
}))
vi.mock('../ui/Button', async importOriginal => {
  const real = await importOriginal<typeof import('../ui/Button')>()
  return { ...real, Button: (props: Record<string, any>) => { hooks.buttons.push(props); return real.Button(props as never) } }
})
const storage = new Map<string, string>()
vi.stubGlobal('window', {
  location: { href: 'https://crm.test/#/portal', hash: '#/portal', origin: 'https://crm.test', pathname: '/' },
  localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => void storage.set(key, value), removeItem: (key: string) => void storage.delete(key) },
})

const client = await import('./portalClient')
const { PortalApp } = await import('./PortalApp')
const { ROLES, MODULES, PAGE_LABELS, canView } = await import('../auth/roles')
const { tabsFor } = await import('../nav')
const { buildDirectory, roleForUser, roleFromForm, sanitizeAccessData, EMPTY_DATA } = await import('../auth/directory')
const { DEFAULT_LISTS } = await import('../../functions/src/crm/listsLib')
const { inr } = await import('../data/util')

type Data = Awaited<ReturnType<typeof client.loadPortalData>>
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const role = (id: string) => ROLES.find(item => item.id === id)!
const empty = (): Data => ({ bookings: [], receipts: [], demands: [], documents: [], services: [], designChanges: [] })
// PortalApp useState order: auth state, error, linkSent | Home: tab, data, failed, attempt | ServiceTab: bookingId, categories, chosen, description, busy, message.
const SLOT = { auth: 0, tab: 3, data: 4, failed: 5, bookingId: 7, categories: 8, chosen: 9, description: 10, busy: 11, message: 12 } as const
const CATEGORIES = DEFAULT_LISTS.serviceCategories.map(item => ({ value: item.id, label: item.label }))
type Slots = Partial<Record<keyof typeof SLOT, unknown>>
const signedIn = { status: 'signedIn', email: 'asha@buyer.com', customerId: 'C1' }
const render = (slots: Slots) => {
  hooks.index = 0
  hooks.buttons = []
  hooks.sets = []
  hooks.seed = (init, index) => { const entry = Object.entries(SLOT).find(([, slot]) => slot === index); return entry && entry[0] in slots ? slots[entry[0] as keyof typeof SLOT] : init }
  return renderToStaticMarkup(h(PortalApp))
}
const portalHtml = (tab: string, data: Data, extra: Slots = {}) => render({ auth: signedIn, tab, data, ...extra })
const button = (label: string) => hooks.buttons.find(props => String(props.children) === label)
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

beforeEach(() => { hooks.seed = null; hooks.index = 0; hooks.bare = false; hooks.sets = []; hooks.buttons = []; hooks.store = {}; hooks.queries = []; hooks.calls = []; hooks.reply = null; hooks.config = undefined; hooks.authListener = null; storage.clear() })

describe('Ur1/Ur2 routes and module grants', () => {
  const PAGES = ['bookings', 'receivables', 'service'] as const
  it('the three pages are known page ids with labels and grantable modules', () => {
    for (const page of PAGES) { expect(PAGE_LABELS[page]).toBeTruthy(); expect(MODULES).toContain(page) }
  })
  it('admin, manager and accounts see all three', () => {
    for (const id of ['admin', 'manager', 'accounts']) for (const page of PAGES) expect(canView(role(id), page), `${id} ${page}`).toBe(true)
  })
  it('an executive sees bookings and service, not receivables', () => {
    expect(canView(role('executive'), 'bookings')).toBe(true)
    expect(canView(role('executive'), 'service')).toBe(true)
    expect(canView(role('executive'), 'receivables')).toBe(false)
  })
  it('hr and the GRE desk see none of them, and no role can create on them', () => {
    for (const id of ['hr', 'gre-desk']) for (const page of PAGES) expect(canView(role(id), page)).toBe(false)
    for (const item of ROLES) for (const page of PAGES) expect(item.create.includes(page), `${item.id} ${page}`).toBe(false)
  })
  it('App routes all three hashes and lists them in the workspace nav', () => {
    const app = read('../App.tsx')
    for (const page of PAGES) {
      expect(app).toContain(`{ id: '${page}', label:`)
      expect(app).toMatch(new RegExp(`allowed && pageBase === '${page}' && <`))
    }
    expect(app).toMatch(/navItems\(\[[^\]]*'bookings', 'receivables', 'service'/)
  })
  it('an admin-granted module shows the page and the tab to a custom role; removing it hides both', () => {
    const levels = { bookings: 'view', receivables: 'edit', service: 'view' } as Record<string, 'view' | 'edit'>
    const granted = roleFromForm({ label: 'Collections desk', description: '', home: 'receivables', levels, ownOnly: false }, 'collections-desk')
    const data = sanitizeAccessData({ ...EMPTY_DATA, roles: [granted], users: [{ name: 'Ravi', email: 'ravi@example.com', roleId: 'collections-desk', status: 'Active' }] })
    const directory = buildDirectory(data)
    const custom = roleForUser(directory, directory.users.find(user => user.email === 'ravi@example.com')!)
    for (const page of PAGES) expect(canView(custom, page), page).toBe(true)
    // my-hr is self-service for everyone and sits ahead of the phase 4 pages in TAB_PRIORITY.
    expect(tabsFor(custom)).toEqual(['receivables', 'my-hr', 'bookings', 'service'])

    const removed = roleFromForm({ label: 'Collections desk', description: '', home: 'receivables', levels: { receivables: 'edit' }, ownOnly: false }, 'collections-desk')
    const after = buildDirectory(sanitizeAccessData({ ...data, roles: [removed] }))
    const trimmed = roleForUser(after, after.users.find(user => user.email === 'ravi@example.com')!)
    expect(canView(trimmed, 'bookings')).toBe(false)
    expect(canView(trimmed, 'service')).toBe(false)
    expect(tabsFor(trimmed)).toEqual(['receivables', 'my-hr'])
  })
  it('a stored role naming an unknown page keeps only real modules', () => {
    const data = sanitizeAccessData({ roles: [{ id: 'x', label: 'X', home: 'bookings', view: ['bookings', 'portal', 'service', 'receivables-x'], create: [] }] })
    expect(data.roles[0].view).toEqual(['bookings', 'service'])
  })
})

describe('U11 PortalGate (main.tsx)', () => {
  const main = read('../main.tsx')
  it('#/portal and #/portal/... are portal hashes; near misses are not', () => {
    for (const hash of ['#/portal', '#/portal/', '#/portal/receipts']) expect(client.isPortalHash(hash), hash).toBe(true)
    for (const hash of ['#/portals', '#/Portal', '#portal', '#/leads', '#/bookings', '#/portal?x=1', '/portal', '']) expect(client.isPortalHash(hash), hash).toBe(false)
  })
  it('a portal token stays in the portal whatever the hash: the claim is checked before the hash and before Root', () => {
    expect(main).toMatch(/if \(portalToken === null\) return null\n\s*if \(portalToken \|\| isPortalHash\(hash\)\) return <Suspense fallback=\{null\}><PortalApp \/><\/Suspense>/)
    expect(main).toMatch(/<PortalGate><Root \/><\/PortalGate>/)
    const gate = main.slice(main.indexOf('function PortalGate'), main.indexOf('createRoot('))
    expect(gate.indexOf('portalToken ||')).toBeLessThan(gate.indexOf('return <>{children}</>'))
  })
  it('the hash is followed live (hashchange), so typing #/leads re-runs the gate but the claim still wins', () => {
    expect(main).toMatch(/addEventListener\('hashchange'/)
  })
  it('portalClaim: only a non-empty string claim counts; no user, missing, empty or non-string claims are not portal', async () => {
    const user = (claims: Record<string, unknown>) => ({ getIdTokenResult: async () => ({ claims }) }) as never
    expect(await client.portalClaim(null)).toBe('')
    expect(await client.portalClaim(user({}))).toBe('')
    expect(await client.portalClaim(user({ portalCustomerId: '' }))).toBe('')
    expect(await client.portalClaim(user({ portalCustomerId: 7 }))).toBe('')
    expect(await client.portalClaim(user({ portalCustomerId: 'C1' }))).toBe('C1')
  })
  it('usePortalClaim reports a portal token as true and a staff token as false', async () => {
    hooks.bare = true
    hooks.index = 0
    client.usePortalClaim()
    hooks.authListener!({ getIdTokenResult: async () => ({ claims: { portalCustomerId: 'C1' } }) })
    hooks.authListener!({ getIdTokenResult: async () => ({ claims: {} }) })
    await flush()
    expect(hooks.sets.map(set => set.value)).toEqual([true, false])
  })
  // BUG (low): portalClient.ts:28 maps a failed getIdTokenResult (token refresh offline/expired) to false, so the gate renders
  // the staff app for a portal user on any non-portal hash. Rules still deny data, but the AC says a portal token never reaches it.
  // Fix: fail closed, e.g. `() => setPortal(true)` (the portal then shows sign-in), or keep null and retry.
  it('a claim lookup that fails does not send the user to the staff app', async () => {
    hooks.bare = true
    hooks.index = 0
    client.usePortalClaim()
    hooks.authListener!({ getIdTokenResult: async () => { throw new Error('network') } })
    await flush()
    expect(hooks.sets.map(set => set.value)).not.toContain(false)
  })
  it('a staff user at #/portal gets the portal "not a customer account" screen with Sign out, never staff navigation', () => {
    const html = render({ auth: { status: 'notPortal', email: 'boss@example.com' } })
    expect(html).toContain('boss@example.com is not a customer account')
    expect(html).toContain('Sign out')
    expect(html).not.toMatch(/href="#\/(leads|bookings|dashboard|receivables)/)
  })
  it('signed out at #/portal shows sign-in by password and by email link', () => {
    const html = render({ auth: { status: 'signedOut' } })
    expect(html).toContain('type="password"')
    expect(html).toContain('Email me a sign-in link')
  })
  it('the portal home mounts no staff navigation or links to staff pages', () => {
    const html = portalHtml('bookings', empty())
    expect(html).not.toMatch(/href="#\/(?!portal)/)
    expect(html).toContain('role="tablist"')
  })
})

describe('U11 portal reads', () => {
  it('every query carries customerId == the claim; documents add portalVisible == true and archived == false', async () => {
    await client.loadPortalData('C1')
    expect(hooks.queries).toHaveLength(6)
    for (const entry of hooks.queries) expect(entry.filters, entry.name).toContainEqual(['customerId', '==', 'C1'])
    const documents = hooks.queries.find(entry => entry.name === 'crm_documents')!
    expect(documents.filters).toEqual(expect.arrayContaining([['portalVisible', '==', true], ['archived', '==', false]]))
    expect(hooks.queries.map(entry => entry.name).sort()).toEqual(['crm_bookings', 'crm_demands', 'crm_design_changes', 'crm_documents', 'crm_receipts', 'crm_service_requests'])
  })
  it('never reads crm_payments or crm_customers lists', async () => {
    await client.loadPortalData('C1')
    expect(hooks.queries.map(entry => entry.name)).not.toContain('crm_payments')
    expect(hooks.queries.map(entry => entry.name)).not.toContain('crm_customers')
  })
  it("another customer's rows, hidden and archived documents never come back", async () => {
    hooks.store = {
      crm_bookings: [{ id: 'B1', customerId: 'C1' }, { id: 'B2', customerId: 'C2' }, { id: 'B3', customerId: 'C1', archived: true }],
      crm_documents: [{ id: 'D1', customerId: 'C1', portalVisible: true, archived: false }, { id: 'D2', customerId: 'C1', portalVisible: false, archived: false }, { id: 'D3', customerId: 'C1', portalVisible: true, archived: true }, { id: 'D4', customerId: 'C2', portalVisible: true, archived: false }],
    }
    const data = await client.loadPortalData('C1')
    expect(data.bookings.map(row => row.id)).toEqual(['B1'])
    expect(data.documents.map(row => row.id)).toEqual(['D1'])
  })
  it('opening-balance receipts are counted in the summary but not listed', () => {
    const data = { ...empty(), bookings: [{ id: 'B1', agreedValuePaise: 100000 }], receipts: [{ id: 'R1', bookingId: 'B1', status: 'active', amountPaise: 30000, opening: true }, { id: 'R2', bookingId: 'B1', status: 'active', amountPaise: 20000 }, { id: 'R3', bookingId: 'B1', status: 'cancelled', amountPaise: 99999 }] }
    expect(client.scheduleSummary(data, 'B1')).toMatchObject({ receivedPaise: 50000, balancePaise: 50000 })
    expect(client.visibleReceipts(data).map(row => row.id)).toEqual(['R2', 'R3'])
  })
  it('documentUrl percent-encodes the path and token so neither can add query parameters', () => {
    expect(client.documentUrl({ id: 'D', pdfPath: 'crm-documents/B1/a b&c.pdf', pdfToken: 't&alt=x' })).toBe('https://firebasestorage.googleapis.com/v0/b/bucket.test/o/crm-documents%2FB1%2Fa%20b%26c.pdf?alt=media&token=t%26alt%3Dx')
  })
})

describe('U11 portal tabs and display', () => {
  const evil = '<img src=x onerror=alert(1)>'
  const data = (): Data => ({
    bookings: [{ id: 'B1', number: evil, bookedOn: '2026-12-19T20:00:00.000Z', agreedValuePaise: 4293248000, status: 'Booked' }],
    receipts: [{ id: 'R1', bookingId: 'B1', number: 'RCT/26/0001', receivedOn: '2026-12-19', amountPaise: 10000050, mode: evil, status: 'active' }],
    demands: [{ id: 'DM1', bookingId: 'B1', status: 'open', dueOn: '2027-01-10', amountPaise: 50000000 }],
    documents: [{ id: 'D1', kind: evil, number: 'AL/1', issuedAt: Date.parse('2026-12-19T20:00:00.000Z'), pdfPath: 'p.pdf', pdfToken: 'tok' }],
    services: [{ id: 'S1', number: 'SR-1', category: evil, createdAt: { seconds: Date.parse('2026-12-19T20:00:00.000Z') / 1000 }, status: 'open' }],
    designChanges: [],
  })
  it('there are exactly five tabs: bookings, payments, receipts, documents, service', () => {
    const html = portalHtml('bookings', data())
    const tabs = [...html.matchAll(/role="tab"[^>]*>(?:<[^>]+>)*([^<]+)/g)].map(match => match[1])
    expect(tabs).toEqual(['Bookings', 'Payments', 'Receipts', 'Documents', 'Service'])
  })
  it('HTML in customer data is escaped on every tab', () => {
    for (const tab of ['bookings', 'receipts', 'documents', 'service']) {
      const html = portalHtml(tab, data())
      expect(html, tab).not.toContain('<img')
      expect(html, tab).toContain('&lt;img src=x onerror=alert(1)&gt;')
    }
  })
  it('money uses Indian grouping with the rupee sign; whole rupees match inr()', () => {
    expect(portalHtml('bookings', data())).toContain(inr(42932480))
    expect(portalHtml('payments', { ...data(), balances: { B1: 60000000 } })).toContain('₹5,00,000')
  })
  it('a receipt with paise shows them rather than rounding (inrExact), so money is never misstated', () => {
    expect(portalHtml('receipts', data())).toContain('₹1,00,000.50')
  })
  it('dates are shown in IST: 20:00 UTC on 19 Dec is 20 Dec in India', () => {
    expect(portalHtml('bookings', data())).toContain('20 Dec 2026')
    expect(portalHtml('documents', data())).toContain('20 Dec 2026')
    expect(portalHtml('service', data())).toContain('20 Dec 2026')
    expect(portalHtml('receipts', data())).toContain('19 Dec 2026')
  })
  it('Pay online is rendered disabled on every booking summary', () => {
    const many = { ...data(), bookings: [...data().bookings, { id: 'B2', number: 'BK-2', agreedValuePaise: 0 }] }
    const html = portalHtml('payments', many)
    const buttons = html.match(/<button[^>]*><span class="ds-btn-label">Pay online<\/span><\/button>/g) ?? []
    expect(buttons).toHaveLength(2)
    for (const tag of buttons) expect(tag).toContain('disabled=""')
  })
  it('the download link is only offered when both pdfPath and pdfToken exist', () => {
    const rows = { ...empty(), documents: [{ id: 'D1', kind: 'Allotment', pdfPath: 'p.pdf', pdfToken: '' }] }
    expect(portalHtml('documents', rows)).not.toContain('Download')
    expect(portalHtml('documents', data())).toContain('Download')
  })
  it('a failed load shows the retry state, not stale or empty data', () => {
    const html = render({ auth: signedIn, failed: true, data: data() })
    expect(html).toContain('Could not load your records.')
    expect(html).not.toContain('RCT/26/0001')
  })
})

describe('U11 service requests and quotes', () => {
  const base = (): Data => ({ ...empty(), bookings: [{ id: 'B1', number: 'BK-1' }] })
  const service = (extra: Slots = {}, data: Data = base()) => portalHtml('service', data, { categories: CATEGORIES, ...extra })
  it('the category picker offers exactly the loaded categories', () => {
    const html = service({ categories: [{ value: 'Lift', label: 'Lift' }, { value: 'Paint', label: 'Paint & <b>' }] })
    expect((html.match(/<option /g) ?? []).length).toBe(2)
    expect(html).toContain('value="Lift"')
    expect(html).toContain('Paint &amp; &lt;b&gt;')
    expect(html).not.toContain('value="Plumbing"')
  })
  it('loadServiceCategories: the published admin list wins; missing doc, non-array or a read error fall back to the defaults', async () => {
    hooks.config = { serviceCategories: [{ id: 'Lift', label: 'Lift' }, { id: 7, label: 'bad' }, null, { id: 'NoLabel' }] }
    expect(await client.loadServiceCategories()).toEqual([{ value: 'Lift', label: 'Lift' }, { value: 'NoLabel', label: 'NoLabel' }])
    expect(hooks.queries[hooks.queries.length - 1]?.name).toBe('portal_config/public')
    for (const config of [null, { serviceCategories: 'Plumbing' }, new Error('offline')]) {
      hooks.config = config
      expect(await client.loadServiceCategories(), String(config)).toEqual(CATEGORIES)
    }
  })
  it('an empty published list gives no category, and Raise request stays disabled', async () => {
    hooks.config = { serviceCategories: [] }
    expect(await client.loadServiceCategories()).toEqual([])
    service({ categories: [], description: 'Leaking tap' })
    expect(button('Raise request')!.disabled).toBe(true)
  })
  it('Raise request is disabled for a blank or whitespace-only description', () => {
    for (const description of ['', '   ', '\n\t']) {
      service({ description })
      expect(button('Raise request')!.disabled, JSON.stringify(description)).toBe(true)
    }
    service({ description: 'Leaking tap' })
    expect(button('Raise request')!.disabled).toBe(false)
  })
  it('no booking means no form', () => {
    const html = service({}, empty())
    expect(html).toContain('You need a booking before you can raise a request.')
    expect(button('Raise request')).toBeUndefined()
  })
  it('raiseServiceRequest goes through serviceCreate with booking, category and description only', async () => {
    await client.raiseServiceRequest('B1', 'Plumbing', 'Leak')
    expect(hooks.calls).toEqual([{ name: 'serviceCreate', data: { bookingId: 'B1', category: 'Plumbing', description: 'Leak' } }])
  })
  // BUG (low, server is the backstop: serviceRequests.ts:45-47 refuses it): portalClient.ts:87 sends any category and any description,
  // so an invalid category or a blank description reaches the callable. Fix: in raiseServiceRequest, reject when the category is not one
  // of the loaded categories (loadServiceCategories) or description.trim() is empty, before calling.
  it('an invalid category is refused in the client without a call', async () => {
    await expect(client.raiseServiceRequest('B1', 'not-a-category', 'Leak')).rejects.toThrow()
    expect(hooks.calls).toEqual([])
  })
  it('a blank description is refused in the client without a call', async () => {
    await expect(client.raiseServiceRequest('B1', 'Plumbing', '   ')).rejects.toThrow()
    expect(hooks.calls).toEqual([])
  })
  it('only a pending (quoted) design change offers Approve and Decline', () => {
    const changes = ['requested', 'quoted', 'approved', 'rejected', 'cancelled'].map(status => ({ id: `X-${status}`, status, request: `ask ${status}`, quotePaise: 100000 }))
    const html = service({}, { ...base(), designChanges: changes })
    expect((html.match(/Approve quote/g) ?? []).length).toBe(1)
    expect(html).toContain('ask quoted')
    for (const status of ['requested', 'approved', 'rejected', 'cancelled']) expect(html).not.toContain(`ask ${status}`)
  })
  it('Approve and Decline call designChangeRespond with approve or reject for that id and report the result', async () => {
    const quote = { ...base(), designChanges: [{ id: 'X1', status: 'quoted', request: 'Extra window', quotePaise: 2500000 }] }
    service({}, quote)
    button('Approve quote')!.onClick()
    await flush()
    service({}, quote)
    button('Decline')!.onClick()
    await flush()
    expect(hooks.calls).toEqual([{ name: 'designChangeRespond', data: { id: 'X1', decision: 'approve' } }, { name: 'designChangeRespond', data: { id: 'X1', decision: 'reject' } }])
  })
  it('a server refusal on a quote shows its message', async () => {
    hooks.reply = new Error('This quote is no longer open')
    service({}, { ...base(), designChanges: [{ id: 'X1', status: 'quoted' }] })
    button('Approve quote')!.onClick()
    await flush()
    expect(hooks.sets).toContainEqual({ index: SLOT.message, value: { tone: 'bad', text: 'This quote is no longer open' } })
  })
  it('the quote amount uses rupees from paise', () => {
    expect(service({}, { ...base(), designChanges: [{ id: 'X1', status: 'quoted', quotePaise: 2500000 }] })).toContain('₹25,000')
  })
  // BUG (low): PortalApp.tsx:125 gives Approve only busy={busy === `a${id}`}, never disabled={!!busy} like Decline (line 126), so
  // Approve stays clickable while a Decline or a request is in flight and two opposite decisions can be sent.
  // Fix: <Button variant="primary" disabled={!!busy} busy={busy === `a${change.id}`} ...>.
  it('while another portal action is busy, Approve is disabled too', () => {
    service({ busy: 'rX1' }, { ...base(), designChanges: [{ id: 'X1', status: 'quoted' }] })
    expect(button('Decline')!.disabled).toBe(true)
    expect(button('Approve quote')!.disabled || button('Approve quote')!.busy).toBe(true)
  })
})

describe('U11 portal.css', () => {
  const css = read('./portal.css')
  it('has no raw colours: no hex, rgb(), rgba(), hsl() or named colour values', () => {
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).not.toMatch(/\b(rgba?|hsla?)\(/i)
    expect(css).not.toMatch(/(?:^|[;{])\s*(?:color|background(?:-color)?|border(?:-color)?|fill|stroke)\s*:\s*(?!var\()[a-z]+\s*[;}]/i)
  })
  it('every colour, spacing and font-size value is a token', () => {
    for (const [, prop, value] of css.matchAll(/(color|background|gap|padding|margin|font-size)\s*:\s*([^;}]+)/g)) {
      if (value.trim() === '0' || /^0 auto$/.test(value.trim())) continue
      expect(value, prop).toMatch(/^var\(--[a-z0-9-]+\)$/)
    }
  })
})

describe('the buyer balance tile', () => {
  const data = (balances?: Data['balances']): Data => ({ ...empty(), bookings: [{ id: 'B1', agreedValuePaise: 10000000 }], receipts: [{ id: 'R1', bookingId: 'B1', status: 'active', amountPaise: 2000000 }], ...(balances ? { balances } : {}) })
  it('shows the server figure with GST and names the other two plainly', () => {
    const html = portalHtml('payments', data({ B1: 8500000 }))
    for (const label of ['Agreed value, before GST', 'Paid so far, including GST', 'Balance to pay, including GST']) expect(html).toContain(label)
    expect(html).toContain('₹85,000')
    expect(html).not.toContain('₹80,000')
  })
  it('says what is held as an advance under the balance', () => {
    const held = data({ B1: 8500000 })
    held.receipts = [{ ...held.receipts[0], advancePaise: 500000, advanceLeftPaise: 300000 }]
    expect(portalHtml('payments', held)).toContain('₹3,000 received and not yet set against an instalment')
    expect(portalHtml('payments', data({ B1: 8500000 }))).not.toContain('not yet set against')
  })
  it('shows a dash, not a guess, when the server figure is missing', () => {
    expect(portalHtml('payments', data())).toContain('>—</strong>')
  })
})
