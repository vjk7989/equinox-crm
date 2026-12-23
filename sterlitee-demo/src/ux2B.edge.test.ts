// UX2 round 2, Package B: edge cases against the acceptance lines in plan-ux-2.md (B1-B13).
// Node env, no DOM: pure helpers directly, components via SSR or source shape.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  approvals: { rows: [] as unknown[], failed: false, loading: false },
  onSnapshot: vi.fn(),
}))
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(() => ({})), where: vi.fn((...args: unknown[]) => args), query: vi.fn((...args: unknown[]) => args),
  onSnapshot: hoisted.onSnapshot, getDocs: vi.fn(() => new Promise(() => undefined)), limit: vi.fn(), orderBy: vi.fn(),
}))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('firebase/storage', () => ({}))
vi.mock('firebase/auth', () => ({}))
vi.mock('./firebase', () => ({ db: {}, functions: {}, storage: {}, auth: {} }))
vi.mock('./crm/context', async importOriginal => {
  const actual = await importOriginal<typeof import('./crm/context')>()
  const { DEFAULT_STATUSES } = await vi.importActual<typeof import('./crm/leadStatuses')>('./crm/leadStatuses')
  return { ...actual, useCrm: () => ({ user: { email: 'mgr@x.com', name: 'M' }, role: { id: 'manager', label: 'Sales Manager' }, notify: () => {}, statuses: DEFAULT_STATUSES }) }
})
vi.mock('./crm/crmSettings', async importOriginal => ({ ...(await importOriginal<typeof import('./crm/crmSettings')>()), useCrmSettings: () => ({ lists: { ownerParties: [] }, telephony: { enabled: false } }) }))
vi.mock('./crm/approvalsClient', async importOriginal => ({ ...(await importOriginal<typeof import('./crm/approvalsClient')>()), useApprovals: () => hoisted.approvals }))
// The overview shows no dues until the cancelled bookings are loaded.
vi.mock('./crm/receivablesClient', async importOriginal => ({ ...(await importOriginal<typeof import('./crm/receivablesClient')>()), useCollection: () => ({ rows: [], loading: false, failed: false, retry: () => undefined }) }))
// MetaHub's tabs are stubbed so only the hub's own routing is under test.
vi.mock('./pages/Meta', () => ({ Meta: () => 'TAB=leads' }))
vi.mock('./pages/MetaCampaigns', () => ({ MetaCampaigns: () => 'TAB=campaigns' }))
vi.mock('./pages/MetaAlerts', () => ({ MetaAlerts: () => 'TAB=alerts' }))
vi.mock('./pages/MetaAds', () => ({ MetaAds: () => 'TAB=ads' }))

const { ageText, reduceError, parseApproval } = await import('./crm/approvalsClient')
const { leadDisplay } = await import('./crm/waInbox')
const { budgetSummary } = await import('./crm/metaCreateClient')
const { isMissedInbound } = await import('./crm/callLogs')
const { ApprovalsPage } = await import('./pages/Approvals')
const { MetaHub } = await import('./pages/MetaHub')
const { MyDay, CollectionsOverview } = await import('./pages/Homes')
const { LoadError } = await import('./ui/LoadError')
const { MIN_PASSWORD } = await import('./auth/directory')
const { ROLES } = await import('./auth/roles')

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

// ---------------------------------------------------------------- B1 Approvals
describe('B1 ageText: minutes, hours, days, future and invalid', () => {
  const at = Date.parse('2026-12-20T06:00:00Z')
  it.each([
    [0, '0 min ago'], [59_999, '0 min ago'], [MIN, '1 min ago'], [59 * MIN + 59_999, '59 min ago'],
    [HOUR, '1 h ago'], [23 * HOUR + 59 * MIN, '23 h ago'], [DAY - 1, '23 h ago'], [DAY, '1 d ago'], [400 * DAY, '400 d ago'],
  ])('age %i ms reads %s', (age, text) => expect(ageText(at, at + age)).toBe(text))
  it('a future timestamp (clock skew) never reads negative', () => {
    expect(ageText(at + 5 * MIN, at)).toBe('0 min ago')
    expect(ageText(at + 3 * DAY, at)).not.toMatch(/-/)
  })
  it('missing or invalid timestamps read blank, never "NaN"', () => {
    expect(ageText(0, at)).toBe('')
    expect(ageText(Number.NaN, at)).toBe('')
    expect(ageText(Date.parse('not a date'), at)).toBe('')
  })
})

