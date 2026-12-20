import { beforeEach, describe, expect, it, vi } from 'vitest'

// A1.2 edge cases for the approvals client. React is replaced by a tiny hook runtime so useApprovals can be driven
// snapshot by snapshot without a DOM.
type Sub = { q: { filters: { field: string; op: string; value: unknown }[] }; next: (snapshot: unknown) => void; fail: (error: unknown) => void; stopped: boolean }
const sdk = vi.hoisted(() => ({ subs: [] as Sub[], calls: [] as unknown[][], error: null as unknown, result: { data: { id: 'a1', status: 'approved' } } as unknown }))
const hooks = vi.hoisted(() => ({ states: [] as unknown[], effects: [] as { deps: unknown[]; cleanup?: () => void }[], stateIndex: 0, effectIndex: 0 }))

vi.mock('react', () => ({
  useState: (initial: unknown) => {
    const key = hooks.stateIndex++
    if (!(key in hooks.states)) hooks.states[key] = initial
    return [hooks.states[key], (value: unknown) => { hooks.states[key] = typeof value === 'function' ? (value as (current: unknown) => unknown)(hooks.states[key]) : value }]
  },
  useEffect: (effect: () => (() => void) | void, deps: unknown[]) => {
    const key = hooks.effectIndex++
    const previous = hooks.effects[key]
    if (previous && deps.every((dep, index) => dep === previous.deps[index])) return
    previous?.cleanup?.()
    hooks.effects[key] = { deps, cleanup: effect() ?? undefined }
  },
}))
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, name: string) => ({ name }),
  where: (field: string, op: string, value: unknown) => ({ field, op, value }),
  query: (source: unknown, ...filters: unknown[]) => ({ source, filters }),
  onSnapshot: (q: Sub['q'], next: Sub['next'], fail: Sub['fail']) => {
    const sub: Sub = { q, next, fail, stopped: false }
    sdk.subs.push(sub)
    return () => { sub.stopped = true }
  },
}))
vi.mock('firebase/functions', () => ({ httpsCallable: (_f: unknown, name: string) => async (data: unknown) => { sdk.calls.push([name, data]); if (sdk.error !== null) throw sdk.error; return sdk.result } }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))

const client = await import('./approvalsClient')
const { approvalLabel, approverText, decideApproval, inboxQueries, myRequests, parseApproval, reduceError, useApprovals, waitingForMe } = client

const stored = (extra: Record<string, unknown> = {}) => ({ type: 'discount', subjectId: 'D1', amount: 500, requestedAmount: 500, requestedBy: 'exec@x.com', status: 'pending', approverEmails: [], approverRoles: ['manager'], steps: [], log: [{ at: 5, by: 'exec@x.com', action: 'submit' }], ...extra })
const snap = (docs: [string, Record<string, unknown>][]) => ({ docs: docs.map(([id, data]) => ({ id, data: () => data })) })
const shape = (q: Sub['q']) => q.filters.map(filter => `${filter.field} ${filter.op} ${String(filter.value)}`).join()
const render = (email: string, role: string) => { hooks.stateIndex = 0; hooks.effectIndex = 0; return useApprovals(email, role) }
const live = () => sdk.subs.filter(sub => !sub.stopped)
const subFor = (field: string) => live().find(sub => sub.q.filters[0].field === field) as Sub

beforeEach(() => {
  sdk.subs.length = 0; sdk.calls.length = 0; sdk.error = null; sdk.result = { data: { id: 'a1', status: 'approved' } }
  hooks.states.length = 0; hooks.effects.length = 0
})

