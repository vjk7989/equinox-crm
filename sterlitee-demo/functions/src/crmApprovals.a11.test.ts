import { beforeEach, describe, expect, it, vi } from 'vitest'

// Same transaction fake as crmApprovals.test.ts (reads before writes, rollback on throw), plus: transactions run one at a
// time like Firestore's serialised commits, and `retryNext` replays the next transaction body once to mimic a contention retry.
const fake = vi.hoisted(() => {
  type Data = Record<string, any>
  const docs = new Map<string, Data>()
  let wrote = false
  let n = 0
  let queue: Promise<unknown> = Promise.resolve()
  const state = { retryNext: false, runs: 0 }
  const snap = (path: string) => ({ exists: docs.has(path), id: path.split('/').pop(), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const ref = (path: string) => ({ path, id: path.split('/').pop(), get: async () => snap(path) })
  const tx = {
    get: async (target: any) => { if (wrote) throw new Error('read after write'); return target.query || target.col ? { docs: [...docs.keys()].filter(p => p.startsWith(`${(target.query ?? target).col}/`) && (!target.query || docs.get(p)![target.query.field] === target.query.value)).map(p => snap(p)) } : snap(target.path) },
    set: (r: { path: string }, data: Data) => { wrote = true; docs.set(r.path, data) },
    update: (r: { path: string }, patch: Data) => { wrote = true; docs.set(r.path, { ...docs.get(r.path), ...patch }) },
  }
  const once = async (fn: (t: typeof tx) => Promise<unknown>) => {
    wrote = false
    state.runs++
    const before = new Map([...docs].map(([k, v]) => [k, structuredClone(v)]))
    const restore = () => { docs.clear(); before.forEach((v, k) => docs.set(k, v)) }
    try {
      if (state.retryNext) { state.retryNext = false; await fn(tx); restore(); wrote = false; state.runs++ }
      return await fn(tx)
    } catch (e) { restore(); throw e }
  }
  const db = {
    doc: ref,
    collection: (col: string) => ({ col, doc: () => ref(`${col}/auto${++n}`), where: (field: string, _op: string, value: unknown) => ({ query: { col, field, value } }) }),
    runTransaction: (fn: (t: typeof tx) => Promise<unknown>) => { const run = queue.then(() => once(fn)); queue = run.catch(() => undefined); return run },
  }
  return { docs, db, state, reset: () => { docs.clear(); n = 0; state.retryNext = false; state.runs = 0 } }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { crmApprovalSubmit, crmApprovalDecide } = await import('./crmApprovals')
const exportsModule = await import('./phase3/approvalsExports')
type Fn = (r: unknown) => Promise<any>
const as = (email: string | null, data: unknown) => ({ auth: email ? { token: { email, email_verified: true } } : undefined, data })
const submit = (email: string | null, data: unknown) => (crmApprovalSubmit as unknown as Fn)(as(email, data))
const decideAs = (email: string | null, data: unknown) => (crmApprovalDecide as unknown as Fn)(as(email, data))
const raw = (fn: unknown, request: unknown) => (fn as Fn)(request)
const notes = () => [...fake.docs.entries()].filter(([p]) => p.startsWith('notifications/'))
const approvals = () => [...fake.docs.keys()].filter(p => p.startsWith('approvals/'))
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const settings = (approvals: unknown) => fake.docs.set('shared_documents/crm_settings', { doc: { approvals } })
const rejectedOrInvalid = { code: expect.stringMatching(/^(invalid-argument|failed-precondition)$/) }

beforeEach(() => {
  fake.reset()
  for (const [email, role] of [['exec@x.com', 'executive'], ['exec2@x.com', 'executive'], ['mgr@x.com', 'manager'], ['mgr2@x.com', 'manager'], ['boss@x.com', 'admin'], ['sales@x.com', 'sales']]) fake.docs.set(`allowlist/${email}`, { role })
  fake.docs.set('crm_deals/D1', { stage: 'Negotiation' })
  fake.docs.set('crm_deals/D2', { stage: 'Negotiation' })
  fake.docs.set('crm_units/U1', { status: 'Available' })
})
const pendingNotes = () => notes().filter(([, d]) => d.kind === 'approval_pending')
const decidedNotes = () => notes().filter(([, d]) => d.kind === 'approval_decided')

describe('exports', () => {
  it('phase3/approvalsExports re-exports both callables', () => {
    expect(exportsModule.crmApprovalSubmit).toBe(crmApprovalSubmit)
    expect(exportsModule.crmApprovalDecide).toBe(crmApprovalDecide)
  })
})

describe('auth edges', () => {
  it('an unverified email is unauthenticated on both callables', async () => {
    const unverified = (data: unknown) => ({ auth: { token: { email: 'exec@x.com', email_verified: false } }, data })
    await expect(raw(crmApprovalSubmit, unverified({ type: 'discount', subjectId: 'D1', amount: 1 }))).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(raw(crmApprovalDecide, unverified({ id: 'a', decision: 'approve' }))).rejects.toMatchObject({ code: 'unauthenticated' })
    expect(approvals()).toEqual([])
  })
  it('a token with no email, or a missing auth object, is unauthenticated', async () => {
    await expect(raw(crmApprovalSubmit, { auth: { token: { email_verified: true } }, data: { type: 'discount', subjectId: 'D1', amount: 1 } })).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(raw(crmApprovalSubmit, { data: { type: 'discount', subjectId: 'D1', amount: 1 } })).rejects.toMatchObject({ code: 'unauthenticated' })
  })
  it('a role with no discount limit entry counts as limit 0: 1 goes to approval, 0 auto-approves', async () => {
    const one = await submit('sales@x.com', { type: 'discount', subjectId: 'D1', amount: 1 })
    expect(one.status).toBe('pending')
    expect(row(`approvals/${one.id}`).approverRoles).toEqual(['manager'])
    const zero = await submit('sales@x.com', { type: 'discount', subjectId: 'D2', amount: 0 })
    expect(zero.status).toBe('approved')
  })
  it('an allowlist entry with no role field still submits (limit 0) but cannot decide a role step', async () => {
    fake.docs.set('allowlist/norole@x.com', {})
    const result = await submit('norole@x.com', { type: 'discount', subjectId: 'D1', amount: 5 })
    expect(result.status).toBe('pending')
    const id = (await submit('exec@x.com', { type: 'discount', subjectId: 'D2', amount: 5 })).id
    await expect(decideAs('norole@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

describe('submit validation edges', () => {
  it.each([
    ['type in a different case', { type: 'Discount', subjectId: 'D1', amount: 1 }],
    ['type missing', { subjectId: 'D1', amount: 1 }],
    ['subjectId only spaces', { type: 'discount', subjectId: '   ', amount: 1 }],
    ['subjectId missing', { type: 'discount', amount: 1 }],
    ['subjectId a number', { type: 'discount', subjectId: 12, amount: 1 }],
    ['amount NaN', { type: 'discount', subjectId: 'D1', amount: NaN }],
    ['amount -Infinity', { type: 'discount', subjectId: 'D1', amount: -Infinity }],
    ['amount missing', { type: 'discount', subjectId: 'D1' }],
    ['amount null', { type: 'discount', subjectId: 'D1', amount: null }],
    ['amount -0.01', { type: 'discount', subjectId: 'D1', amount: -0.01 }],
    ['note a number', { type: 'discount', subjectId: 'D1', amount: 1, note: 5 }],
    ['note an object', { type: 'discount', subjectId: 'D1', amount: 1, note: { text: 'x' } }],
  ])('rejects %s', async (_label, data) => {
    await expect(submit('exec@x.com', data)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(approvals()).toEqual([])
  })
  it('rejects a null data payload', async () => {
    await expect(submit('exec@x.com', null)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('subjectId of exactly 200 characters passes validation (then not-found), 201 is refused', async () => {
    await expect(submit('exec@x.com', { type: 'discount', subjectId: 'x'.repeat(200), amount: 1 })).rejects.toMatchObject({ code: 'not-found' })
    await expect(submit('exec@x.com', { type: 'discount', subjectId: 'x'.repeat(201), amount: 1 })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it.each(['..', '.', '__x__', '____', ' __D1__ '])('rejects the reserved id %j as a subjectId', async subjectId => {
    await expect(submit('exec@x.com', { type: 'discount', subjectId, amount: 1 })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it.each(['__x', 'x__', '...', '_x_'])('%j is not reserved: it passes validation and reaches the lookup', async subjectId => {
    await expect(submit('exec@x.com', { type: 'discount', subjectId, amount: 1 })).rejects.toMatchObject({ code: 'not-found' })
  })
  it('note of exactly 500 characters is kept, surrounding spaces are trimmed first', async () => {
    const result = await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1, note: `  ${'n'.repeat(500)}  ` })
    expect(row(`approvals/${result.id}`).log[0].note).toHaveLength(500)
  })
  it('a blank or null note writes no note key', async () => {
    const a = await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1, note: '   ' })
    const b = await submit('exec@x.com', { type: 'discount', subjectId: 'D2', amount: 1, note: null })
    expect(row(`approvals/${a.id}`).log[0]).not.toHaveProperty('note')
    expect(row(`approvals/${b.id}`).log[0]).not.toHaveProperty('note')
  })
  it('a subjectId with spaces around it is trimmed before the lookup', async () => {
    const result = await submit('exec@x.com', { type: 'discount', subjectId: '  D1 ', amount: 1 })
    expect(row(`approvals/${result.id}`).subjectId).toBe('D1')
  })
})

describe('decide validation edges', () => {
  const pendingOne = async () => (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })).id as string
  it.each([['Approve'], ['APPROVE'], [''], [undefined], [1]])('rejects decision %j', async decision => {
    const id = await pendingOne()
    await expect(decideAs('mgr@x.com', { id, decision })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(row(`approvals/${id}`).status).toBe('pending')
  })
  it.each([['missing', undefined], ['NaN', NaN], ['Infinity', Infinity], ['negative', -1], ['equal to the amount', 1000], ['above the amount', 1001]])('reduce with amount %s is refused and changes nothing', async (_label, amount) => {
    const id = await pendingOne()
    await expect(decideAs('mgr@x.com', { id, decision: 'reduce', ...(amount === undefined ? {} : { amount }) })).rejects.toMatchObject(rejectedOrInvalid)
    expect(row(`approvals/${id}`)).toMatchObject({ status: 'pending', amount: 1000 })
    expect(row('crm_deals/D1').approvedDiscount).toBeUndefined()
  })
  it('reduce to 0 is refused and leaves the deal untouched', async () => {
    const id = await pendingOne()
    await expect(decideAs('mgr@x.com', { id, decision: 'reduce', amount: 0 })).rejects.toMatchObject(rejectedOrInvalid)
    expect(row('crm_deals/D1')?.approvedDiscount).not.toBe(0)
  })
  it('an amount sent with approve is ignored', async () => {
    const id = await pendingOne()
    await decideAs('mgr@x.com', { id, decision: 'approve', amount: 1 })
    expect(row('crm_deals/D1').approvedDiscount).toBe(1000)
  })
  it('rejects a blank id, an id with a slash and an id that is a path segment', async () => {
    await expect(decideAs('mgr@x.com', { id: '  ', decision: 'approve' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(decideAs('mgr@x.com', { id: 'x/y', decision: 'approve' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(decideAs('mgr@x.com', { id: '..', decision: 'approve' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(decideAs('mgr@x.com', { id: '.', decision: 'approve' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(decideAs('mgr@x.com', { id: '__x__', decision: 'approve' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('a note that is not text is refused', async () => {
    const id = await pendingOne()
    await expect(decideAs('mgr@x.com', { id, decision: 'approve', note: 42 })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('submit behaviour edges', () => {
  it('auto-approves at exactly the limit and sends the next unit up for approval', async () => {
    const at = await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 50000 })
    expect(at.status).toBe('approved')
    expect(row(`approvals/${at.id}`).log).toEqual([expect.objectContaining({ action: 'auto-approve', by: 'mgr@x.com' })])
    const over = await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 50000.01 })
    expect(over.status).toBe('pending')
  })
  it('an executive (limit 0) asking for 0 is auto-approved and logged', async () => {
    const result = await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 0 })
    expect(result.status).toBe('approved')
    expect(row(`approvals/${result.id}`)).toMatchObject({ steps: [], approverEmails: [], approverRoles: [], amount: 0, requestedAmount: 0 })
    expect(row('crm_deals/D1')).toMatchObject({ approvedDiscount: 0, discountApprovedBy: 'exec@x.com', discountApprovalId: result.id })
  })
  it('the owner (not on the allowlist) is admin with no limit', async () => {
    const result = await submit('Info@Sterlitee.com', { type: 'discount', subjectId: 'D1', amount: 9_999_999 })
    expect(result.status).toBe('approved')
    expect(row(`approvals/${result.id}`).requestedBy).toBe('info@sterlitee.com')
  })
  it('limits are read server-side on every call, so an admin edit applies at once', async () => {
    expect((await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 500 })).status).toBe('pending')
    settings({ discountLimits: { Executive: 500 } })
    expect((await submit('exec@x.com', { type: 'discount', subjectId: 'D2', amount: 500 })).status).toBe('approved')
  })
  it('a discount on a unit id is not-found (discount subjects are deals)', async () => {
    await expect(submit('mgr@x.com', { type: 'discount', subjectId: 'U1', amount: 1 })).rejects.toMatchObject({ code: 'not-found' })
  })
  it('a new request after an approved one supersedes it: log records supersedes, the deal takes the new figure', async () => {
    const first = await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 40000 })
    const second = await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 45000 })
    expect(second.status).toBe('approved')
    expect(second.id).not.toBe(first.id)
    expect(row(`approvals/${second.id}`).log[0]).toMatchObject({ action: 'auto-approve', supersedes: first.id })
    expect(row('crm_deals/D1')).toMatchObject({ approvedDiscount: 45000, discountApprovalId: second.id })
    expect(row(`approvals/${first.id}`).log[0]).not.toHaveProperty('supersedes')
  })
  it('a pending request after an approved one also records supersedes, and the deal keeps the old figure until approval', async () => {
    const first = await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 40000 })
    const second = await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 60000 })
    expect(second.status).toBe('pending')
    expect(row(`approvals/${second.id}`).log[0]).toMatchObject({ action: 'submit', supersedes: first.id })
    expect(row('crm_deals/D1')).toMatchObject({ approvedDiscount: 40000, discountApprovalId: first.id })
  })
  it('supersedes names the latest approved one when there are several', async () => {
    let clock = 1_000
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => (clock += 1_000))
    try {
      const a = await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 1 })
      const b = await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 2 })
      const c = await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 3 })
      expect(row(`approvals/${b.id}`).log[0].supersedes).toBe(a.id)
      expect(row(`approvals/${c.id}`).log[0].supersedes).toBe(b.id)
    } finally { spy.mockRestore() }
  })
  it('a rejected request is not superseded, and does not block a new one', async () => {
    const id = (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })).id
    await decideAs('mgr@x.com', { id, decision: 'reject' })
    const next = await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 900 })
    expect(next.id).not.toBe(id)
    expect(next.status).toBe('pending')
    expect(row(`approvals/${next.id}`).log[0]).not.toHaveProperty('supersedes')
  })
  it('an approval on another subject is not superseded', async () => {
    await submit('mgr@x.com', { type: 'discount', subjectId: 'D2', amount: 10 })
    const result = await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 10 })
    expect(row(`approvals/${result.id}`).log[0]).not.toHaveProperty('supersedes')
  })
  it('a repeat submit while one is pending returns the same id, writes no new doc and sends no notifications', async () => {
    const first = await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })
    const docsBefore = approvals().length
    const notesBefore = structuredClone(notes())
    const again = await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })
    expect(again).toEqual({ id: first.id, status: 'pending' })
    expect(approvals()).toHaveLength(docsBefore)
    expect(notes()).toEqual(notesBefore)
  })
  // The open request wins whatever the repeat carries: a different amount, or a different requester, gets the existing id back.
  it('the dedup ignores a changed amount and a different requester on the same subject', async () => {
    const first = await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })
    expect((await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 5000 })).id).toBe(first.id)
    expect((await submit('exec2@x.com', { type: 'discount', subjectId: 'D1', amount: 2000 })).id).toBe(first.id)
    expect(row(`approvals/${first.id}`)).toMatchObject({ amount: 1000, requestedBy: 'exec@x.com' })
  })
  it('a repeat that would now auto-approve still returns the pending one and leaves the deal alone', async () => {
    const first = await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })
    expect(await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 10 })).toEqual({ id: first.id, status: 'pending' })
    expect(row('crm_deals/D1').approvedDiscount).toBeUndefined()
  })
  it('a pending one of a different type on the same subject is not deduplicated', async () => {
    const lift = await submit('exec@x.com', { type: 'restriction-lift', subjectId: 'U1', amount: 0 })
    const transfer = await submit('exec@x.com', { type: 'owner-transfer', subjectId: 'U1', amount: 0, payload: { ownerParty: 'Landowner' } })
    expect(transfer.id).not.toBe(lift.id)
    expect(row(`approvals/${transfer.id}`)).toMatchObject({ type: 'owner-transfer', status: 'pending' })
    expect((await submit('exec@x.com', { type: 'restriction-lift', subjectId: 'U1', amount: 0 })).id).toBe(lift.id)
  })
  it('stores requestedBy, approverEmails and approverRoles lower-cased, amount = requestedAmount', async () => {
    settings({ chains: { discount: [{ upTo: 10, steps: [{ kind: 'role', role: ' Manager ' }] }, { upTo: null, steps: [{ kind: 'person', email: ' MGR2@X.COM ' }] }] } })
    const role = await submit('EXEC@X.COM', { type: 'discount', subjectId: 'D1', amount: 10 })
    expect(row(`approvals/${role.id}`)).toMatchObject({ requestedBy: 'exec@x.com', approverRoles: ['manager'], approverEmails: [], amount: 10, requestedAmount: 10 })
    const person = await submit('Exec@X.com', { type: 'discount', subjectId: 'D2', amount: 11 })
    expect(row(`approvals/${person.id}`)).toMatchObject({ requestedBy: 'exec@x.com', approverEmails: ['mgr2@x.com'], approverRoles: [], amount: 11, requestedAmount: 11 })
  })
  it('no client-only fields leak into the approval doc', async () => {
    const result = await submit('exec@x.com', {
      type: 'discount', subjectId: 'D1', amount: 1000, note: 'hi',
      status: 'approved', requestedBy: 'boss@x.com', steps: [], approverEmails: ['exec@x.com'], approverRoles: ['executive'], requestedAmount: 1, log: [], approvedDiscount: 1000, extra: 'x',
    })
    const doc = row(`approvals/${result.id}`)
    expect(Object.keys(doc).sort()).toEqual(['amount', 'approverEmails', 'approverRoles', 'created', 'log', 'requestedAmount', 'requestedBy', 'status', 'steps', 'subjectId', 'type'])
    expect(doc).toMatchObject({ status: 'pending', requestedBy: 'exec@x.com', approverRoles: ['manager'], approverEmails: [], requestedAmount: 1000 })
    expect(doc.log).toHaveLength(1)
    expect(Object.keys(doc.log[0]).sort()).toEqual(['action', 'at', 'by', 'note'])
  })
  it('two racing submits on the same subject create one approval', async () => {
    const [a, b] = await Promise.all([
      submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 }),
      submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 }),
    ])
    expect(a.id).toBe(b.id)
    expect(approvals()).toHaveLength(1)
    expect(notes()).toHaveLength(2)
  })
})

