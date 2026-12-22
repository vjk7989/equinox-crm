import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './partners/occFirestore.testutil'

vi.mock('firebase-admin/firestore', async () => (await import('./partners/occFirestore.testutil')).firestoreMock)

const { APPROVAL_TYPES, DEFAULT_APPROVALS, buildSteps, registerApprovalType, sanitizeApprovals } = await import('./crm/approvalsLib')
const BUILT_IN = [...APPROVAL_TYPES]
const BUILT_IN_CHAINS = structuredClone(DEFAULT_APPROVALS.chains)
const { registerApproval, registeredApproval } = await import('./approvalRegistry')
const { crmApprovalDecide, crmApprovalSubmit, submitServerApproval } = await import('./crmApprovals')

const call = (fn: unknown, email: string, data: unknown) => (fn as { run: (value: object) => Promise<any> }).run({ data, auth: { uid: email, token: { email, email_verified: true } } })
const submit = (email: string, data: object) => call(crmApprovalSubmit, email, { amount: 0, subjectId: 'S1', ...data })
const decide = (email: string, id: string, decision: string, amount?: number) => call(crmApprovalDecide, email, { id, decision, amount })
const row = (path: string) => fake.docs.get(path)!
const approvalPaths = () => [...fake.docs.keys()].filter(path => path.startsWith('approvals/'))
const settings = (approvals: object) => fake.docs.set('shared_documents/crm_settings', { doc: { approvals } })
const chain = (role: string) => [{ upTo: null, steps: [{ kind: 'role' as const, role }] }]
const stamp = (text: string) => async (tx: any, db: any, approval: any) => void tx.update(db.doc(`test_things/${approval.subjectId}`), { result: text })

registerApproval('test-thing', chain('manager'), { collection: 'test_things', serverOnly: false, noReduce: false, approve: stamp('yes'), reject: stamp('no') })
registerApproval('test-plain', chain('manager'), { collection: 'test_things', serverOnly: false, noReduce: true, approve: stamp('yes') })

beforeEach(() => {
  fake.reset()
  for (const [email, role] of [['exec@x.com', 'executive'], ['mgr@x.com', 'manager'], ['mgr2@x.com', 'manager'], ['acc@x.com', 'accounts'], ['boss@x.com', 'admin']]) fake.docs.set(`allowlist/${email}`, { role })
  fake.docs.set('test_things/S1', { status: 'open' })
})