describe('inboxQueries: the three shapes the approvals read rule can prove', () => {
  const shapes = (email: string, role: string) => inboxQueries(email, role).map(q => shape(q as unknown as Sub['q']))
  it('lower-cases and trims a mixed-case email and role (rule compares token email .lower() and the stored role)', () => {
    expect(shapes('  Exec@X.COM ', ' Manager ')).toEqual(['approverEmails array-contains exec@x.com', 'approverRoles array-contains manager', 'requestedBy == exec@x.com'])
  })
  it('a user with no role gets only the email and requester queries', () => {
    expect(shapes('a@x.com', '')).toEqual(['approverEmails array-contains a@x.com', 'requestedBy == a@x.com'])
  })
  it('every query carries exactly one filter, on a field the rule checks', () => {
    for (const q of inboxQueries('a@x.com', 'admin') as unknown as Sub['q'][]) {
      expect(q.filters).toHaveLength(1)
      expect(['approverEmails', 'approverRoles', 'requestedBy']).toContain(q.filters[0].field)
    }
  })
  it('an admin uses the same three shapes with role admin', () => {
    expect(shapes('Boss@X.com', 'admin')).toEqual(['approverEmails array-contains boss@x.com', 'approverRoles array-contains admin', 'requestedBy == boss@x.com'])
  })
  it('the owner (not on the allowlist, rule role admin) queries with role admin', () => {
    expect(shapes('Info@Sterlitee.com', 'admin')).toEqual(['approverEmails array-contains info@sterlitee.com', 'approverRoles array-contains admin', 'requestedBy == info@sterlitee.com'])
  })
})

describe('inbox lists with mixed-case input', () => {
  const rows = [parseApproval('w', stored({ approverEmails: ['me@x.com'], approverRoles: [] })), parseApproval('r', stored({ approverRoles: ['manager'] })), parseApproval('m', stored({ requestedBy: 'me@x.com', approverRoles: ['admin'] }))]
  it('waiting matches a mixed-case email and role', () => {
    expect(waitingForMe(rows, ' ME@X.com ', ' MANAGER').map(row => row.id).sort()).toEqual(['r', 'w'])
  })
  it('a user with no role sees only steps naming their email', () => {
    expect(waitingForMe(rows, 'me@x.com', '').map(row => row.id)).toEqual(['w'])
  })
  it('an empty-string role never matches a step with an empty role', () => {
    expect(waitingForMe([parseApproval('e', stored({ approverRoles: [''] }))], 'z@x.com', '')).toEqual([])
  })
  it('mine matches a mixed-case email', () => {
    expect(myRequests(rows, 'Me@X.com ').map(row => row.id)).toEqual(['m'])
  })
})