describe('decide behaviour edges', () => {
  const pendingTwo = async () => (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 200000 })).id as string
  const pendingOne = async () => (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })).id as string

  it('the requester cannot decide, even when they hold the step role', async () => {
    const id = (await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 60000 })).id
    expect(row(`approvals/${id}`).approverRoles).toEqual(['manager'])
    await expect(decideAs('mgr@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(decideAs('mgr@x.com', { id, decision: 'reject' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect((await decideAs('mgr2@x.com', { id, decision: 'approve' })).status).toBe('approved')
  })
  it('the wrong role is refused, on the first step and on the second', async () => {
    const id = await pendingTwo()
    await expect(decideAs('exec2@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    await expect(decideAs('mgr2@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row(`approvals/${id}`).status).toBe('pending')
  })
  it('only the named person decides a person step', async () => {
    settings({ chains: { discount: [{ upTo: null, steps: [{ kind: 'person', email: 'mgr2@x.com' }] }] } })
    const id = (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 5 })).id
    await expect(decideAs('mgr@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect((await decideAs('MGR2@x.com', { id, decision: 'approve' })).status).toBe('approved')
  })
  it('admin override on (default): an admin decides the manager step, logged as override, and the chain moves on', async () => {
    const id = await pendingTwo()
    expect(await decideAs('boss@x.com', { id, decision: 'approve' })).toEqual({ id, status: 'pending' })
    const doc = row(`approvals/${id}`)
    expect(doc.log[1]).toMatchObject({ action: 'approve', by: 'boss@x.com', override: true })
    expect(doc.approverRoles).toEqual(['admin'])
    expect(row('crm_deals/D1').approvedDiscount).toBeUndefined()
  })
  it('admin override on: an admin may decide their own request', async () => {
    settings({ discountLimits: { admin: 0 } })
    const id = (await submit('boss@x.com', { type: 'discount', subjectId: 'D1', amount: 10 })).id
    expect((await decideAs('boss@x.com', { id, decision: 'approve' })).status).toBe('approved')
    expect(row(`approvals/${id}`).log[1]).toMatchObject({ override: true })
  })
  it('admin override off: an admin is refused on the manager step and on their own request', async () => {
    settings({ adminOverride: false, discountLimits: { admin: 0 } })
    const id = await pendingTwo()
    await expect(decideAs('boss@x.com', { id, decision: 'reject' })).rejects.toMatchObject({ code: 'failed-precondition' })
    const own = (await submit('boss@x.com', { type: 'discount', subjectId: 'D2', amount: 10 })).id
    await expect(decideAs('boss@x.com', { id: own, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    expect((await decideAs('boss@x.com', { id, decision: 'approve' })).status).toBe('approved')
    expect(row(`approvals/${id}`).log[2]).not.toHaveProperty('override')
  })
  it('an already decided id is refused for every decision and nothing changes', async () => {
    const id = await pendingOne()
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    const before = structuredClone(row(`approvals/${id}`))
    for (const decision of ['approve', 'reduce', 'reject']) {
      await expect(decideAs('mgr2@x.com', { id, decision, amount: 1 })).rejects.toMatchObject({ code: 'failed-precondition' })
      await expect(decideAs('boss@x.com', { id, decision, amount: 1 })).rejects.toMatchObject({ code: 'failed-precondition' })
    }
    expect(row(`approvals/${id}`)).toEqual(before)
    expect(row('crm_deals/D1')).toMatchObject({ approvedDiscount: 1000, discountApprovedBy: 'mgr@x.com' })
  })
  it('two approvers racing: the transaction re-read refuses the second', async () => {
    const id = await pendingOne()
    const results = await Promise.allSettled([decideAs('mgr@x.com', { id, decision: 'approve' }), decideAs('mgr2@x.com', { id, decision: 'reduce', amount: 1 })])
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected'])
    expect((results[1] as PromiseRejectedResult).reason).toMatchObject({ code: 'failed-precondition' })
    expect(row(`approvals/${id}`).log).toHaveLength(2)
    expect(row('crm_deals/D1')).toMatchObject({ approvedDiscount: 1000, discountApprovedBy: 'mgr@x.com' })
  })
  it('reduce on step one, then approve on the next step writes the reduced amount once, at the end', async () => {
    const id = await pendingTwo()
    expect((await decideAs('mgr@x.com', { id, decision: 'reduce', amount: 150000, note: 'too much' })).status).toBe('pending')
    expect(row(`approvals/${id}`)).toMatchObject({ amount: 150000, requestedAmount: 200000, approverRoles: ['admin'] })
    expect(row(`approvals/${id}`).log[1]).toMatchObject({ action: 'reduce', from: 200000, to: 150000, note: 'too much' })
    expect(row('crm_deals/D1')).toEqual({ stage: 'Negotiation' })
    expect((await decideAs('boss@x.com', { id, decision: 'approve' })).status).toBe('approved')
    expect(row('crm_deals/D1')).toEqual({ stage: 'Negotiation', approvedDiscount: 150000, discountApprovedBy: 'boss@x.com', discountApprovalId: id })
  })
  it('reject on the second step closes it, clears the approvers and leaves the deal alone', async () => {
    const id = await pendingTwo()
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    const before = pendingNotes().length
    expect((await decideAs('boss@x.com', { id, decision: 'reject', note: ' no ' })).status).toBe('rejected')
    expect(row(`approvals/${id}`)).toMatchObject({ status: 'rejected', approverRoles: [], approverEmails: [] })
    expect(row(`approvals/${id}`).log[2]).toMatchObject({ action: 'reject', note: 'no' })
    expect(row('crm_deals/D1').approvedDiscount).toBeUndefined()
    expect(pendingNotes()).toHaveLength(before)
    expect(decidedNotes().map(([p, d]) => [p, d.toEmail])).toEqual([[`notifications/approval-${id}-3-exec@x.com`, 'exec@x.com']])
    expect(decidedNotes()[0][1].title).toContain('rejected')
  })
  it('the outcome throwing on a one-step chain rolls back status, log, notifications and the deal', async () => {
    const id = await pendingOne()
    const before = structuredClone(row(`approvals/${id}`))
    const noteCount = notes().length
    fake.docs.delete('crm_deals/D1')
    await expect(decideAs('mgr@x.com', { id, decision: 'reduce', amount: 10 })).rejects.toMatchObject({ code: 'not-found' })
    expect(row(`approvals/${id}`)).toEqual(before)
    expect(notes()).toHaveLength(noteCount)
    expect(fake.docs.has('crm_deals/D1')).toBe(false)
  })
  it('a contention retry of the transaction body leaves one decision and no duplicate notifications', async () => {
    const id = await pendingTwo()
    fake.state.retryNext = true
    const runsBefore = fake.state.runs
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    expect(fake.state.runs - runsBefore).toBe(2)
    expect(row(`approvals/${id}`).log).toHaveLength(2)
    expect(notes().filter(([p]) => p.includes(`-${id}-2-`)).map(([, d]) => d.toEmail).sort()).toEqual(['boss@x.com', 'info@sterlitee.com'])
  })
})

describe('owner-transfer payload edges', () => {
  const transfer = (payload: unknown, extra: Record<string, unknown> = {}) => submit('exec@x.com', { type: 'owner-transfer', subjectId: 'U1', amount: 0, ...(payload === undefined ? {} : { payload }), ...extra })
  const lists = (ownerParties: unknown) => fake.docs.set('shared_documents/crm_settings', { doc: { lists: { ownerParties } } })
  it.each([
    ['no payload', undefined],
    ['null payload', null],
    ['an array', [{ ownerParty: 'Landowner' }]],
    ['an unknown party', { ownerParty: 'Nobody' }],
    ['a party in a different case', { ownerParty: 'landowner' }],
    ['a party with spaces', { ownerParty: ' Landowner ' }],
    ['the party label instead of a non-matching id', { ownerParty: 'Owner parties' }],
    ['share -1', { ownerParty: 'Landowner', ownerSharePct: -1 }],
    ['share 101', { ownerParty: 'Landowner', ownerSharePct: 101 }],
    ['share 100.01', { ownerParty: 'Landowner', ownerSharePct: 100.01 }],
    ['share NaN', { ownerParty: 'Landowner', ownerSharePct: NaN }],
    ['share Infinity', { ownerParty: 'Landowner', ownerSharePct: Infinity }],
    ['share a string', { ownerParty: 'Landowner', ownerSharePct: '40' }],
    ['share null', { ownerParty: 'Landowner', ownerSharePct: null }],
    ['an extra key', { ownerParty: 'Landowner', unitId: 'U9' }],
    ['a client status key', { ownerParty: 'Landowner', status: 'approved' }],
  ])('refuses %s with invalid-argument and writes nothing', async (_label, payload) => {
    await expect(transfer(payload)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(approvals()).toEqual([])
    expect(notes()).toEqual([])
  })
  it('refuses an inactive party, accepts an active admin-added one', async () => {
    lists([{ id: 'Developer', label: 'Developer', active: true }, { id: 'Landowner', label: 'Landowner', active: false }, { id: 'c-trust', label: 'Trust', active: true }])
    await expect(transfer({ ownerParty: 'Landowner' })).rejects.toMatchObject({ code: 'invalid-argument' })
    const ok = await transfer({ ownerParty: 'c-trust' })
    expect(row(`approvals/${ok.id}`).payload).toEqual({ ownerParty: 'c-trust' })
  })
  it('share 0 and 100 are both accepted (boundaries)', async () => {
    const zero = await transfer({ ownerParty: 'Landowner', ownerSharePct: 0 })
    expect(row(`approvals/${zero.id}`).payload).toEqual({ ownerParty: 'Landowner', ownerSharePct: 0 })
    fake.docs.set('crm_units/U2', { status: 'Available' })
    const full = await submit('exec@x.com', { type: 'owner-transfer', subjectId: 'U2', amount: 0, payload: { ownerParty: 'Developer', ownerSharePct: 100 } })
    expect(row(`approvals/${full.id}`).payload).toEqual({ ownerParty: 'Developer', ownerSharePct: 100 })
  })
  it('the payload is stored on the approval doc as sent, and nothing else is added', async () => {
    const result = await transfer({ ownerParty: 'Landowner', ownerSharePct: 37.5 })
    const doc = row(`approvals/${result.id}`)
    expect(doc.payload).toEqual({ ownerParty: 'Landowner', ownerSharePct: 37.5 })
    expect(Object.keys(doc).sort()).toEqual(['amount', 'approverEmails', 'approverRoles', 'created', 'log', 'payload', 'requestedAmount', 'requestedBy', 'status', 'steps', 'subjectId', 'type'])
  })
  it('a bad payload is refused before the unit lookup', async () => {
    await expect(submit('exec@x.com', { type: 'owner-transfer', subjectId: 'NOPE', amount: 0, payload: { ownerParty: 'Nobody' } })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('a discount or restriction-lift carrying any payload is refused, even an empty object or a valid transfer body', async () => {
    for (const payload of [{}, { ownerParty: 'Landowner' }, 'x', 0, false]) {
      await expect(submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 5, payload })).rejects.toMatchObject({ code: 'invalid-argument' })
      await expect(submit('exec@x.com', { type: 'restriction-lift', subjectId: 'U1', amount: 0, payload })).rejects.toMatchObject({ code: 'invalid-argument' })
    }
    expect(approvals()).toEqual([])
    expect(row('crm_deals/D1').approvedDiscount).toBeUndefined()
  })
  it('a discount doc carries no payload key', async () => {
    const result = await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 5, payload: null })
    expect(row(`approvals/${result.id}`)).not.toHaveProperty('payload')
  })
})

describe('discount vs deal value', () => {
  it('a discount above a known deal value is refused; exactly the value is allowed', async () => {
    fake.docs.set('crm_deals/D1', { stage: 'Negotiation', value: 1000 })
    await expect(submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 1000.01 })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(approvals()).toEqual([])
    expect(row('crm_deals/D1').approvedDiscount).toBeUndefined()
    expect((await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })).status).toBe('approved')
  })
  it('the cap applies to a request that would go for approval too, and sends no notification', async () => {
    fake.docs.set('crm_deals/D1', { stage: 'Negotiation', value: 500 })
    await expect(submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 501 })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(notes()).toEqual([])
  })
  it.each([['no value', {}], ['value 0', { value: 0 }], ['a text value', { value: '1000' }], ['a negative value', { value: -5 }], ['value null', { value: null }]])('a deal with %s is not checked', async (_label, extra) => {
    fake.docs.set('crm_deals/D1', { stage: 'Negotiation', ...extra })
    expect((await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 40000 })).status).toBe('approved')
  })
  it('the deal value does not cap a unit approval amount', async () => {
    fake.docs.set('crm_units/U1', { status: 'Available', value: 10 })
    expect((await submit('exec@x.com', { type: 'restriction-lift', subjectId: 'U1', amount: 50 })).status).toBe('pending')
  })
  // The value check runs before the dedup lookup, so an oversized repeat is refused rather than handed the open id.
  it('an oversized repeat while one is pending is refused, not deduplicated', async () => {
    fake.docs.set('crm_deals/D1', { stage: 'Negotiation', value: 5000 })
    const first = await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })
    await expect(submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 6000 })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(approvals()).toEqual([`approvals/${first.id}`])
  })
})

