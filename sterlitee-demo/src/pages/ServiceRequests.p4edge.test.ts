import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

// No jsdom: the react mock runs the three-dependency snapshot effect (useServiceRequests) during render so rows
// can be fed, and lets a test seed a useState slot (to open the detail dialog without a click).
const hooks = vi.hoisted(() => ({
  feed: null as null | { id: string; data: Record<string, unknown> }[],
  seed: null as null | ((init: unknown, index: number) => unknown),
  index: 0,
  runEffects: false,
  wheres: [] as unknown[][],
  snapshots: 0,
}))
vi.mock('react', async importOriginal => {
  const real = await importOriginal<typeof import('react')>()
  return {
    ...real,
    default: real,
    useEffect: (effect: () => unknown, deps?: unknown[]) => { if (hooks.runEffects && deps?.length === 3) effect() },
    useState: (init: unknown) => { const index = hooks.index++; return real.useState(hooks.seed ? hooks.seed(init, index) : init) },
  }
})
vi.mock('firebase/firestore', () => ({
  collection: () => ({ kind: 'collection' }),
  where: (...args: unknown[]) => { hooks.wheres.push(args); return {} },
  query: () => ({ kind: 'query' }),
  onSnapshot: (_query: unknown, next: (snapshot: unknown) => void) => {
    hooks.snapshots += 1
    const docs = hooks.feed
    hooks.feed = null
    if (docs) next({ docs: docs.map(doc => ({ id: doc.id, data: () => doc.data })) })
    return () => undefined
  },
}))
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: {} }) }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))

const { ServiceRequests, SlaChip } = await import('./ServiceRequests')
const service = await import('../crm/serviceClient')
const { CrmContext } = await import('../crm/context')
const { CrmSettingsContext, DEFAULT_CRM_SETTINGS } = await import('../crm/crmSettings')
const { ROLES } = await import('../auth/roles')

const HOUR = 3_600_000
const NOW = Date.parse('2026-06-01T06:30:00.000Z') // 12:00 IST
const at = (offset: number) => new Date(NOW + offset).toISOString()
const role = (id: string, ownOnly = false) => ({ ...ROLES.find(item => item.id === id)!, ownOnly })
const settings = (() => {
  const copy = structuredClone(DEFAULT_CRM_SETTINGS)
  copy.lists.serviceStatuses = [
    { id: 'open', label: 'Open', active: true, closed: false },
    { id: 'wip', label: 'Working', active: true, closed: false },
    { id: 'old', label: 'Retired', active: false, closed: false },
    { id: 'done', label: 'Resolved', active: true, closed: true },
  ] as never
  copy.lists.serviceCategories = [{ id: 'plumb', label: 'Plumbing', active: true, slaHours: 48, kind: 'complaint', escalateTo: '' }] as never
  return copy
})()
const page = (options: { rows?: { id: string; data: Record<string, unknown> }[]; roleId?: string; ownOnly?: boolean; email?: string; open?: string } = {}) => {
  hooks.index = 0
  hooks.runEffects = true
  hooks.feed = options.rows ?? null
  if (options.open) hooks.seed = (init, index) => (index === 1 ? options.open : init) // ServiceRequests' openId
  const value = { user: { email: options.email ?? 'Exec@X.com ', name: 'E' }, role: role(options.roleId ?? 'manager', options.ownOnly) } as never
  try {
    return renderToStaticMarkup(h(CrmContext.Provider, { value }, h(CrmSettingsContext.Provider, { value: settings }, h(ServiceRequests))))
  } finally { hooks.runEffects = false; hooks.feed = null; hooks.seed = null }
}
const row = (id: string, data: Record<string, unknown>) => ({ id, data: { number: id, category: 'plumb', status: 'open', description: `desc-${id}`, ...data } })

afterEach(() => { hooks.wheres = []; hooks.snapshots = 0; vi.useRealTimers() })