describe('useApprovals merges the three snapshots', () => {
  it('opens one listener per query and the same approval from two queries is shown once', () => {
    render('Me@X.com', 'manager')
    expect(live().map(sub => shape(sub.q))).toEqual(['approverEmails array-contains me@x.com', 'approverRoles array-contains manager', 'requestedBy == me@x.com'])
    const doc = stored({ requestedBy: 'me@x.com', approverRoles: ['manager'] })
    subFor('approverRoles').next(snap([['a1', doc]]))
    subFor('requestedBy').next(snap([['a1', doc], ['a2', stored({ requestedBy: 'me@x.com' })]]))
    const { rows, failed } = render('Me@X.com', 'manager')
    expect(rows.map(row => row.id).sort()).toEqual(['a1', 'a2'])
    expect(failed).toBe(false)
  })
  it('a deleted doc disappears once every snapshot that held it drops it', () => {
    render('me@x.com', 'manager')
    const doc = stored({ requestedBy: 'me@x.com' })
    subFor('approverRoles').next(snap([['a1', doc]]))
    subFor('requestedBy').next(snap([['a1', doc]]))
    subFor('approverRoles').next(snap([]))
    subFor('requestedBy').next(snap([]))
    expect(render('me@x.com', 'manager').rows).toEqual([])
  })
  it('a status change moves the approval from "waiting" to only "mine"', () => {
    render('me@x.com', 'manager')
    subFor('approverRoles').next(snap([['a1', stored({ requestedBy: 'me@x.com' })]]))
    subFor('requestedBy').next(snap([['a1', stored({ requestedBy: 'me@x.com' })]]))
    let rows = render('me@x.com', 'manager').rows
    expect(waitingForMe(rows, 'me@x.com', 'manager').map(row => row.id)).toEqual(['a1'])
    // The server decides: the doc leaves the role query and comes back approved on the requester query.
    subFor('approverRoles').next(snap([]))
    subFor('requestedBy').next(snap([['a1', stored({ requestedBy: 'me@x.com', status: 'approved', approverRoles: [] })]]))
    rows = render('me@x.com', 'manager').rows
    expect(waitingForMe(rows, 'me@x.com', 'manager')).toEqual([])
    expect(myRequests(rows, 'me@x.com').map(row => `${row.id}:${row.status}`)).toEqual(['a1:approved'])
  })
  it('one refused query marks the inbox failed', () => {
    render('me@x.com', 'manager')
    subFor('approverRoles').fail(new Error('permission-denied'))
    expect(render('me@x.com', 'manager').failed).toBe(true)
  })
  it('a user with no role opens two listeners only', () => {
    render('me@x.com', '')
    expect(live()).toHaveLength(2)
  })
  it('switching user stops the old listeners and does not show the previous user\'s approvals', () => {
    render('a@x.com', 'manager')
    subFor('approverRoles').next(snap([['secret', stored({ approverRoles: ['manager'] })]]))
    render('b@x.com', 'executive')
    expect(sdk.subs.slice(0, 3).every(sub => sub.stopped)).toBe(true)
    expect(render('b@x.com', 'executive').rows.map(row => row.id)).toEqual([])
  })
  it('dropping the role does not keep a stale snapshot from the old third listener', () => {
    render('me@x.com', 'manager')
    subFor('requestedBy').next(snap([['old', stored({ requestedBy: 'me@x.com' })]]))
    render('me@x.com', '')
    // Fresh listeners report nothing: the request was deleted meanwhile.
    for (const sub of live()) sub.next(snap([]))
    expect(render('me@x.com', '').rows.map(row => row.id)).toEqual([])
  })
})

describe('parseApproval with junk docs', () => {
  it('missing steps and a non-array log give empty lists', () => {
    const row = parseApproval('j', { status: 'pending', log: { 0: { action: 'submit' } }, steps: undefined })
    expect(row.steps).toEqual([])
    expect(row.log).toEqual([])
  })
  it('null and non-object steps and log entries do not throw', () => {
    const row = parseApproval('j', { steps: [null, 'x', 7], log: [null, 'oops', 3] })
    expect(row.steps).toHaveLength(3)
    for (const step of row.steps) expect(step.status).toBe('pending')
    for (const entry of row.log) expect(entry.at).toBe(0)
  })
  it('a string amount reads as 0 and requestedAmount falls back to it', () => {
    const row = parseApproval('j', { amount: '5000', requestedAmount: '6000' })
    expect(row.amount).toBe(0)
    expect(row.requestedAmount).toBe(0)
  })
  it('NaN and Infinity amounts read as 0', () => {
    expect(parseApproval('j', { amount: Number.NaN }).amount).toBe(0)
    expect(parseApproval('j', { amount: Number.POSITIVE_INFINITY }).amount).toBe(0)
  })
  it('an unknown status always parses to one of the three known ones', () => {
    for (const status of ['cancelled', 'APPROVED', 7, null, undefined]) expect(['pending', 'approved', 'rejected']).toContain(parseApproval('j', { status }).status)
  })
  it('non-string entries in approverEmails and approverRoles are dropped', () => {
    const row = parseApproval('j', { approverEmails: ['a@x.com', 5, null], approverRoles: 'manager' })
    expect(row.approverEmails).toEqual(['a@x.com'])
    expect(row.approverRoles).toEqual([])
  })
  it('an unknown log action becomes submit, and non-number from/to are dropped', () => {
    const [entry] = parseApproval('j', { log: [{ at: 1, by: 'a', action: 'hack', from: '1', to: null, override: 'yes' }] }).log
    expect(entry).toEqual({ at: 1, by: 'a', action: 'submit' })
  })
})

