import { beforeEach, describe, expect, it, vi } from 'vitest'

const sdk = vi.hoisted(() => ({ calls: [] as unknown[][], queries: [] as unknown[], result: { data: { id: 'a1', status: 'approved' } } as unknown, error: null as unknown }))
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, name: string) => ({ name }),
  where: (field: string, op: string, value: unknown) => ({ field, op, value }),
  query: (source: unknown, ...filters: unknown[]) => { const built = { source, filters }; sdk.queries.push(built); return built },
  onSnapshot: vi.fn(),
}))
vi.mock('firebase/functions', () => ({ httpsCallable: (_f: unknown, name: string) => async (data: unknown) => { sdk.calls.push([name, data]); if (sdk.error) throw sdk.error; return sdk.result } }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))
vi.mock('react', () => ({ useEffect: vi.fn(), useState: vi.fn() }))

const client = await import('./approvalsClient')
const row = (extra: Record<string, unknown> = {}) => client.parseApproval('a1', { type: 'discount', subjectId: 'D1', amount: 500, requestedAmount: 500, requestedBy: 'exec@x.com', status: 'pending', approverEmails: [], approverRoles: ['manager'], steps: [], log: [{ at: 5, by: 'exec@x.com', action: 'submit' }], ...extra })

beforeEach(() => { sdk.calls.length = 0; sdk.queries.length = 0; sdk.error = null; sdk.result = { data: { id: 'a1', status: 'approved' } } })

describe('parseApproval', () => {
  it('reads a stored approval and survives junk', () => {
    expect(row()).toMatchObject({ id: 'a1', type: 'discount', amount: 500, status: 'pending', approverRoles: ['manager'] })
    const junk = client.parseApproval('x', { steps: [null, 4], log: 'no', approverEmails: [1, 'a@x.com'], amount: 'big', status: 'weird' })
    expect(junk).toMatchObject({ amount: 0, status: 'rejected', approverEmails: ['a@x.com'], log: [] })
    expect(junk.steps).toHaveLength(2)
  })
  it('keeps reduce amounts and the override flag in the log', () => {
    const parsed = row({ log: [{ at: 9, by: 'a@x.com', action: 'reduce', from: 500, to: 300, note: 'ok', override: true }] })
    expect(parsed.log[0]).toEqual({ at: 9, by: 'a@x.com', action: 'reduce', note: 'ok', from: 500, to: 300, override: true })
  })
})

describe('inbox lists', () => {
  const rows = [row(), row({ requestedBy: 'x@x.com', approverRoles: [], approverEmails: ['me@x.com'], log: [{ at: 50, by: 'x', action: 'submit' }] }), row({ status: 'approved' }), row({ approverRoles: ['admin'] })]
  it('waiting: open, and my email or my role is on the current step', () => {
    expect(client.waitingForMe(rows, 'ME@x.com', 'manager').map(r => r.log[0].at)).toEqual([50, 5])
    expect(client.waitingForMe(rows, 'me@x.com', '')).toHaveLength(1)
    expect(client.waitingForMe(rows, 'nobody@x.com', 'executive')).toEqual([])
  })
  it('mine: everything I asked for, any status, newest first', () => {
    expect(client.myRequests(rows, 'Exec@X.com')).toHaveLength(3)
    expect(client.myRequests(rows, 'x@x.com')).toHaveLength(1)
  })
})

describe('inboxQueries', () => {
  it('builds the three queries the rules can prove, lower-cased', () => {
    client.inboxQueries('Me@X.com', 'Manager')
    expect(sdk.queries.map(q => (q as { filters: unknown[] }).filters[0])).toEqual([
      { field: 'approverEmails', op: 'array-contains', value: 'me@x.com' }, { field: 'approverRoles', op: 'array-contains', value: 'manager' }, { field: 'requestedBy', op: '==', value: 'me@x.com' },
    ])
  })
  it('skips the role query when the user has no role', () => {
    client.inboxQueries('me@x.com', '')
    expect(sdk.queries).toHaveLength(2)
  })
})

describe('callables', () => {
  it('decide sends the note and, for reduce, the amount', async () => {
    expect(await client.decideApproval('a1', 'reduce', ' ok ', 300)).toEqual({ ok: true, id: 'a1', status: 'approved' })
    await client.decideApproval('a1', 'approve', '   ')
    expect(sdk.calls).toEqual([['crmApprovalDecide', { id: 'a1', decision: 'reduce', note: 'ok', amount: 300 }], ['crmApprovalDecide', { id: 'a1', decision: 'approve' }]])
  })
  it('submit sends type, subject, amount', async () => {
    await client.submitApproval('discount', 'D1', 200, 'why')
    expect(sdk.calls[0]).toEqual(['crmApprovalSubmit', { type: 'discount', subjectId: 'D1', amount: 200, note: 'why' }])
  })
  it('shows the server wording for refusals and a plain message otherwise', async () => {
    sdk.error = { code: 'functions/failed-precondition', message: 'This step is waiting for someone else' }
    expect(await client.decideApproval('a1', 'approve', '')).toEqual({ ok: false, error: 'This step is waiting for someone else' })
    sdk.error = { code: 'functions/permission-denied', message: 'x' }
    expect(await client.decideApproval('a1', 'approve', '')).toEqual({ ok: false, error: 'Not permitted' })
    sdk.error = { code: 'functions/internal', message: 'internal' }
    expect(await client.decideApproval('a1', 'approve', '')).toEqual({ ok: false, error: 'Request failed. Try again.' })
    sdk.error = new Error('offline')
    expect((await client.decideApproval('a1', 'approve', '')).ok).toBe(false)
  })
})

describe('helpers', () => {
  it('reduceError wants a number below the current amount', () => {
    expect(client.reduceError('', 500)).not.toBe('')
    expect(client.reduceError('abc', 500)).not.toBe('')
    expect(client.reduceError('-1', 500)).not.toBe('')
    expect(client.reduceError('500', 500)).not.toBe('')
    expect(client.reduceError('0', 500)).not.toBe('')
    expect(client.reduceError('499', 500)).toBe('')
  })
  it('names approval types and approvers', () => {
    expect(client.approvalLabel('discount')).toBe('Discount')
    expect(client.approvalLabel('something-new')).toBe('something-new')
    expect(client.approverText({ kind: 'role', role: 'manager' }, { manager: 'Sales Manager' })).toBe('Sales Manager')
    expect(client.approverText({ kind: 'person', email: 'a@x.com' })).toBe('a@x.com')
  })
})

describe('payload', () => {
  it('submit sends the payload, parse keeps it, text reads it', async () => {
    await client.submitApproval('owner-transfer', 'U1', 0, '', { ownerParty: 'Landowner', ownerSharePct: 40 })
    expect(sdk.calls[0]).toEqual(['crmApprovalSubmit', { type: 'owner-transfer', subjectId: 'U1', amount: 0, payload: { ownerParty: 'Landowner', ownerSharePct: 40 } }])
    const parsed = row({ type: 'owner-transfer', payload: { ownerParty: 'Landowner', ownerSharePct: 40 } })
    expect(parsed.payload).toEqual({ ownerParty: 'Landowner', ownerSharePct: 40 })
    expect(row({ payload: 'junk' }).payload).toBeUndefined()
    expect(client.payloadText(parsed.payload, { Landowner: 'Land owner' })).toBe('New owner: Land owner (40%)')
    expect(client.payloadText({ ownerParty: 'Developer' })).toBe('New owner: Developer')
    expect(client.payloadText({ ownerParty: 'constructor' })).toBe('New owner: constructor')
    expect(client.payloadText(undefined)).toBe('')
  })
})