describe('B1 reduceError: the lower amount', () => {
  it.each([[''], ['   '], ['abc'], ['NaN'], ['Infinity'], ['-1'], ['-0.5']])('rejects %j as not an amount', raw => {
    expect(reduceError(raw, 150000)).toBe('Enter the lower amount to approve')
  })
  it('rejects the requested amount itself and anything above it (boundary)', () => {
    expect(reduceError('150000', 150000)).toBe('The reduced amount must be lower than the requested amount')
    expect(reduceError('150001', 150000)).toBe('The reduced amount must be lower than the requested amount')
  })
  it('accepts one rupee below the request and the smallest positive amount', () => {
    expect(reduceError('149999', 150000)).toBe('')
    expect(reduceError('1', 150000)).toBe('')
  })
  // BUG: zero passes (client approvalsClient.ts:107 and server approvalsLib.ts:148 both use `< 0`).
  it('rejects zero as a lower amount', () => {
    expect(reduceError('0', 150000)).not.toBe('')
  })
  // BUG: the confirm shows inr(Number(reduced)) (rounded) but decideApproval sends the raw float, so "₹1,500" is shown and 1499.5 is saved.
  it('rejects fractional rupees so the confirmed amount equals the saved amount', () => {
    expect(reduceError('1499.5', 150000)).not.toBe('')
  })
})

describe('B1 Approvals page (SSR)', () => {
  const mk = (id: string, extra: Record<string, unknown> = {}) => parseApproval(id, { type: 'discount', subjectId: 'D9', amount: 150000, requestedAmount: 150000, requestedBy: 'exec@x.com', status: 'pending', approverRoles: ['manager'], steps: [{ approver: { kind: 'role', role: 'manager' }, status: 'pending' }], log: [{ at: 1000, by: 'exec@x.com', action: 'submit' }], ...extra })
  const render = () => renderToStaticMarkup(createElement(ApprovalsPage))
  afterEach(() => { hoisted.approvals = { rows: [], failed: false, loading: false } })

  it('while loading shows a skeleton and not the empty text', () => {
    hoisted.approvals = { rows: [], failed: false, loading: true }
    const html = render()
    expect(html).toContain('aria-label="Loading approvals"')
    expect(html).not.toContain('Nothing is waiting for you.')
  })
  it('after loading with nothing, shows the empty text and no skeleton', () => {
    const html = render()
    expect(html).toContain('Nothing is waiting for you.')
    expect(html).not.toContain('aria-busy="true"')
  })
  it('on failure shows the error and not the empty text', () => {
    hoisted.approvals = { rows: [], failed: true, loading: false }
    const html = render()
    expect(html).toContain('Couldn&#x27;t load approvals.')
    expect(html).not.toContain('Nothing is waiting for you.')
  })
  it('amount uses Indian grouping with no float artifacts', () => {
    hoisted.approvals = { rows: [mk('a1', { amount: 150000.7, requestedAmount: 1234567.4 })], failed: false, loading: false }
    const html = render()
    expect(html).toContain('₹1,50,001')
    expect(html).toContain('Requested ₹12,34,567')
    expect(html).not.toMatch(/150000\.7|1234567\.4|₹\d+\.\d/)
  })
  it('no "Requested" line when the amount was not changed; no amount block when it is 0', () => {
    hoisted.approvals = { rows: [mk('a1')], failed: false, loading: false }
    expect(render()).not.toContain('Requested ₹')
    hoisted.approvals = { rows: [mk('a2', { type: 'owner-transfer', amount: 0, requestedAmount: 0 })], failed: false, loading: false }
    const html = render()
    expect(html).not.toContain('class="ap-amt"')
    expect(html).not.toContain('Approve a lower amount')
  })
  it('the lower-amount field is closed until asked for', () => {
    hoisted.approvals = { rows: [mk('a1')], failed: false, loading: false }
    const html = render()
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('Lower amount (₹)')
  })
})