describe('reduceError', () => {
  it.each([
    ['0', 500, 'Enter the lower amount to approve'],
    ['500', 500, 'The reduced amount must be lower than the requested amount'],
    ['501', 500, 'The reduced amount must be lower than the requested amount'],
    ['-1', 500, 'Enter the lower amount to approve'],
    ['249.5', 500, 'Enter a whole rupee amount'],
    ['abc', 500, 'Enter the lower amount to approve'],
    ['', 500, 'Enter the lower amount to approve'],
    ['   ', 500, 'Enter the lower amount to approve'],
    ['Infinity', 500, 'Enter the lower amount to approve'],
    ['NaN', 500, 'Enter the lower amount to approve'],
    ['499.99', 500, 'Enter a whole rupee amount'],
    ['500.0', 500, 'The reduced amount must be lower than the requested amount'],
  ])('%j against %d', (raw, current, expected) => {
    expect(reduceError(raw, current)).toBe(expected)
  })
})

describe('decide error mapping', () => {
  const decide = async (thrown: unknown) => { sdk.error = thrown; return decideApproval('a1', 'approve', '') }
  it('a non-object throw gives the generic message', async () => {
    expect(await decide('boom')).toEqual({ ok: false, error: 'Request failed. Try again.' })
    expect(await decide(undefined)).toEqual({ ok: false, error: 'Request failed. Try again.' })
    expect(await decide(42)).toEqual({ ok: false, error: 'Request failed. Try again.' })
  })
  it('a network error does not leak the SDK wording', async () => {
    expect(await decide({ code: 'functions/unavailable', message: 'Failed to fetch' })).toEqual({ ok: false, error: 'Request failed. Try again.' })
    expect(await decide(new TypeError('NetworkError when attempting to fetch resource.'))).toEqual({ ok: false, error: 'Request failed. Try again.' })
    expect(await decide({ code: 'functions/internal', message: 'internal' })).toEqual({ ok: false, error: 'Request failed. Try again.' })
  })
  it('the server failed-precondition message is shown as written', async () => {
    expect(await decide({ code: 'functions/failed-precondition', message: 'This step is waiting for someone else' })).toEqual({ ok: false, error: 'This step is waiting for someone else' })
  })
  it('a blank or non-string server message falls back to the generic one', async () => {
    expect(await decide({ code: 'functions/failed-precondition', message: '   ' })).toEqual({ ok: false, error: 'Request failed. Try again.' })
    expect(await decide({ code: 'functions/not-found', message: { text: 'x' } })).toEqual({ ok: false, error: 'Request failed. Try again.' })
  })
  it('permission-denied is "Not permitted" whatever the message', async () => {
    expect(await decide({ code: 'functions/permission-denied', message: 'Missing or insufficient permissions.' })).toEqual({ ok: false, error: 'Not permitted' })
  })
  it('a null response body still resolves ok with empty strings', async () => {
    sdk.result = { data: null }
    expect(await decideApproval('a1', 'approve', '')).toEqual({ ok: true, id: '', status: '' })
  })
  it('a whitespace-only note is not sent', async () => {
    await decideApproval('a1', 'reject', '   ')
    expect(sdk.calls[0]).toEqual(['crmApprovalDecide', { id: 'a1', decision: 'reject' }])
  })
})

describe('labels with prototype keys', () => {
  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])('approvalLabel(%j) returns the raw string', type => {
    expect(approvalLabel(type)).toBe(type)
  })
  it.each(['constructor', 'toString', '__proto__'])('approverText for role %j returns the raw role', role => {
    expect(approverText({ kind: 'role', role })).toBe(role)
  })
})