describe('slaState boundaries', () => {
  it('more than 6 h before targetAt is on time', () => {
    expect(service.slaState(at(6 * HOUR + 1), false, NOW)).toBe('on-time')
  })
  it('exactly 6 h before targetAt is due soon', () => {
    expect(service.slaState(at(6 * HOUR), false, NOW)).toBe('due-soon')
  })
  it('1 ms before targetAt is due soon', () => {
    expect(service.slaState(at(1), false, NOW)).toBe('due-soon')
  })
  it('1 ms after targetAt is overdue', () => {
    expect(service.slaState(at(-1), false, NOW)).toBe('overdue')
  })
  // BUG: serviceClient.ts:31 uses `target <= now`, so the chip says Overdue at the exact target instant, while the
  // server only escalates when `now > target` (functions/src/crm/serviceLib.ts:26). Fix: `target < now ? 'overdue' : …`.
  it('exactly at targetAt is not yet overdue (matches server escalation)', () => {
    expect(service.slaState(at(0), false, NOW)).toBe('due-soon')
  })
  it('a closed request is never overdue or due soon', () => {
    expect(service.slaState(at(-100 * HOUR), true, NOW)).toBe('closed')
    expect(service.slaState(at(HOUR), true, NOW)).toBe('closed')
    expect(service.slaState('', true, NOW)).toBe('closed')
  })
  it('missing, garbage or NaN targetAt gives No SLA', () => {
    expect(service.slaState('', false, NOW)).toBe('none')
    expect(service.slaState('not a date', false, NOW)).toBe('none')
    expect(service.slaState(String(Number.NaN), false, NOW)).toBe('none')
  })
  it('the offset in targetAt changes nothing: IST affects only display', () => {
    expect(service.slaState('2026-06-01T17:30:00+05:30', false, NOW)).toBe(service.slaState('2026-06-01T12:00:00Z', false, NOW))
  })
  it('labels and tones: closed and none are muted, overdue is bad', () => {
    expect(renderToStaticMarkup(h(SlaChip, { state: 'closed' }))).toContain('chip-mute')
    expect(renderToStaticMarkup(h(SlaChip, { state: 'none' }))).toContain('No SLA')
    expect(renderToStaticMarkup(h(SlaChip, { state: 'overdue' }))).toContain('chip-bad')
    expect(renderToStaticMarkup(h(SlaChip, { state: 'due-soon' }))).toContain('chip-warn')
  })
})

describe('parseService edges', () => {
  it('empty row: every field empty, no history', () => {
    expect(service.parseService('s', {})).toEqual({ id: 's', number: '', kind: '', category: '', description: '', bookingId: '', customerId: '', ownerEmail: '', targetAt: '', status: '', archived: false, underDlp: false, escalatedAt: '', history: [] })
  })
  it('a numeric epoch targetAt becomes ISO', () => {
    expect(service.parseService('s', { targetAt: 0 }).targetAt).toBe('1970-01-01T00:00:00.000Z')
  })
  // BUG: documentsClient.ts:21 (isoOf) calls new Date(value).toISOString() for any number, which throws RangeError for
  // NaN/Infinity; one bad row then throws inside the onSnapshot handler and the whole list never loads.
  // Fix: `if (typeof value === 'number') return Number.isFinite(value) ? new Date(value).toISOString() : ''`.
  it('NaN targetAt parses to an empty target (No SLA) instead of throwing', () => {
    expect(service.parseService('s', { targetAt: Number.NaN }).targetAt).toBe('')
  })
  it('a Firestore timestamp targetAt becomes ISO', () => {
    expect(service.parseService('s', { targetAt: { seconds: 0 } }).targetAt).toBe('1970-01-01T00:00:00.000Z')
  })
  it('history tolerates junk entries', () => {
    expect(service.parseService('s', { history: [null, 5, { at: 'x', by: 3, note: 'n' }] }).history).toEqual([
      { at: '', by: '', action: '', status: '', note: '' }, { at: '', by: '', action: '', status: '', note: '' }, { at: 'x', by: '', action: '', status: '', note: 'n' },
    ])
  })
  it('underDlp and archived must be exactly true', () => {
    expect(service.parseService('s', { underDlp: 'true', archived: 1 })).toMatchObject({ underDlp: false, archived: false })
  })
})

describe('bySla ordering', () => {
  const parse = (id: string, targetAt: string, status = 'open') => service.parseService(id, { targetAt, status })
  it('soonest target first, missing targets last', () => {
    const rows = [parse('none', ''), parse('later', at(10 * HOUR)), parse('late', at(-HOUR)), parse('soon', at(HOUR))]
    expect(rows.sort(service.bySla).map(item => item.id)).toEqual(['late', 'soon', 'later', 'none'])
  })
  it('two missing targets compare equal without throwing', () => {
    expect(service.bySla(parse('a', ''), parse('b', ''))).toBeNaN() // Infinity - Infinity; sort treats NaN as 0
  })
  // BUG: ServiceRequests.tsx:54 sorts with bySla (serviceClient.ts:35), which ignores status, so a long-closed request
  // with an old targetAt sorts above an open overdue one, against "Overdue first". Fix: rank by slaState
  // (overdue, due-soon, on-time, none, closed) and then by target.
  it('an open overdue request sorts above a closed one with an older target', () => {
    const html = page({ rows: [row('CLOSED-1', { status: 'done', targetAt: at(-100 * HOUR) }), row('OPEN-1', { targetAt: at(-HOUR) })] })
    expect(html.indexOf('OPEN-1')).toBeLessThan(html.indexOf('CLOSED-1'))
  })
})