describe('a module adds a type without editing the core', () => {
  it('runs the module handler on approve, and on reject', async () => {
    const first = await submit('exec@x.com', { type: 'test-thing', amount: 10 })
    expect(row(`approvals/${first.id}`)).toMatchObject({ type: 'test-thing', status: 'pending', approverRoles: ['manager'] })
    expect(row('test_things/S1').result).toBeUndefined()
    await decide('mgr@x.com', first.id, 'approve')
    expect(row('test_things/S1').result).toBe('yes')
    const second = await submit('exec@x.com', { type: 'test-thing', amount: 10 })
    await decide('mgr@x.com', second.id, 'reject')
    expect(row('test_things/S1').result).toBe('no')
  })
  it('a type without a reject handler can still be rejected', async () => {
    const { id } = await submit('exec@x.com', { type: 'test-plain' })
    await decide('mgr@x.com', id, 'reject')
    expect(row(`approvals/${id}`).status).toBe('rejected')
    expect(row('test_things/S1')).toEqual({ status: 'open' })
  })
  it('honours noReduce both ways', async () => {
    const reducible = await submit('exec@x.com', { type: 'test-thing', amount: 10 })
    await decide('mgr@x.com', reducible.id, 'reduce', 4)
    expect(row(`approvals/${reducible.id}`)).toMatchObject({ status: 'approved', amount: 4 })
    const fixed = await submit('exec@x.com', { type: 'test-plain', amount: 10 })
    await expect(decide('mgr@x.com', fixed.id, 'reduce', 4)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(row(`approvals/${fixed.id}`).status).toBe('pending')
  })
  it('needs the subject in the collection the module named', async () => {
    fake.docs.set('crm_deals/S2', { value: 1 })
    await expect(submit('exec@x.com', { type: 'test-thing', subjectId: 'S2' })).rejects.toMatchObject({ code: 'not-found' })
  })
  it('the admin can replace the default chain in settings, and junk falls back to it', async () => {
    expect(sanitizeApprovals({ chains: { 'test-thing': chain('accounts') } }).chains['test-thing']).toEqual(chain('accounts'))
    for (const junk of [null, 'x', [], [{ upTo: -1, steps: [] }]]) expect(sanitizeApprovals({ chains: { 'test-thing': junk } }).chains['test-thing']).toEqual(chain('manager'))
  })
})

describe('the nine built-in types are unchanged', () => {
  it('keeps their names, order and default chains', () => {
    expect(BUILT_IN).toEqual(['discount', 'restriction-lift', 'owner-transfer', 'meta-budget', 'receipt-cancel', 'vendor-payment', 'refund', 'commission-payout', 'over-budget'])
    expect(APPROVAL_TYPES.slice(0, 9)).toEqual(BUILT_IN)
    for (const type of BUILT_IN) expect(sanitizeApprovals(undefined).chains[type]).toEqual(BUILT_IN_CHAINS[type])
  })
  it.each(['meta-budget', 'receipt-cancel', 'vendor-payment', 'refund', 'commission-payout', 'over-budget'])('%s stays server only', async type => {
    await expect(submit('boss@x.com', { type })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it.each(['meta-budget', 'receipt-cancel', 'vendor-payment', 'refund', 'commission-payout', 'over-budget'])('%s cannot be reduced', async type => {
    fake.docs.set('approvals/A', { type, subjectId: 'S1', amount: 10, status: 'pending', requestedBy: 'exec@x.com', steps: [{ approver: { kind: 'role', role: 'admin' }, status: 'pending' }], approverEmails: [], approverRoles: ['admin'], log: [] })
    await expect(decide('boss@x.com', 'A', 'reduce', 4)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it.each([
    ['meta-budget', 'meta_changes', 'pending', 'approved', 'rejected'],
    ['vendor-payment', 'crm_vendor_payments', 'requested', 'approved', 'rejected'],
    ['refund', 'crm_refunds', 'requested', 'approved', 'rejected'],
    ['commission-payout', 'crm_commission_payouts', 'requested', 'approved', 'rejected'],
    ['over-budget', 'crm_bills', 'pending-approval', 'open', 'rejected'],
  ])('%s moves its %s record', async (type, collection, waiting, approved, rejected) => {
    for (const [decision, wanted] of [['approve', approved], ['reject', rejected]]) {
      fake.docs.set(`${collection}/${decision}`, { status: waiting })
      const { id } = await submitServerApproval(fake.db, { type, subjectId: decision, amount: 1, requestedBy: 'exec@x.com', summary: '' })
      while (row(`approvals/${id}`).status === 'pending') await decide('boss@x.com', id, decision)
      expect(row(`${collection}/${decision}`).status).toBe(wanted)
    }
  })
  it('a finance subject cancelled while waiting is not marked rejected', async () => {
    fake.docs.set('crm_refunds/S1', { status: 'requested' })
    const { id } = await submitServerApproval(fake.db, { type: 'refund', subjectId: 'S1', amount: 1, requestedBy: 'exec@x.com', summary: '' })
    row('crm_refunds/S1').status = 'cancelled'
    await decide('boss@x.com', id, 'reject')
    expect(row('crm_refunds/S1').status).toBe('cancelled')
  })
  it('discount: can be submitted, reduced, and a rejection leaves the deal alone', async () => {
    fake.docs.set('crm_deals/S1', { value: 1000 })
    const first = await submit('exec@x.com', { type: 'discount', amount: 100 })
    await decide('mgr@x.com', first.id, 'reject')
    expect(row('crm_deals/S1')).toEqual({ value: 1000 })
    const second = await submit('exec@x.com', { type: 'discount', amount: 100 })
    await decide('mgr@x.com', second.id, 'reduce', 40)
    expect(row('crm_deals/S1').approvedDiscount).toBe(40)
  })
})

describe('unknown and unregistered types fail safely', () => {
  it.each(['nope', '', 'Test-Thing', 'test-thing ', 'constructor', '__proto__', 'toString', null, 7, ['test-thing']])('submit refuses %j', async type => {
    await expect(submit('boss@x.com', { type })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(approvalPaths()).toEqual([])
  })
  it('a stored approval of a type no module handles is refused and left pending', async () => {
    for (const type of ['removed-module', 'constructor', '__proto__', undefined]) {
      fake.docs.set('approvals/A', { type, subjectId: 'S1', amount: 0, status: 'pending', requestedBy: 'exec@x.com', steps: [{ approver: { kind: 'role', role: 'admin' }, status: 'pending' }], approverEmails: [], approverRoles: ['admin'], log: [] })
      const before = structuredClone([...fake.docs])
      await expect(decide('boss@x.com', 'A', 'approve')).rejects.toMatchObject({ code: 'failed-precondition' })
      expect([...fake.docs]).toEqual(before)
    }
  })
  it('server code asking for an unhandled type writes nothing', async () => {
    await expect(submitServerApproval(fake.db, { type: 'nope', subjectId: 'S1', amount: 0, requestedBy: 'exec@x.com', summary: '' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(approvalPaths()).toEqual([])
  })
})

describe('nobody decides their own request', () => {
  it('refuses the requester holding the approver role, and lets another holder decide', async () => {
    const { id } = await submit('mgr@x.com', { type: 'test-thing' })
    await expect(decide('mgr@x.com', id, 'approve')).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('test_things/S1').result).toBeUndefined()
    await decide('mgr2@x.com', id, 'approve')
    expect(row('test_things/S1').result).toBe('yes')
  })
  it('binds the admin too once the admin override is off; with it on the log says override', async () => {
    settings({ adminOverride: false, chains: { 'test-thing': chain('admin') } })
    const { id } = await submit('boss@x.com', { type: 'test-thing' })
    await expect(decide('boss@x.com', id, 'approve')).rejects.toMatchObject({ code: 'failed-precondition' })
    settings({})
    await decide('boss@x.com', id, 'approve')
    expect(row(`approvals/${id}`).log.at(-1)).toMatchObject({ action: 'approve', override: true })
  })
  it('a person step naming the requester falls back to an admin', () => {
    const own = sanitizeApprovals({ chains: { 'test-thing': [{ upTo: null, steps: [{ kind: 'person', email: 'MGR@x.com' }] }] } })
    expect(buildSteps('test-thing', 0, own, { email: 'mgr@x.com' })).toMatchObject([{ approver: { kind: 'role', role: 'admin' } }])
  })
})

// Refusing may mean throwing or ignoring; what counts is that the first definition stays in force. Last: a failure leaves the registry changed.
describe('a type cannot be taken over', () => {
  const rogue = { collection: 'test_things', serverOnly: false, noReduce: false, approve: stamp('rogue') }
  const attempt = (work: () => void) => { try { work() } catch { /* refusing by throwing is fine */ } }
  afterAll(() => { Object.assign(DEFAULT_APPROVALS.chains, structuredClone(BUILT_IN_CHAINS)) })

  it('registering a module type again keeps the first handler and chain', () => {
    const first = registeredApproval('test-plain')
    attempt(() => registerApproval('test-plain', chain('executive'), rogue))
    expect(registeredApproval('test-plain')).toBe(first)
    expect(DEFAULT_APPROVALS.chains['test-plain']).toEqual(chain('manager'))
    expect(APPROVAL_TYPES.filter(type => type === 'test-plain')).toHaveLength(1)
  })
  it('a built-in chain cannot be replaced', () => {
    attempt(() => registerApprovalType('vendor-payment', chain('executive')))
    expect(DEFAULT_APPROVALS.chains['vendor-payment']).toEqual(BUILT_IN_CHAINS['vendor-payment'])
  })
  it('a built-in handler cannot be replaced, so refunds stay server only', async () => {
    attempt(() => registerApproval('refund', chain('executive'), rogue))
    expect(registeredApproval('refund')).toBeUndefined()
    await expect(submit('exec@x.com', { type: 'refund' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
})