describe('B1 Approvals decision flow (source shape)', () => {
  const src = stripComments(read('./pages/Approvals.tsx'))
  it('Approve and Reject only open the confirm; nothing is saved from the card buttons', () => {
    expect(src).toMatch(/onClick=\{\(\) => setAsking\('approve'\)\}>Approve</)
    expect(src).toMatch(/onClick=\{\(\) => setAsking\('reject'\)\}>Reject</)
    expect(src).toMatch(/onConfirm=\{\(\) => \{ if \(asking !== 'approve' \|\| !unseen\) decide\(asking\) \}\}/)
    expect(src.match(/decideApproval\(/g)).toHaveLength(1)
  })
  it('the confirm text names the subject and the formatted amount, for approve and for reduce', () => {
    const what = src.match(/const what = (.+)/)?.[1] ?? ''
    expect(what).toContain('row.subjectId')
    expect(what).toContain('money(row, row.amount)')
    expect(what).toContain('money(row, Number(reduced))')
    expect(src).toContain('{what}.')
  })
  it('Reject with an empty or whitespace-only reason is blocked inline before saving', () => {
    const guard = src.indexOf("if (decision === 'reject' && !note.trim())")
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(src.indexOf('save.submit('))
    expect(src).toContain("Reason (required)")
    expect(src).toMatch(/role="alert">\{error \|\| save\.error\}/)
  })
  it('reduce is validated before the confirm opens', () => {
    expect(src).toMatch(/const problem = reduceError\(reduced, row\.amount\)\s+if \(problem\) \{ setError\(problem\); return \}/)
  })
})

describe('B1 useApprovals loading (hook driven with a minimal React stand-in)', () => {
  type Listener = { next: (snapshot: unknown) => void; error: () => void }
  let listeners: Listener[] = []
  const snap = (rows: { id: string; data: Record<string, unknown> }[]) => ({ docs: rows.map(row => ({ id: row.id, data: () => row.data })) })
  const harness = async () => {
    const slots: unknown[] = []
    let cursor = 0
    let mounted = false
    const pending: (() => void)[] = []
    vi.resetModules()
    vi.doMock('react', () => ({
      useState: (init: unknown) => { const key = cursor++; if (!(key in slots)) slots[key] = init; return [slots[key], (value: unknown) => { slots[key] = typeof value === 'function' ? (value as (old: unknown) => unknown)(slots[key]) : value }] },
      useEffect: (effect: () => void) => { if (!mounted) pending.push(effect) },
    }))
    const client = await vi.importActual<typeof import('./crm/approvalsClient')>('./crm/approvalsClient')
    return (email: string, role: string) => { cursor = 0; const out = client.useApprovals(email, role); pending.splice(0).forEach(run => run()); mounted = true; cursor = 0; return client.useApprovals(email, role) }
  }
  beforeEach(() => {
    listeners = []
    hoisted.onSnapshot.mockImplementation((_query: unknown, next: Listener['next'], error: Listener['error']) => { listeners.push({ next, error }); return () => {} })
  })
  afterEach(() => { vi.doUnmock('react'); vi.resetModules(); hoisted.onSnapshot.mockReset() })

  it('with a role: loading until all three snapshots arrive, even when they are empty', async () => {
    const run = await harness()
    expect(run('mgr@x.com', 'manager')).toMatchObject({ loading: true, failed: false, rows: [] })
    expect(listeners).toHaveLength(3)
    listeners[0].next(snap([]))
    listeners[1].next(snap([]))
    expect(run('mgr@x.com', 'manager').loading).toBe(true)
    listeners[2].next(snap([]))
    expect(run('mgr@x.com', 'manager')).toMatchObject({ loading: false, rows: [] })
  })
  it('without a role: two queries, loaded after two snapshots', async () => {
    const run = await harness()
    run('a@x.com', '')
    expect(listeners).toHaveLength(2)
    listeners[0].next(snap([]))
    expect(run('a@x.com', '').loading).toBe(true)
    listeners[1].next(snap([]))
    expect(run('a@x.com', '').loading).toBe(false)
  })
  it('the same approval in two queries is listed once', async () => {
    const run = await harness()
    run('mgr@x.com', 'manager')
    const row = { id: 'a1', data: { type: 'discount', subjectId: 'D1', amount: 5, requestedBy: 'mgr@x.com', status: 'pending' } }
    listeners.forEach(listener => listener.next(snap([row])))
    expect(run('mgr@x.com', 'manager').rows).toHaveLength(1)
  })
  it('an error ends loading and sets failed', async () => {
    const run = await harness()
    run('mgr@x.com', 'manager')
    listeners[1].error()
    expect(run('mgr@x.com', 'manager')).toMatchObject({ loading: false, failed: true })
  })
})

// ---------------------------------------------------------------- B2 WhatsApp bulk send
describe('B2 bulk send confirm (source shape)', () => {
  const src = stripComments(read('./pages/WhatsApp.tsx'))
  const dialog = src.slice(src.indexOf('<ConfirmDialog'), src.indexOf('\n        />', src.indexOf('<ConfirmDialog')))
  it('uses ConfirmDialog, not the old unstyled modal-backdrop', () => {
    expect(dialog.length).toBeGreaterThan(0)
    expect(src).not.toContain('modal-backdrop')
  })
  it('body states the template name, the recipient count and the remaining daily cap', () => {
    expect(dialog).toMatch(/choices\.find\(item => item\.id === templateId\)\?\.name \?\? templateId/)
    expect(dialog).toContain('{preview.eligible}</b> recipients')
    expect(dialog).toContain('Daily cap remaining: <b>{preview.capRemaining}</b>')
  })
  it('more recipients than the cap, or a cap of 0, still explains the messages go out over time within the cap', () => {
    expect(dialog).toContain('Messages go out over time within your daily cap')
  })
  it('0 recipients: the send button is disabled, so the confirm cannot open', () => {
    expect(src).toMatch(/disabled=\{busy \|\| preview\.eligible < 1\} onClick=\{\(\) => setConfirming\(true\)\}/)
  })
  it('Cancel closes without sending; the sender closes the dialog first', () => {
    expect(dialog).toContain('onCancel={() => setConfirming(false)}')
    expect(src).toMatch(/const doSend = \(\) => \{ setConfirming\(false\);/)
  })
  // BUG: WhatsApp.tsx:234/240 always say "messages", so one recipient reads "Send 1 messages"; the toast (doSend) says "1 messages queued".
  it('button text pluralises: 1 message vs 2 messages', () => {
    expect(dialog).not.toContain('confirmLabel={`Send ${preview.eligible} messages`}')
    expect(src).not.toContain('`${sent.enqueued} messages queued')
  })
})

// ---------------------------------------------------------------- B3 leadDisplay
describe('B3 leadDisplay', () => {
  it('known lead shows the name with the id kept', () => expect(leadDisplay('L1', { L1: 'Asha' })).toEqual({ name: 'Asha', id: 'L1' }))
  it('unknown lead (out of scope or deleted) reads "Unknown lead" plus the id', () => expect(leadDisplay('L-RP-9', { L1: 'Asha' })).toEqual({ name: 'Unknown lead', id: 'L-RP-9' }))
  it('missing or blank name reads "Unknown lead"', () => {
    expect(leadDisplay('L1', { L1: '' }).name).toBe('Unknown lead')
    expect(leadDisplay('L1', { L1: ' \t\n' }).name).toBe('Unknown lead')
    expect(leadDisplay('L1').name).toBe('Unknown lead')
  })
  it('missing id returns an empty id without throwing; the cell then shows a dash', () => {
    expect(leadDisplay('', {})).toEqual({ name: 'Unknown lead', id: '' })
    expect(stripComments(read('./pages/WhatsApp.tsx'))).toMatch(/if \(!leadId\) return <>—<\/>/)
  })
  it('prototype keys are not names', () => {
    for (const id of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) expect(leadDisplay(id, {}).name).toBe('Unknown lead')
  })
  it('a name containing HTML is returned as text and escaped when rendered', () => {
    const lead = leadDisplay('L1', { L1: '<img src=x onerror=alert(1)>Asha' })
    expect(lead.name).toBe('<img src=x onerror=alert(1)>Asha')
    expect(renderToStaticMarkup(createElement('a', null, lead.name))).toContain('&lt;img src=x onerror=alert(1)&gt;Asha')
    expect(read('./pages/WhatsApp.tsx')).not.toContain('dangerouslySetInnerHTML')
  })
  it('the lead link encodes ids with spaces, slashes and hashes', () => {
    expect(stripComments(read('./pages/WhatsApp.tsx'))).toContain('href={`#/leads/${encodeURIComponent(leadId)}`}')
  })
})

// ---------------------------------------------------------------- B4 Meta tabs from the URL
describe('B4 MetaHub: the URL drives the tab', () => {
  const render = (initialTab?: string) => renderToStaticMarkup(createElement(MetaHub, { initialTab, save: async () => true, notify: () => {} } as never))
  it.each([['forms', 'leads', 'Leads &amp; forms'], ['campaigns', 'campaigns', 'Campaigns'], ['alerts', 'alerts', 'Alerts'], ['stats', 'ads', 'Ad stats']])('#/meta/%s opens %s', (link, tab, label) => {
    const html = render(link)
    expect(html).toContain(`TAB=${tab}`)
    expect(html).toContain('class="ds-tabs"')
    expect(html).toContain(`aria-selected="true" tabindex="0" class="on">${label}</button>`)
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1)
  })
  it.each([[undefined], [''], ['unknown'], ['ads'], ['leads'], ['FORMS'], ['__proto__'], ['constructor'], ['toString']])('%j falls back to Leads & forms', link => {
    const html = render(link)
    expect(html).toContain('TAB=leads')
    expect(html).not.toMatch(/TAB=(campaigns|alerts|ads)/)
  })
  it('exactly one title bar, titled "Meta Ads", on every tab', () => {
    for (const link of ['forms', 'campaigns', 'alerts', 'stats']) {
      const html = render(link)
      expect(html.match(/class="top"/g)).toHaveLength(1)
      expect(html).toContain('<b>Meta Ads</b>')
    }
  })
  it('each tab writes a link that reads back to the same tab', () => {
    const src = read('./pages/MetaHub.tsx')
    const parse = (name: string) => Object.fromEntries([...(src.match(new RegExp(`const ${name}[^=]+= \\{([^}]+)\\}`))?.[1] ?? '').matchAll(/(\w+): '(\w+)'/g)].map(match => [match[1], match[2]]))
    const toTab = parse('TAB_FOR_LINK')
    const toLink = parse('LINK_FOR_TAB')
    expect(Object.keys(toLink).sort()).toEqual(['ads', 'alerts', 'campaigns', 'leads'])
    for (const [tab, link] of Object.entries(toLink)) expect(toTab[link]).toBe(tab)
    expect(src).toContain("location.hash = '#/meta/' + LINK_FOR_TAB[id]")
  })
  it('App remounts the hub per hash so Back/refresh land on the same tab', () => {
    expect(read('./App.tsx')).toMatch(/<MetaHub key=\{pageParam \?\? ''\} initialTab=\{pageParam\}/)
  })
})

// ---------------------------------------------------------------- B5 LoadError
describe('B5 LoadError', () => {
  it('renders the message and a Retry button as an alert', () => {
    const html = renderToStaticMarkup(createElement(LoadError, { message: "Couldn't load <x>.", onRetry: () => {} }))
    expect(html).toContain('role="alert"')
    expect(html).toContain('Couldn&#x27;t load &lt;x&gt;.')
    expect(html).toContain('<button type="button" class="btn">Retry</button>')
  })
  it('Retry calls onRetry once per press', () => {
    const onRetry = vi.fn()
    const tree = LoadError({ message: 'x', onRetry }) as ReactElement<{ action?: { label: string; onClick: () => void } }>
    expect(tree.props.action?.label).toBe('Retry')
    tree.props.action!.onClick()
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
  it('Call logs Retry shows the skeleton and re-runs the load', () => {
    const src = read('./pages/CallLogs.tsx')
    expect(src).toContain("onRetry={() => { setState('loading'); setAttempt(attempt + 1) }}")
    expect(src).toMatch(/\}, \[serverKey, pages, email, role\.id, attempt\]\)/)
  })
  // MetaAds' "Sync failed. Try again in a moment." is an action note beside its own Sync button, so only load errors are checked.
  it('no load error without a Retry is left in the Package B pages', () => {
    for (const file of ['./pages/CallLogs.tsx', './pages/MetaAds.tsx', './pages/MetaAlerts.tsx', './pages/MetaCampaigns.tsx']) {
      const src = read(file)
      expect(src).not.toMatch(/Couldn't load[^<]*Try again in a moment/)
      expect(src).toContain('<LoadError ')
    }
  })
})

// ---------------------------------------------------------------- B6 budgetSummary
describe('B6 budgetSummary', () => {
  const daily = (budget: string, startTime = '', endTime = '') => budgetSummary({ budgetKind: 'daily', budget, startTime, endTime })
  const lifetime = (budget: string, endTime = '') => budgetSummary({ budgetKind: 'lifetime', budget, startTime: '2026-12-20T10:00', endTime })
  it('daily without an end date: per day, no maximum', () => expect(daily('5000')).toEqual({ amount: '₹5,000 per day', maxSpend: '' }))
  it('daily with an end but no start: no maximum is guessed', () => expect(daily('5000', '', '2026-12-30T10:00').maxSpend).toBe(''))
  it('daily, end equal to or before start: no maximum', () => {
    expect(daily('5000', '2026-12-20T10:00', '2026-12-20T10:00').maxSpend).toBe('')
    expect(daily('5000', '2026-12-20T10:00', '2026-12-19T10:00').maxSpend).toBe('')
  })
  it('daily, exactly one day: singular "day"', () => expect(daily('5000', '2026-12-20T10:00', '2026-12-21T10:00').maxSpend).toBe('Most it can spend: ₹5,000 over 1 day'))
  it('daily, a part day counts as a whole day', () => expect(daily('5000', '2026-12-20T10:00', '2026-12-21T11:00').maxSpend).toBe('Most it can spend: ₹10,000 over 2 days'))
  it('daily, invalid dates: no maximum and no "NaN"', () => expect(daily('5000', 'x', 'y').maxSpend).toBe(''))
  it('lifetime: in total, and the maximum equals the amount whatever the end date', () => {
    expect(lifetime('150000')).toEqual({ amount: '₹1,50,000 in total', maxSpend: 'Most it can spend: ₹1,50,000' })
    expect(lifetime('150000', '2027-01-20T10:00')).toEqual({ amount: '₹1,50,000 in total', maxSpend: 'Most it can spend: ₹1,50,000' })
  })
  it('crore amounts use Indian grouping', () => {
    expect(lifetime('12345678').amount).toBe('₹1,23,45,678 in total')
    expect(daily('100000', '2026-12-01T00:00', '2026-12-31T00:00').maxSpend).toBe('Most it can spend: ₹30,00,000 over 30 days')
  })
  it('zero reads ₹0 (the step validation blocks it, the summary does not hide it)', () => {
    expect(daily('0').amount).toBe('₹0 per day')
    expect(lifetime('0').amount).toBe('₹0 in total')
  })
  it('decimals are rounded for display; the maximum is computed before rounding', () => {
    expect(daily('1500.4').amount).toBe('₹1,500 per day')
    expect(daily('1500.5').amount).toBe('₹1,501 per day')
    expect(daily('1500.5', '2026-12-20T00:00', '2026-12-22T00:00').maxSpend).toBe('Most it can spend: ₹3,001 over 2 days')
    expect(daily('0.1').amount).toBe('₹0 per day')
  })
  it.each([[''], ['  '], ['abc'], ['-5'], ['-0.01'], ['1,500'], ['Infinity'], ['₹500']])('%j shows a dash', budget => {
    expect(daily(budget)).toEqual({ amount: '—', maxSpend: '' })
  })
  it('surrounding spaces are tolerated', () => expect(daily(' 5000 ').amount).toBe('₹5,000 per day'))
  // BUG: metaCreateClient.ts:207 lets "-0" through (`-0 < 0` is false) and en-IN formats it as "-0".
  it('"-0" never shows a minus sign', () => {
    expect(daily('-0').amount).not.toContain('-')
  })
  it('the review step uses the summary, not the raw typed budget', () => {
    const src = read('./pages/MetaWizard.tsx')
    expect(src).toContain('{summary.amount}')
    expect(src).not.toContain('₹{state.budget}')
  })
})

// ---------------------------------------------------------------- B8 Call back
describe('B8 Call back on missed inbound calls', () => {
  const call = (direction: 'inbound' | 'outbound', status: string) => ({ id: 'c', at: '', direction, status, customerNumber: '+91 98450 12345', leadId: 'L1', leadName: 'Asha' }) as never
  it('isMissedInbound: only inbound + Missed', () => {
    expect(isMissedInbound(call('inbound', 'Missed'))).toBe(true)
    expect(isMissedInbound(call('outbound', 'Missed'))).toBe(false)
    for (const status of ['Answered', 'No answer', 'Busy', 'Cancelled', 'Not answered', 'missed']) expect(isMissedInbound(call('inbound', status))).toBe(false)
  })
  const src = stripComments(read('./pages/CallLogs.tsx'))
  const body = src.slice(src.indexOf('function CallBack'), src.indexOf('\n}\n', src.indexOf('function CallBack')))
  it('returns nothing unless the call is a missed inbound call (checked first)', () => {
    expect(body).toMatch(/^function CallBack[^\n]*\n(?:\s+const[^\n]*\n)*\s+if \(!isMissedInbound\(call\)\) return null/)
  })
  it('uses MCube only with a context, a lead id and canUseMcube true', () => {
    expect(body).toContain('if (crm && call.leadId && canUseMcube(telephony, crm.user.email))')
    expect(body).toContain('startMcubeCall(call.leadId)')
  })
  it('otherwise opens the dialer with a tel: link of digits and + only', () => {
    expect(body).toContain("call.customerNumber.replace(/[^\\d+]/g, '')")
    expect(body).toContain('href={`tel:${number}`}')
    expect('+91 (984) 501-2345'.replace(/[^\d+]/g, '')).toBe('+919845012345')
  })
  it('a missing or digit-free phone shows no button rather than a dead tel: link', () => {
    expect(body).toMatch(/if \(!number\) return null[\s\S]*return <a [^>]*>Call back<\/a>/)
    expect(body.indexOf('if (!number) return null')).toBeLessThan(body.indexOf('`tel:${number}`'))
    expect('Private'.replace(/[^\d+]/g, '')).toBe('')
  })
  it('the MCube button is disabled while a call is starting (no double dial)', () => {
    expect(body).toMatch(/disabled=\{calling\} onClick=\{start\}>Call back</)
  })
  it('appears in both the card and the table layouts', () => {
    expect(src.match(/<CallBack call=\{call\} \/>/g)).toHaveLength(2)
  })
})

// ---------------------------------------------------------------- B11 My Day / B12 Collections
const NOW = Date.parse('2026-12-20T06:00:00Z') // 11:30 IST
const TODAY = '2026-12-20'
const exec = ROLES.find(role => role.id !== 'admin')!
const me = { ...exec, person: 'Ravi' }

describe('B11 My Day: overdue first only when there is something overdue', () => {
  beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue(NOW) })
  afterEach(() => vi.restoreAllMocks())
  const render = (store: Record<string, unknown[]>) => renderToStaticMarkup(createElement(MyDay, { store: { leads: [], visits: [], tasks: [], ...store } as never, role: me }))
  const task = (start: string, extra: Record<string, unknown> = {}) => ({ id: 'T' + start, title: 'Call', lead: 'A', exec: 'Ravi', start, status: 'Open', ...extra })
  it('nothing overdue: no .late, no late tile, "All caught up."', () => {
    const html = render({})
    expect(html).toContain('class="pad myday"')
    expect(html).not.toContain('stat-bad')
    expect(html).toContain('All caught up.')
  })
  it('a task due today is not overdue (boundary)', () => expect(render({ tasks: [task(`${TODAY}T00:00:00`)] })).not.toContain('myday late'))
  it('a task from yesterday is overdue: .late and the tile reads Overdue with its icon', () => {
    const html = render({ tasks: [task('2026-12-19T23:59:00')] })
    expect(html).toContain('class="pad myday late"')
    expect(html).toMatch(/class="stat-tile stat-bad stat-act"[^>]*><span class="stat-label"><svg[^>]*aria-hidden="true"[^>]*>.*?<\/svg> Overdue<\/span><strong class="stat-value">1<\/strong>/)
  })
  it("someone else's or a done task does not make the day late", () => {
    expect(render({ tasks: [task('2026-12-10T09:00:00', { exec: 'Other' })] })).not.toContain('myday late')
    expect(render({ tasks: [task('2026-12-10T09:00:00', { status: 'Done' })] })).not.toContain('myday late')
  })
  it('an overdue follow-up counts; tile total adds tasks and leads', () => {
    const html = render({ tasks: [task('2026-12-18T09:00:00')], leads: [{ id: 'L9', name: 'Bala', exec: 'Ravi', status: 'New', followUpDate: '2026-12-19' }] })
    expect(html).toContain('myday late')
    expect(html).toMatch(/ Overdue<\/span><strong class="stat-value">2<\/strong>/)
  })
  it('phone CSS: Overdue gets order 1 only under .late; otherwise it sorts last', () => {
    const css = read('./styles/mobile-admin.css')
    const phone = css.slice(css.lastIndexOf('@media(max-width:600px){'))
    const order = (selector: string) => Number(phone.match(new RegExp(selector.replace(/[.#]/g, m => '\\' + m) + '\\{order:(\\d+)\\}'))?.[1])
    expect(order('.myday.late #md-overdue')).toBe(1)
    const others = ['.myday #md-tasks', '.myday #md-visits', '.myday #md-new'].map(order)
    expect(Math.min(...others)).toBeGreaterThan(1)
    expect(order('.myday #md-overdue')).toBeGreaterThan(Math.max(...others))
  })
})

describe('B12 Collections overview', () => {
  beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue(NOW) })
  afterEach(() => vi.restoreAllMocks())
  const pay = (id: string, amount: number, due: string, status = 'Overdue') => ({ id, customer: 'Cust ' + id, booking: 'B' + id, milestone: 'Slab', due, amount, paid: 0, status })
  const render = (payments: unknown[]) => renderToStaticMarkup(createElement(CollectionsOverview, { store: { payments } as never, onOpenCollections: () => {} }))
  const tile = (html: string) => html.match(/<span class="stat-label">Overdue<\/span><strong class="stat-value">([^<]+)<\/strong>/)?.[1]
  const total = (html: string) => html.match(/Total overdue<\/b><\/div><span class="co-amt"><b>([^<]+)<\/b>/)?.[1]
  it('the total row equals the Overdue tile', () => {
    const html = render([pay('1', 150000, '2026-12-01'), pay('2', 250000, '2026-12-10'), pay('3', 999999, '2027-01-01', 'Due')])
    expect(tile(html)).toBe('₹4,00,000')
    expect(total(html)).toBe(tile(html))
  })
  it('a row still marked Due whose date has passed is overdue', () => {
    const html = render([pay('1', 150000, '2026-12-01'), pay('2', 250000, '2026-12-10'), pay('3', 999999, '2026-12-01', 'Due')])
    expect(tile(html)).toBe('₹13,99,999')
    expect(total(html)).toBe(tile(html))
  })
  it('rounding: tile and total are rounded from the same sum', () => {
    const html = render([pay('1', 100.4, '2026-12-01'), pay('2', 100.4, '2026-12-02'), pay('3', 0.1, '2026-12-03'), pay('4', 0.2, '2026-12-03')])
    expect(tile(html)).toBe('₹201')
    expect(total(html)).toBe('₹201')
    expect(html).not.toMatch(/\d\.\d|0000000/)
  })
  it('crore amounts use Indian grouping in cards and total', () => {
    const html = render([pay('1', 12345678, '2026-12-01')])
    expect(html).toContain('<span class="co-amt"><b>₹1,23,45,678</b>')
    expect(total(html)).toBe('₹1,23,45,678')
  })
  it('nothing overdue: no cards, no total row, tile ₹0', () => {
    const html = render([pay('1', 5000, '2026-12-01', 'Paid')])
    expect(html).not.toContain('co-cards')
    expect(html).toContain('Nothing overdue.')
    expect(tile(html)).toBe('₹0')
  })
  it('days overdue counted from today (IST)', () => expect(render([pay('1', 1, '2026-12-10')])).toContain('10 days overdue'))
  it('a due date in the future (stale status) is not overdue', () => {
    const html = render([pay('1', 1, '2026-12-25')])
    expect(html).not.toContain('co-cards')
    expect(html).toContain('Nothing overdue.')
  })
  // BUG: Homes.tsx:159 always prints "days", so a payment due yesterday reads "1 days overdue".
  it('one day late reads "1 day overdue"', () => {
    expect(render([pay('1', 1, '2026-12-19')])).toContain('>1 day overdue<')
  })
  // BUG: Homes.tsx:147 daysLate returns NaN for a missing/invalid due date (Math.max(0, NaN) is NaN), so the card reads "NaN days overdue".
  it('a missing due date never reads "NaN"', () => {
    expect(render([pay('1', 1, '')])).not.toContain('NaN')
  })
  it('cards are buttons (tap target) with right-aligned tabular amounts', () => {
    const css = read('./styles/mobile-admin.css')
    expect(render([pay('1', 1, '2026-12-01')])).toContain('<button type="button" class="mem co-card">')
    expect(css).toMatch(/\.co-amt\{text-align:right;font-variant-numeric:tabular-nums\}/)
  })
})

// ---------------------------------------------------------------- B13 Users & roles
describe('B13 password and delete dialogs (source shape)', () => {
  const src = stripComments(read('./pages/Homes.tsx'))
  const dialog = src.slice(src.indexOf('function PasswordDialog'), src.indexOf('\n}\n', src.indexOf('function PasswordDialog')))
  it('minimum length is 8', () => expect(MIN_PASSWORD).toBe(8))
  it('masked by default: shown starts false and drives type password/text', () => {
    expect(dialog).toContain('const [shown, setShown] = useState(false)')
    expect(dialog).toContain("type={shown ? 'text' : 'password'}")
    expect(dialog).toContain('autoComplete="new-password"')
  })
  it('length rule: 7 is short, 8 is enough; a short password never reaches onSave', () => {
    expect(dialog).toContain('const short = value.length < MIN_PASSWORD')
    const short = (value: string) => value.length < MIN_PASSWORD
    expect(short('')).toBe(true)
    expect(short('a'.repeat(7))).toBe(true)
    expect(short('a'.repeat(8))).toBe(false)
    expect(dialog).toContain('if (!short) onSave(value)')
  })
  it('the rule shows under the field, turning into an error after a short attempt', () => {
    expect(dialog).toContain("className={tried && short ? 'err' : 'muted'}>At least {MIN_PASSWORD} characters")
    expect(dialog).toContain('aria-invalid={tried && short}')
  })
  it('delete dialogs are destructive, name the role or user, and say what is lost', () => {
    expect(src).toMatch(/\{deleting && <ConfirmDialog [^\n]*destructive/)
    expect(src).toContain('Delete the role "{deleting.role.label}"? Nobody has it now; its permission settings are lost.')
    expect(src).toContain('Delete {deleting.user.name} ({deleting.user.email})? Their sign-in is removed and they lose access immediately.')
  })
  it('a role still in use is refused before the dialog opens, with singular/plural wording', () => {
    expect(src).toContain("${count === 1 ? 'user has' : 'users have'}")
    expect(src.indexOf('if (count) return setNotice(')).toBeLessThan(src.indexOf("setDeleting({ kind: 'role', role })"))
  })
})

// ---------------------------------------------------------------- Native dialogs
describe('no native confirm/prompt/alert left in Package B files', () => {
  const files = ['./pages/Approvals.tsx', './crm/approvalsClient.ts', './pages/WhatsApp.tsx', './crm/waInbox.ts', './pages/MetaHub.tsx', './pages/MetaAds.tsx', './pages/MetaAlerts.tsx', './pages/MetaCampaigns.tsx', './pages/MetaWizard.tsx', './components/MetaConfirm.tsx', './crm/metaCreateClient.ts', './ui/LoadError.tsx', './pages/CallLogs.tsx', './pages/Homes.tsx', './pages/Meta.tsx', './pages/Templates.tsx', './pages/MetaFormBuilder.tsx']
  it.each(files)('%s', file => {
    const src = stripComments(read(file))
    expect(src).not.toMatch(/\b(?:window|globalThis|self)\s*\.\s*(?:confirm|prompt|alert)\b/)
    // A bare call is only allowed when the file declares its own function of that name (Approvals has a local `confirm`).
    for (const match of src.matchAll(/(?<![\w.$])(confirm|prompt|alert)\s*\(/g)) {
      expect(new RegExp(`(?:const|let|function)\\s+${match[1]}\\b`).test(src), `${file}: native ${match[1]}(`).toBe(true)
    }
  })
})

// ---------------------------------------------------------------- CSS placement
describe('CSS: phone-only card rules sit inside the phone query; the hide rule is in pages.css', () => {
  const enclosingMedia = (css: string, needle: string) => {
    const at = css.indexOf(needle)
    if (at < 0) return null
    let depth = 0
    for (let index = at; index >= 0; index--) {
      if (css[index] === '}') depth++
      if (css[index] === '{') { if (depth === 0) { const head = css.slice(css.lastIndexOf('}', index) + 1, index).trim(); return head.startsWith('@media') ? head : 'rule' } depth-- }
    }
    return 'top'
  }
  const admin = read('./styles/mobile-admin.css')
  const pages = read('./styles/pages.css')
  it.each(['.co-table,.wa-table{display:none}', '.wa-table+.wa-cards,.co-table+.co-cards{display:block}', '.co-amt{', '.myday.late #md-overdue{order:1}', '.myday .mem{min-height:44px}'])('%s is inside @media(max-width:600px)', needle => {
    expect(enclosingMedia(admin, needle)).toBe('@media(max-width:600px)')
  })
  it('the cards are hidden by default in pages.css, at top level', () => {
    expect(pages).toContain('.wa-cards,.co-cards{display:none}')
    expect(enclosingMedia(pages, '.wa-cards,.co-cards{display:none}')).toBe('top')
  })
  it('the phone "show" rule outranks the default hide regardless of stylesheet order', () => {
    // .a+.b (0,2,0) beats .b (0,1,0), so lazy-loaded pages.css cannot re-hide the cards on phones.
    expect(admin).toMatch(/\.wa-table\+\.wa-cards/)
    expect(admin).not.toMatch(/(^|[}\s,])\.wa-cards\{display:block\}/)
  })
  it('no desktop-wide rule hides the tables', () => {
    expect(enclosingMedia(admin, '.co-table,.wa-table{display:none}')).not.toBe('top')
    expect(pages).not.toMatch(/\.(co|wa)-table\{display:none\}/)
  })
  it('every page that uses wa-/co- cards imports pages.css', () => {
    for (const file of ['./pages/WhatsApp.tsx', './pages/Homes.tsx']) expect(read(file)).toContain("import '../styles/pages.css'")
  })
  it('approval decision buttons are full-width and 44px on phones; cards cap at 720px', () => {
    expect(pages).toContain('@media(max-width:600px){.ap-acts .btn,.ap-lower .btn{flex:1 1 100%;min-height:44px}}')
    expect(pages).toMatch(/\.ap-list\{[^}]*max-width:720px/)
  })
})
