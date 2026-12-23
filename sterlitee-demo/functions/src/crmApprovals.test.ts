import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  type Data = Record<string, any>
  const docs = new Map<string, Data>()
  let wrote = false
  let n = 0
  const snap = (path: string) => ({ exists: docs.has(path), id: path.split('/').pop(), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const ref = (path: string) => ({ path, id: path.split('/').pop(), get: async () => snap(path) })
  const tx = {
    // Real Firestore refuses reads after a write in a transaction.
    get: async (target: any) => { if (wrote) throw new Error('read after write'); return target.query || target.col ? { docs: [...docs.keys()].filter(p => p.startsWith(`${(target.query ?? target).col}/`) && (!target.query || docs.get(p)![target.query.field] === target.query.value)).map(p => snap(p)) } : snap(target.path) },
    set: (r: { path: string }, data: Data) => { wrote = true; docs.set(r.path, data) },
    update: (r: { path: string }, patch: Data) => { wrote = true; const next = { ...docs.get(r.path), ...patch }; for (const key of Object.keys(next)) if (next[key] === '__delete') delete next[key]; docs.set(r.path, next) },
  }
  const db = {
    doc: ref,
    collection: (col: string) => ({ col, doc: () => ref(`${col}/auto${++n}`), where: (field: string, _op: string, value: unknown) => ({ query: { col, field, value } }) }),
    runTransaction: async (fn: (t: typeof tx) => Promise<unknown>) => { wrote = false; const before = new Map([...docs].map(([k, v]) => [k, structuredClone(v)])); try { return await fn(tx) } catch (e) { docs.clear(); before.forEach((v, k) => docs.set(k, v)); throw e } },
  }
  return { docs, db, reset: () => { docs.clear(); n = 0 } }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts', delete: () => '__delete' } }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { crmApprovalSubmit, crmApprovalDecide } = await import('./crmApprovals')
type Fn = (r: unknown) => Promise<any>
const as = (email: string | null, data: unknown) => ({ auth: email ? { token: { email, email_verified: true } } : undefined, data })
const submit = (email: string | null, data: unknown) => (crmApprovalSubmit as unknown as Fn)(as(email, data))
const decideAs = (email: string | null, data: unknown) => (crmApprovalDecide as unknown as Fn)(as(email, data))
const notes = () => [...fake.docs.entries()].filter(([p]) => p.startsWith('notifications/')).map(([, d]) => d)
const row = (path: string) => fake.docs.get(path) as Record<string, any>

beforeEach(() => {
  fake.reset()
  for (const [email, role] of [['exec@x.com', 'executive'], ['mgr@x.com', 'manager'], ['mgr2@x.com', 'manager'], ['boss@x.com', 'admin']]) fake.docs.set(`allowlist/${email}`, { role })
  fake.docs.set('crm_deals/D1', { stage: 'Negotiation' })
  fake.docs.set('crm_deals/D2', { stage: 'Negotiation' })
  fake.docs.set('crm_units/U1', { status: 'Available' })
})

describe('auth and validation', () => {
  it('rejects signed-out and unlisted callers', async () => {
    await expect(submit(null, { type: 'discount', subjectId: 'D1', amount: 1 })).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(submit('nobody@x.com', { type: 'discount', subjectId: 'D1', amount: 1 })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(decideAs(null, { id: 'a', decision: 'approve' })).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(decideAs('nobody@x.com', { id: 'a', decision: 'approve' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it.each([
    [{ type: 'discount', subjectId: '..', amount: 1 }], [{ type: 'discount', subjectId: '.', amount: 1 }], [{ type: 'discount', subjectId: '__x__', amount: 1 }],
    [{ type: 'bogus', subjectId: 'D1', amount: 1 }], [{ type: 'discount', subjectId: '', amount: 1 }], [{ type: 'discount', subjectId: 'a/b', amount: 1 }],
    [{ type: 'discount', subjectId: 'x'.repeat(201), amount: 1 }], [{ type: 'discount', subjectId: 'D1', amount: -1 }], [{ type: 'discount', subjectId: 'D1', amount: Infinity }],
    [{ type: 'discount', subjectId: 'D1', amount: '5' }], [{ type: 'discount', subjectId: 'D1', amount: 1, note: 'n'.repeat(501) }],
  ])('submit rejects %j', async data => {
    await expect(submit('exec@x.com', data)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('decide rejects bad input, unknown approval', async () => {
    await expect(decideAs('mgr@x.com', { id: 'a/b', decision: 'approve' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(decideAs('mgr@x.com', { id: 'a', decision: 'maybe' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(decideAs('mgr@x.com', { id: 'a', decision: 'approve', note: 'n'.repeat(501) })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(decideAs('mgr@x.com', { id: 'a', decision: 'reduce', amount: 'x' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(decideAs('mgr@x.com', { id: 'nope', decision: 'approve' })).rejects.toMatchObject({ code: 'not-found' })
  })
  it('submit needs the subject to exist', async () => {
    await expect(submit('exec@x.com', { type: 'discount', subjectId: 'NOPE', amount: 5 })).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('crmApprovalSubmit', () => {
  it('auto-approves a discount within the caller limit and applies it', async () => {
    const result = await submit('Mgr@X.com', { type: 'discount', subjectId: 'D1', amount: 50000, note: ' ok ' })
    expect(result.status).toBe('approved')
    const approval = row(`approvals/${result.id}`)
    expect(approval).toMatchObject({ status: 'approved', amount: 50000, requestedAmount: 50000, requestedBy: 'mgr@x.com', steps: [] })
    expect(approval.log).toEqual([expect.objectContaining({ action: 'auto-approve', by: 'mgr@x.com', note: 'ok' })])
    expect(row('crm_deals/D1')).toMatchObject({ approvedDiscount: 50000, discountApprovedBy: 'mgr@x.com', discountApprovalId: result.id })
    expect(notes()).toEqual([])
  })
  it('over the limit creates a pending approval and notifies the role holders but not the requester', async () => {
    const result = await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })
    const approval = row(`approvals/${result.id}`)
    expect(approval).toMatchObject({ status: 'pending', approverRoles: ['manager'], approverEmails: [], requestedBy: 'exec@x.com', amount: 1000, requestedAmount: 1000 })
    expect(approval.log[0]).toMatchObject({ action: 'submit' })
    expect(row('crm_deals/D1').approvedDiscount).toBeUndefined()
    expect(notes().map(n => n.toEmail).sort()).toEqual(['mgr2@x.com', 'mgr@x.com'])
    expect(notes()[0]).toMatchObject({ kind: 'approval_pending', approvalId: result.id, read: false })
  })
  it('uses the admin-edited settings, with a named person as approver', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { approvals: { chains: { discount: [{ upTo: null, steps: [{ kind: 'person', email: 'Mgr2@X.com' }] }] }, discountLimits: { executive: 10 } } } })
    const result = await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 11 })
    expect(row(`approvals/${result.id}`)).toMatchObject({ approverEmails: ['mgr2@x.com'], approverRoles: [] })
    expect(notes().map(n => n.toEmail)).toEqual(['mgr2@x.com'])
    expect((await submit('exec@x.com', { type: 'discount', subjectId: 'D2', amount: 10 })).status).toBe('approved')
  })
  it('lift and transfer always need approval, even for admin, and check the unit exists', async () => {
    const result = await submit('boss@x.com', { type: 'restriction-lift', subjectId: 'U1', amount: 0 })
    expect(result.status).toBe('pending')
    expect(notes().map(n => n.toEmail).sort()).toEqual(['info@sterlitee.com'])
    await expect(submit('boss@x.com', { type: 'owner-transfer', subjectId: 'D1', amount: 0, payload: { ownerParty: 'Landowner' } })).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('crmApprovalDecide', () => {
  const pending = async (subjectId = 'D1') => (await submit('exec@x.com', { type: 'discount', subjectId, amount: 200000 })).id as string
  it('walks manager then admin, applies the outcome on the last approval', async () => {
    const id = await pending()
    expect(row(`approvals/${id}`).steps).toHaveLength(2)
    await expect(decideAs('exec@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(await decideAs('mgr@x.com', { id, decision: 'approve', note: 'fine' })).toEqual({ id, status: 'pending' })
    expect(row(`approvals/${id}`)).toMatchObject({ approverRoles: ['admin'], approverEmails: [] })
    expect(row('crm_deals/D1').approvedDiscount).toBeUndefined()
    expect(notes().map(n => n.toEmail)).toContain('boss@x.com')
    expect(await decideAs('boss@x.com', { id, decision: 'approve' })).toEqual({ id, status: 'approved' })
    expect(row(`approvals/${id}`).log.map((e: any) => e.action)).toEqual(['submit', 'approve', 'approve'])
    expect(row('crm_deals/D1')).toMatchObject({ approvedDiscount: 200000, discountApprovedBy: 'boss@x.com', discountApprovalId: id })
  })
  it('a reduce writes the lower figure; a reject leaves the deal alone', async () => {
    const id = await pending()
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    await decideAs('boss@x.com', { id, decision: 'reduce', amount: 120000 })
    expect(row('crm_deals/D1').approvedDiscount).toBe(120000)
    expect(row(`approvals/${id}`)).toMatchObject({ amount: 120000, requestedAmount: 200000 })
    fake.docs.delete('crm_deals/D1'); fake.docs.set('crm_deals/D1', { stage: 'x' })
    const second = await pending()
    expect(await decideAs('mgr@x.com', { id: second, decision: 'reject', note: 'no' })).toEqual({ id: second, status: 'rejected' })
    expect(row('crm_deals/D1').approvedDiscount).toBeUndefined()
    await expect(decideAs('boss@x.com', { id: second, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('passes adminOverride and selfApprove from settings', async () => {
    const id = await pending()
    expect((await decideAs('boss@x.com', { id, decision: 'approve' })).status).toBe('pending')
    fake.docs.set('shared_documents/crm_settings', { doc: { approvals: { adminOverride: false } } })
    const other = await pending('D2')
    await expect(decideAs('boss@x.com', { id: other, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('a failed outcome rolls the approval back', async () => {
    const id = await pending()
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    fake.docs.delete('crm_deals/D1')
    await expect(decideAs('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'not-found' })
    expect(row(`approvals/${id}`).status).toBe('pending')
  })
})

describe('retries, fallback and final notices', () => {
  const ask = () => submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 1000 })
  it('a repeat submit while one is open returns the same approval', async () => {
    const first = await ask()
    const again = await ask()
    expect(again).toEqual(first)
    expect([...fake.docs.keys()].filter(p => p.startsWith('approvals/'))).toHaveLength(1)
  })
  it('a new request after an approved one is allowed and records what it supersedes', async () => {
    const old = (await submit('mgr@x.com', { type: 'discount', subjectId: 'D1', amount: 100 })).id
    const next = await ask()
    expect(next.id).not.toBe(old)
    expect(row(`approvals/${next.id}`).log[0]).toMatchObject({ action: 'submit', supersedes: old })
    expect(row(`approvals/${old}`).log[0].supersedes).toBeUndefined()
  })
  it('a rejected one does not block or get superseded', async () => {
    const first = await ask()
    await decideAs('mgr@x.com', { id: first.id, decision: 'reject' })
    const next = await ask()
    expect(next.id).not.toBe(first.id)
    expect(row(`approvals/${next.id}`).log[0].supersedes).toBeUndefined()
  })
  it('matches roles case-insensitively', async () => {
    fake.docs.set('allowlist/mgr3@x.com', { role: 'Manager' })
    const { id } = await ask()
    expect(notes().map(n => n.toEmail).sort()).toEqual(['mgr2@x.com', 'mgr3@x.com', 'mgr@x.com'])
    expect(row(`approvals/${id}`).log[0].notifyFallback).toBeUndefined()
  })
  it('a role with no members falls back to the admins and the owner, and logs it', async () => {
    fake.docs.delete('allowlist/mgr@x.com'); fake.docs.delete('allowlist/mgr2@x.com')
    const { id } = await ask()
    expect(notes().map(n => n.toEmail).sort()).toEqual(['boss@x.com', 'info@sterlitee.com'])
    expect(row(`approvals/${id}`).log[0]).toMatchObject({ action: 'submit', notifyFallback: true })
  })
  it('the requester is told when it is finally approved or rejected, but not mid-chain', async () => {
    const id = (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 200000 })).id
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    expect(notes().some(n => n.kind === 'approval_decided')).toBe(false)
    await decideAs('boss@x.com', { id, decision: 'approve' })
    const told = notes().filter(n => n.kind === 'approval_decided')
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({ toEmail: 'exec@x.com', approvalId: id, read: false })
    const other = (await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 5 })).id
    await decideAs('mgr@x.com', { id: other, decision: 'reject' })
    expect(notes().filter(n => n.kind === 'approval_decided' && n.approvalId === other)).toHaveLength(1)
  })
})

describe('discount larger than the deal', () => {
  it('is refused at submit, and a deal without a value is not checked', async () => {
    fake.docs.set('crm_deals/D3', { value: 1000 })
    await expect(submit('exec@x.com', { type: 'discount', subjectId: 'D3', amount: 1001 })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect((await submit('exec@x.com', { type: 'discount', subjectId: 'D3', amount: 1000 })).status).toBe('pending')
    expect((await submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 5 })).status).toBe('pending')
  })
})

describe('payload', () => {
  const transfer = (payload: unknown) => submit('exec@x.com', { type: 'owner-transfer', subjectId: 'U1', amount: 0, payload })
  it('owner-transfer stores an active party and optional share on the approval', async () => {
    const { id } = await transfer({ ownerParty: 'Landowner', ownerSharePct: 40 })
    expect(row(`approvals/${id}`).payload).toEqual({ ownerParty: 'Landowner', ownerSharePct: 40 })
    fake.reset(); fake.docs.set('allowlist/exec@x.com', { role: 'executive' }); fake.docs.set('crm_units/U1', {})
    expect(row(`approvals/${(await transfer({ ownerParty: 'Developer' })).id}`).payload).toEqual({ ownerParty: 'Developer' })
  })
  it.each([[undefined], [null], ['Landowner'], [[]], [{}], [{ ownerParty: 'Nobody' }], [{ ownerParty: 5 }], [{ ownerParty: 'Landowner', ownerSharePct: 101 }], [{ ownerParty: 'Landowner', ownerSharePct: -1 }], [{ ownerParty: 'Landowner', ownerSharePct: '5' }], [{ ownerParty: 'Landowner', extra: 1 }]])('owner-transfer refuses payload %j', async payload => {
    await expect(transfer(payload)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('an inactive or admin-removed party is refused', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { lists: { ownerParties: [{ id: 'Landowner', label: 'Landowner', active: false }, { id: 'c-trust', label: 'Trust', active: true }] } } })
    await expect(transfer({ ownerParty: 'Landowner' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(transfer({ ownerParty: 'c-trust' })).resolves.toMatchObject({ status: 'pending' })
  })
  it('discount and restriction-lift take no payload', async () => {
    await expect(submit('exec@x.com', { type: 'discount', subjectId: 'D1', amount: 5, payload: { ownerParty: 'Landowner' } })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(submit('exec@x.com', { type: 'restriction-lift', subjectId: 'U1', amount: 0, payload: {} })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect((await submit('exec@x.com', { type: 'restriction-lift', subjectId: 'U1', amount: 0, payload: null })).status).toBe('pending')
  })
})

describe('villa outcomes', () => {
  const events = () => [...fake.docs.entries()].filter(([p]) => p.startsWith('unit_events/')).map(([, d]) => d)
  const lift = async (note?: string) => (await submit('exec@x.com', { type: 'restriction-lift', subjectId: 'U1', amount: 0, ...(note ? { note } : {}) })).id as string
  const transfer = async (payload: unknown = { ownerParty: 'Landowner', ownerSharePct: 40 }, note?: string) => (await submit('exec@x.com', { type: 'owner-transfer', subjectId: 'U1', amount: 0, payload, ...(note ? { note } : {}) })).id as string
  it('a final approval of a lift clears the restriction and logs it with the reason, in the same call', async () => {
    fake.docs.set('crm_units/U1', { status: 'Available', restriction: { typeId: 'legal', reason: 'x', by: 'b', at: 1 } })
    const id = await lift('Court cleared it')
    expect(await decideAs('boss@x.com', { id, decision: 'approve' })).toEqual({ id, status: 'approved' })
    expect(row('crm_units/U1').restriction).toBeUndefined()
    expect(row('crm_units/U1').updatedBy).toBe('system:unit-controls')
    expect(events()).toEqual([expect.objectContaining({ unitId: 'U1', kind: 'lift', from: 'legal', to: '', by: 'boss@x.com', reason: 'Court cleared it' })])
  })
  it('a lift on a villa that is no longer restricted fails with failed-precondition and nothing changes', async () => {
    fake.docs.set('crm_units/U1', { status: 'Available', restriction: { typeId: 'legal' } })
    const id = await lift()
    fake.docs.set('crm_units/U1', { status: 'Available' })
    await expect(decideAs('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row(`approvals/${id}`).status).toBe('pending')
    expect(events()).toEqual([])
  })
  it('a rejection leaves the villa alone', async () => {
    fake.docs.set('crm_units/U1', { status: 'Available', restriction: { typeId: 'legal' } })
    const id = await lift()
    expect(await decideAs('boss@x.com', { id, decision: 'reject', note: 'no' })).toEqual({ id, status: 'rejected' })
    expect(row('crm_units/U1').restriction).toEqual({ typeId: 'legal' })
    expect(events()).toEqual([])
  })
  it('an owner transfer writes the party and share from the approval payload and logs from and to', async () => {
    fake.docs.set('crm_units/U1', { status: 'Available', ownerParty: 'Developer', ownerSharePct: 100 })
    const id = await transfer(undefined, 'Sale deed')
    await decideAs('boss@x.com', { id, decision: 'approve' })
    expect(row('crm_units/U1')).toMatchObject({ ownerParty: 'Landowner', ownerSharePct: 40, updatedBy: 'system:unit-controls' })
    expect(events()).toEqual([expect.objectContaining({ kind: 'owner', from: 'Developer 100%', to: 'Landowner 40%', by: 'boss@x.com', reason: 'Sale deed' })])
  })
  it('a transfer without a share removes the old share', async () => {
    fake.docs.set('crm_units/U1', { status: 'Available', ownerParty: 'Developer', ownerSharePct: 100 })
    const id = await transfer({ ownerParty: 'Landowner' })
    await decideAs('boss@x.com', { id, decision: 'approve' })
    expect(row('crm_units/U1').ownerParty).toBe('Landowner')
    expect(row('crm_units/U1').ownerSharePct).toBeUndefined()
    expect(events()[0]).toMatchObject({ from: 'Developer 100%', to: 'Landowner' })
  })
  it('a party removed between request and approval fails cleanly', async () => {
    const id = await transfer()
    fake.docs.set('shared_documents/crm_settings', { doc: { lists: { ownerParties: [{ id: 'Landowner', label: 'Landowner', active: false }] } } })
    await expect(decideAs('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_units/U1').ownerParty).toBeUndefined()
  })
  it('a villa deleted meanwhile gives not-found, not a crash', async () => {
    fake.docs.set('crm_units/U1', { restriction: { typeId: 'legal' } })
    const id = await lift()
    fake.docs.delete('crm_units/U1')
    await expect(decideAs('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'not-found' })
  })
  it('a mid-chain approval does not touch the villa', async () => {
    fake.docs.set('crm_units/U1', { restriction: { typeId: 'legal' } })
    fake.docs.set('shared_documents/crm_settings', { doc: { approvals: { chains: { 'restriction-lift': [{ upTo: null, steps: [{ kind: 'role', role: 'manager' }, { kind: 'role', role: 'admin' }] }] } } } })
    const id = await lift()
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    expect(row('crm_units/U1').restriction).toEqual({ typeId: 'legal' })
  })
})