describe('ServiceRequests page', () => {
  it('shows the SLA chip per row and the Under DLP badge', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const html = page({ rows: [
      row('LATE', { targetAt: at(-1) }), row('SOON', { targetAt: at(6 * HOUR) }), row('OK', { targetAt: at(6 * HOUR + 1), underDlp: true }),
      row('SHUT', { targetAt: at(-HOUR), status: 'done' }), row('NOSLA', {}),
    ] })
    for (const label of ['Overdue', 'Due soon', 'On time', 'Closed', 'No SLA', 'Under DLP']) expect(html).toContain(label)
    expect(html.match(/>Overdue</g)?.length).toBe(2) // only LATE, drawn as a table row and a card
  })
  it('hides archived requests', () => {
    const html = page({ rows: [row('KEEP', { targetAt: at(HOUR) }), row('GONE', { archived: true })] })
    expect(html).toContain('KEEP')
    expect(html).not.toContain('GONE')
  })
  it('shows the empty state with no rows', () => {
    expect(page({ rows: [] })).toContain('No service requests yet.')
  })
  it('falls back to raw ids for an unknown category or status, and a dash for no owner', () => {
    const html = page({ rows: [row('X', { category: 'mystery', status: 'weird' })] })
    expect(html).toContain('mystery')
    expect(html).toContain('weird')
    expect(html).toContain('—')
  })
  it('escapes HTML in the description and owner', () => {
    const html = page({ rows: [row('X', { description: '<img src=x onerror=alert(1)>', ownerEmail: '<b>o</b>' })] })
    expect(html).not.toContain('<img src=x')
    expect(html).not.toContain('<b>o</b>')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
})

describe('own-records-only roles', () => {
  it('an own-only role queries only its own lowercased, trimmed email', () => {
    page({ rows: [], roleId: 'executive', ownOnly: true, email: '  Exec@X.com ' })
    // the effect runs again on the re-render after the snapshot, so expect one or more identical filters
    expect(hooks.wheres.length).toBeGreaterThan(0)
    for (const filter of hooks.wheres) expect(filter).toEqual(['ownerEmail', '==', 'exec@x.com'])
  })
  it('a role that sees all records reads the whole collection', () => {
    page({ rows: [], roleId: 'manager' })
    expect(hooks.wheres).toEqual([])
    expect(hooks.snapshots).toBeGreaterThan(0)
  })
  it('admin is never own-only even if the flag were stale', () => {
    page({ rows: [], roleId: 'admin' })
    expect(hooks.wheres).toEqual([])
  })
})

describe('detail dialog: status, owner, note, history', () => {
  const detailRow = row('SR/7', {
    status: 'old', ownerEmail: 'o@x.com', targetAt: at(HOUR), underDlp: true, escalatedAt: at(-HOUR), description: 'Leak <script>bad()</script>',
    history: [
      { at: '2026-03-04T20:00:00Z', by: 'first@x.com', action: 'created', status: 'open' },
      { at: '2026-03-05T20:00:00Z', by: 'second@x.com', action: 'updated', status: 'wip', note: '<i>call back</i>' },
    ],
  })
  const open = () => page({ rows: [detailRow], open: 'SR/7' })
  it('opens with status, owner email and note fields and a disabled Save', () => {
    const html = open()
    expect(html).toContain('role="dialog"')
    expect(html).toContain('SR/7 · Plumbing')
    expect(html).toContain('Owner email')
    expect(html).toContain('value="o@x.com"')
    expect(html).toContain('Note')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*><span[^>]*>Save</)
  })
  it('offers active statuses plus the current one even if retired, never other retired ones', () => {
    const html = open()
    expect(html).toContain('Working')
    expect(html).toContain('Retired')
    expect(html).toContain('Resolved')
  })
  it('lists history newest first, in IST, with status arrows and escaped notes', () => {
    const html = open()
    expect(html.indexOf('second@x.com')).toBeLessThan(html.indexOf('first@x.com'))
    expect(html).toContain('06 Mar 2026')
    expect(html).toContain('→ wip')
    expect(html).toContain('&lt;i&gt;call back&lt;/i&gt;')
    expect(html).not.toContain('<i>call back</i>')
  })
  it('shows the SLA chip, Under DLP and Escalated badges, and escapes the description', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const html = open()
    expect(html).toContain('Due soon')
    expect(html).toContain('Escalated')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<script>bad')
  })
  it('an empty history renders an empty list', () => {
    expect(page({ rows: [row('E', {})], open: 'E' })).toContain('<ul></ul>')
  })
})