describe('notification edges', () => {
  it('the requester holding the notified role gets nothing; the other role holders do', async () => {
    const id = (await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 60000 })).id
    expect(notes().map(([, d]) => d.toEmail)).toEqual(['mgr2@x.com'])
    expect(notes()[0][1]).toMatchObject({ approvalId: id, kind: 'approval_pending' })
  })
  it('role fan-out is exactly the allowlist members of that role, ids lower-cased', async () => {
    fake.docs.set('allowlist/MGR3@X.com', { role: 'manager' })
    await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })
    expect(notes().map(([, d]) => d.toEmail).sort()).toEqual(['mgr2@x.com', 'mgr3@x.com', 'mgr@x.com'])
  })
  it('the admin step notifies allowlist admins and the owner', async () => {
    const id = (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 200000 })).id
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    expect(notes().filter(([p]) => p.includes(`-${id}-2-`)).map(([, d]) => d.toEmail).sort()).toEqual(['boss@x.com', 'info@sterlitee.com'])
  })
  it('ids are deterministic: approval-<id>-<turn>-<email>', async () => {
    const id = (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 200000 })).id
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    expect(notes().map(([p]) => p).sort()).toEqual([
      `notifications/approval-${id}-1-mgr2@x.com`, `notifications/approval-${id}-1-mgr@x.com`,
      `notifications/approval-${id}-2-boss@x.com`, `notifications/approval-${id}-2-info@sterlitee.com`,
    ].sort())
  })
  it('the title carries the reduced amount for the next approver', async () => {
    const id = (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 200000 })).id
    await decideAs('mgr@x.com', { id, decision: 'reduce', amount: 150000 })
    expect(row(`notifications/approval-${id}-2-boss@x.com`).title).toContain('150000')
  })
  it('a final approve tells only the requester, with kind approval_decided and the final amount', async () => {
    const id = (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })).id
    const before = pendingNotes().length
    await decideAs('mgr@x.com', { id, decision: 'reduce', amount: 800 })
    expect(pendingNotes()).toHaveLength(before)
    expect(decidedNotes()).toHaveLength(1)
    expect(decidedNotes()[0]).toEqual([`notifications/approval-${id}-2-exec@x.com`, expect.objectContaining({ toEmail: 'exec@x.com', kind: 'approval_decided', approvalId: id, read: false })])
    expect(decidedNotes()[0][1].title).toContain('800')
  })
  it('mid-chain steps do not tell the requester', async () => {
    const id = (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 200000 })).id
    await decideAs('mgr@x.com', { id, decision: 'reduce', amount: 150000 })
    expect(decidedNotes()).toEqual([])
    await decideAs('boss@x.com', { id, decision: 'approve' })
    expect(decidedNotes().map(([, d]) => d.toEmail)).toEqual(['exec@x.com'])
  })
  it('an auto-approved request sends no decided notice (the requester did it)', async () => {
    await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 10 })
    expect(notes()).toEqual([])
  })
  it('a refused decide on a closed approval sends nothing more', async () => {
    const id = (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })).id
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    const before = structuredClone(notes())
    await expect(decideAs('mgr2@x.com', { id, decision: 'reject' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(notes()).toEqual(before)
  })
  it('a role with no members falls back to the admins plus the owner, logged as notifyFallback', async () => {
    settings({ chains: { discount: [{ upTo: null, steps: [{ kind: 'role', role: 'director' }] }] } })
    const result = await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 5 })
    expect(row(`approvals/${result.id}`).approverRoles).toEqual(['director'])
    expect(notes().map(([, d]) => d.toEmail).sort()).toEqual(['boss@x.com', 'info@sterlitee.com'])
    expect(row(`approvals/${result.id}`).log[0]).toMatchObject({ action: 'submit', notifyFallback: true })
  })
  it('the fallback also applies on a later step, and is logged on that step entry', async () => {
    settings({ chains: { discount: [{ upTo: null, steps: [{ kind: 'role', role: 'manager' }, { kind: 'role', role: 'director' }] }] } })
    const id = (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 5 })).id
    expect(row(`approvals/${id}`).log[0]).not.toHaveProperty('notifyFallback')
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    expect(row(`approvals/${id}`).log[1]).toMatchObject({ action: 'approve', notifyFallback: true })
    expect(notes().filter(([p]) => p.includes(`-${id}-2-`)).map(([, d]) => d.toEmail).sort()).toEqual(['boss@x.com', 'info@sterlitee.com'])
  })
  it('a role whose only member is the requester falls back to the admins', async () => {
    settings({ chains: { discount: [{ upTo: null, steps: [{ kind: 'role', role: 'sales' }] }] } })
    const id = (await submit('sales@x.com', { type: 'discount', subjectId: 'D1', amount: 5 })).id
    expect(notes().map(([, d]) => d.toEmail).sort()).toEqual(['boss@x.com', 'info@sterlitee.com'])
    expect(row(`approvals/${id}`).log[0].notifyFallback).toBe(true)
  })
  it('the fallback does not notify an admin requester about their own request', async () => {
    settings({ discountLimits: { admin: 0 }, chains: { discount: [{ upTo: null, steps: [{ kind: 'role', role: 'director' }] }] } })
    await submit('boss@x.com', { type: 'discount', subjectId: 'D1', amount: 5 })
    expect(notes().map(([, d]) => d.toEmail)).not.toContain('boss@x.com')
  })
  it('a named person step never uses the fallback', async () => {
    settings({ chains: { discount: [{ upTo: null, steps: [{ kind: 'person', email: 'ghost@x.com' }] }] } })
    const id = (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 5 })).id
    expect(notes().map(([, d]) => d.toEmail)).toEqual(['ghost@x.com'])
    expect(row(`approvals/${id}`).log[0]).not.toHaveProperty('notifyFallback')
  })
  it('allowlist roles match case-insensitively: role "Manager" is notified and can decide', async () => {
    fake.docs.set('allowlist/mgr3@x.com', { role: 'Manager' })
    fake.docs.set('allowlist/mgr4@x.com', { role: 'MANAGER' })
    const id = (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })).id
    expect(notes().map(([, d]) => d.toEmail).sort()).toEqual(['mgr2@x.com', 'mgr3@x.com', 'mgr4@x.com', 'mgr@x.com'])
    expect((await decideAs('mgr3@x.com', { id, decision: 'approve' })).status).toBe('approved')
  })
  // decide() trims the role before comparing, so a padded role can approve; the fan-out must match it the same way.
  it('an allowlist role with surrounding spaces is notified, as decide() already accepts it', async () => {
    fake.docs.set('allowlist/mgr3@x.com', { role: ' Manager ' })
    await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })
    expect(notes().map(([, d]) => d.toEmail)).toContain('mgr3@x.com')
  })
  it('an allowlist entry with a non-text role is skipped, not crashed on', async () => {
    fake.docs.set('allowlist/odd@x.com', { role: 7 })
    fake.docs.set('allowlist/none@x.com', {})
    await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })
    expect(notes().map(([, d]) => d.toEmail).sort()).toEqual(['mgr2@x.com', 'mgr@x.com'])
  })
})
