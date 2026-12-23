import { beforeEach, describe, expect, it, vi } from 'vitest'

// Same shape as the fake in crmApprovals.test.ts, but with optimistic concurrency: writes are buffered, and a commit whose
// reads changed underneath it is discarded and the callback re-run, as Firestore does.
const fake = vi.hoisted(() => {
  type Data = Record<string, any>
  const docs = new Map<string, Data>()
  const versions = new Map<string, number>()
  const state = { n: 0, clock: 0, attempts: 0, beforeCommit: null as null | (() => void), handlers: {} as Record<string, (e: unknown) => Promise<unknown>> }
  const bump = (path: string) => versions.set(path, (versions.get(path) ?? 0) + 1)
  const put = (path: string, data: Data) => { docs.set(path, data); bump(path) }
  const drop = (path: string) => { docs.delete(path); bump(path) }
  const snap = (path: string) => ({ exists: docs.has(path), id: path.split('/').pop(), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const ref = (path: string) => ({ path, id: path.split('/').pop(), get: async () => snap(path) })
  const apply = (op: { kind: 'set' | 'update'; path: string; data: Data }) => {
    if (op.kind === 'set') return put(op.path, structuredClone(op.data))
    if (!docs.has(op.path)) throw Object.assign(new Error(`update on missing ${op.path}`), { code: 'not-found' })
    const next = { ...docs.get(op.path), ...structuredClone(op.data) }
    for (const key of Object.keys(next)) if (next[key] === '__delete') delete next[key]
    put(op.path, next)
  }
  const db = {
    doc: ref,
    collection: (col: string) => ({ col, doc: () => ref(`${col}/auto${++state.n}`), where: (field: string, _op: string, value: unknown) => ({ query: { col, field, value } }) }),
    batch: () => { const ops: { kind: 'set'; path: string; data: Data }[] = []; return { set: (r: { path: string }, data: Data) => { ops.push({ kind: 'set', path: r.path, data }) }, commit: async () => { ops.forEach(apply) } } },
    runTransaction: async (fn: (t: unknown) => Promise<unknown>) => {
      for (let attempt = 0; attempt < 5; attempt++) {
        state.attempts++
        const reads = new Map<string, number>()
        const ops: { kind: 'set' | 'update'; path: string; data: Data }[] = []
        let wrote = false
        const tx = {
          get: async (target: any) => {
            // Real Firestore refuses reads after a write in a transaction.
            if (wrote) throw new Error('read after write')
            await Promise.resolve()
            if (target.query || target.col) {
              const q = target.query ?? target
              const paths = [...docs.keys()].filter(p => p.startsWith(`${q.col}/`) && (!target.query || docs.get(p)![q.field] === q.value))
              paths.forEach(p => reads.set(p, versions.get(p) ?? 0))
              return { docs: paths.map(p => snap(p)) }
            }
            reads.set(target.path, versions.get(target.path) ?? 0)
            return snap(target.path)
          },
          set: (r: { path: string }, data: Data) => { wrote = true; ops.push({ kind: 'set', path: r.path, data }) },
          update: (r: { path: string }, data: Data) => { wrote = true; ops.push({ kind: 'update', path: r.path, data }) },
        }
        const result = await fn(tx)
        const hook = state.beforeCommit
        state.beforeCommit = null
        hook?.()
        if ([...reads].some(([p, v]) => (versions.get(p) ?? 0) !== v)) continue
        ops.forEach(apply)
        return result
      }
      throw Object.assign(new Error('too much contention'), { code: 'aborted' })
    },
  }
  return { docs, put, drop, db, state, reset: () => { docs.clear(); versions.clear(); state.n = 0; state.clock = 0; state.attempts = 0; state.beforeCommit = null } }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => `__ts${++fake.state.clock}`, delete: () => '__delete' } }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentUpdated: (_p: string, h: (e: unknown) => Promise<unknown>) => (fake.state.handlers.history = h) }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_o: unknown, h: (e: unknown) => Promise<unknown>) => (fake.state.handlers.expire = h) }))

const { crmApprovalSubmit, crmApprovalDecide } = await import('./crmApprovals')
await import('./unitControls')
type Fn = (r: unknown) => Promise<any>
const as = (email: string | null, data: unknown) => ({ auth: email ? { token: { email, email_verified: true } } : undefined, data })
const submit = (email: string | null, data: unknown) => (crmApprovalSubmit as unknown as Fn)(as(email, data))
const decideAs = (email: string | null, data: unknown) => (crmApprovalDecide as unknown as Fn)(as(email, data))
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const events = () => [...fake.docs.entries()].filter(([p]) => p.startsWith('unit_events/')).map(([, d]) => d)
const runHistory = (before: unknown, after: unknown) => fake.state.handlers.history({ data: { before: { data: () => before }, after: { data: () => after } }, params: { id: 'U1' } })

const RESTRICTION = { typeId: 'legal', reason: 'court', by: 'legal@x.com', at: 1 }
const LIFT_CHAIN = (steps: unknown[]) => ({ chains: { 'restriction-lift': [{ upTo: null, steps }] } })
const OWNER_CHAIN = (steps: unknown[]) => ({ chains: { 'owner-transfer': [{ upTo: null, steps }] } })
const MANAGER_THEN_ADMIN = [{ kind: 'role', role: 'manager' }, { kind: 'role', role: 'admin' }]
const settings = (doc: Record<string, unknown>) => fake.put('shared_documents/crm_settings', { doc })
const parties = (list: { id: string; active: boolean }[]) => ({ ownerParties: list.map(p => ({ ...p, label: p.id })) })

const lift = async (note?: string, amount = 0) => (await submit('exec@x.com', { type: 'restriction-lift', subjectId: 'U1', amount, ...(note ? { note } : {}) })).id as string
const transfer = async (payload: unknown = { ownerParty: 'Landowner', ownerSharePct: 40 }, note?: string) => (await submit('exec@x.com', { type: 'owner-transfer', subjectId: 'U1', amount: 0, payload, ...(note ? { note } : {}) })).id as string
const changedKeys = (before: Record<string, unknown>, after: Record<string, unknown>) =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key])).sort()

beforeEach(() => {
  fake.reset()
  for (const [email, role] of [['exec@x.com', 'executive'], ['mgr@x.com', 'manager'], ['mgr2@x.com', 'manager'], ['boss@x.com', 'admin']]) fake.put(`allowlist/${email}`, { role })
  fake.put('crm_units/U1', { status: 'Available', restriction: RESTRICTION })
})

describe('A2.2 concurrency and retries', () => {
  it('two lift approvals racing on the same villa: one lifts, the other fails cleanly and stays pending', async () => {
    const first = await lift('first')
    // Submit returns the open request instead of a second one, so the racing approval is seeded as a copy.
    fake.put('approvals/race2', structuredClone(row(`approvals/${first}`)))
    const results = await Promise.allSettled([decideAs('boss@x.com', { id: first, decision: 'approve' }), decideAs('boss@x.com', { id: 'race2', decision: 'approve' })])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    const failed = results.filter(r => r.status === 'rejected') as PromiseRejectedResult[]
    expect(failed).toHaveLength(1)
    expect(failed[0].reason).toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_units/U1').restriction).toBeUndefined()
    expect(events()).toHaveLength(1)
    const statuses = [row(`approvals/${first}`).status, row('approvals/race2').status].sort()
    expect(statuses).toEqual(['approved', 'pending'])
  })
  it('a double-click on the same final approval applies the outcome once', async () => {
    const id = await lift()
    const results = await Promise.allSettled([decideAs('boss@x.com', { id, decision: 'approve' }), decideAs('boss@x.com', { id, decision: 'approve' })])
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(events()).toHaveLength(1)
    expect(row(`approvals/${id}`).log.map((e: any) => e.action)).toEqual(['submit', 'approve'])
  })
  it('a transaction retry after a concurrent villa edit writes the unit_events entry once', async () => {
    const id = await lift('why')
    const before = fake.state.attempts
    fake.state.beforeCommit = () => fake.put('crm_units/U1', { ...row('crm_units/U1'), views: 7 })
    expect(await decideAs('boss@x.com', { id, decision: 'approve' })).toEqual({ id, status: 'approved' })
    expect(fake.state.attempts - before).toBe(2)
    expect(events()).toEqual([expect.objectContaining({ kind: 'lift', from: 'legal', reason: 'why' })])
    expect(row('crm_units/U1')).toMatchObject({ views: 7 })
    expect(row('crm_units/U1').restriction).toBeUndefined()
  })
  it('a retry that finds the restriction already lifted by someone else fails and keeps the approval pending', async () => {
    const id = await lift()
    fake.state.beforeCommit = () => { const { restriction: _gone, ...rest } = row('crm_units/U1'); fake.put('crm_units/U1', rest) }
    await expect(decideAs('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row(`approvals/${id}`).status).toBe('pending')
    expect(events()).toEqual([])
  })
  it('a client re-call after a committed decision does not log a second event', async () => {
    const id = await lift()
    await decideAs('boss@x.com', { id, decision: 'approve' })
    await expect(decideAs('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(events()).toHaveLength(1)
  })
})

describe('A2.2 lift edges', () => {
  it('a villa blocked at the moment of the lift keeps its block and status', async () => {
    const block = { by: 'sales@x.com', byName: 'Sales', at: 5, until: 9_999_999_999_999, extensions: 1, leadId: 'L1' }
    fake.put('crm_units/U1', { status: 'Blocked', block, restriction: RESTRICTION })
    const id = await lift()
    await decideAs('boss@x.com', { id, decision: 'approve' })
    expect(row('crm_units/U1')).toMatchObject({ status: 'Blocked', block })
    expect(row('crm_units/U1').restriction).toBeUndefined()
  })
  it('a block placed between submit and final approval is kept too', async () => {
    const id = await lift()
    const block = { by: 'sales@x.com', byName: 'Sales', at: 6, until: 9_999_999_999_999, extensions: 0 }
    fake.put('crm_units/U1', { ...row('crm_units/U1'), status: 'Blocked', block })
    await decideAs('boss@x.com', { id, decision: 'approve' })
    expect(row('crm_units/U1')).toMatchObject({ status: 'Blocked', block })
  })
  it('a restriction with no typeId logs from as an empty string', async () => {
    fake.put('crm_units/U1', { status: 'Available', restriction: { reason: 'old data' } })
    const id = await lift()
    await decideAs('boss@x.com', { id, decision: 'approve' })
    expect(events()[0]).toMatchObject({ kind: 'lift', from: '', to: '' })
  })
  it('a null restriction counts as already lifted', async () => {
    const id = await lift()
    fake.put('crm_units/U1', { status: 'Available', restriction: null })
    await expect(decideAs('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row(`approvals/${id}`).status).toBe('pending')
  })
  it('an admin override deciding the final step lifts, logs the admin as by and marks the override', async () => {
    settings({ approvals: LIFT_CHAIN([{ kind: 'role', role: 'manager' }, { kind: 'person', email: 'mgr2@x.com' }]) })
    const id = await lift()
    expect((await decideAs('mgr@x.com', { id, decision: 'approve' })).status).toBe('pending')
    expect(row('crm_units/U1').restriction).toEqual(RESTRICTION)
    expect(await decideAs('boss@x.com', { id, decision: 'approve' })).toEqual({ id, status: 'approved' })
    expect(row(`approvals/${id}`).log.at(-1)).toMatchObject({ by: 'boss@x.com', override: true })
    expect(row('crm_units/U1').restriction).toBeUndefined()
    expect(events()).toEqual([expect.objectContaining({ kind: 'lift', by: 'boss@x.com' })])
  })
  it('with adminOverride off the admin cannot decide the final step and the villa is unchanged', async () => {
    settings({ approvals: { ...LIFT_CHAIN([{ kind: 'role', role: 'manager' }, { kind: 'person', email: 'mgr2@x.com' }]), adminOverride: false } })
    const id = await lift()
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    await expect(decideAs('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_units/U1').restriction).toEqual(RESTRICTION)
    expect(events()).toEqual([])
  })
  it('a rejection after a reduce leaves the villa unchanged', async () => {
    settings({ approvals: LIFT_CHAIN(MANAGER_THEN_ADMIN) })
    const id = await lift(undefined, 10)
    expect((await decideAs('mgr@x.com', { id, decision: 'reduce', amount: 5 })).status).toBe('pending')
    expect(row('crm_units/U1').restriction).toEqual(RESTRICTION)
    expect(await decideAs('boss@x.com', { id, decision: 'reject', note: 'no' })).toEqual({ id, status: 'rejected' })
    expect(row('crm_units/U1')).toEqual({ status: 'Available', restriction: RESTRICTION })
    expect(events()).toEqual([])
  })
  it('a reduce on the final step counts as the final approval and lifts', async () => {
    settings({ approvals: LIFT_CHAIN(MANAGER_THEN_ADMIN) })
    const id = await lift(undefined, 10)
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    expect((await decideAs('boss@x.com', { id, decision: 'reduce', amount: 3 })).status).toBe('approved')
    expect(row('crm_units/U1').restriction).toBeUndefined()
    expect(events()).toHaveLength(1)
  })
  it('a villa deleted between submit and decide gives not-found and the approval stays pending', async () => {
    const id = await lift()
    fake.drop('crm_units/U1')
    await expect(decideAs('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'not-found' })
    expect(row(`approvals/${id}`)).toMatchObject({ status: 'pending' })
    expect(row(`approvals/${id}`).log).toHaveLength(1)
    expect(events()).toEqual([])
    expect([...fake.docs.keys()].some(p => p.startsWith('notifications/approval-') && p.includes(`-${id}-2-`))).toBe(false)
  })
  it('a rejection on a deleted villa still succeeds (no villa read on reject)', async () => {
    const id = await lift()
    fake.drop('crm_units/U1')
    expect(await decideAs('boss@x.com', { id, decision: 'reject' })).toEqual({ id, status: 'rejected' })
    expect(fake.docs.has('crm_units/U1')).toBe(false)
  })
  it('HTML in the reason is stored as typed (trimmed only)', async () => {
    const note = '<img src=x onerror="alert(1)"> & <b>bold</b> \'q\''
    const id = await lift(`  ${note}  `)
    await decideAs('boss@x.com', { id, decision: 'approve', note: '<i>decider</i>' })
    expect(events()[0].reason).toBe(note)
  })
  it('the reason comes from the request note, not the decider note; no note means no reason field', async () => {
    const id = await lift()
    await decideAs('boss@x.com', { id, decision: 'approve', note: 'decider says ok' })
    expect('reason' in events()[0]).toBe(false)
  })
  it('only restriction, updatedBy and updated change on the villa', async () => {
    const before = { status: 'Available', price: 1_000_000, tags: ['corner'], agreementStatus: 'Draft', ownerParty: 'Developer', ownerSharePct: 60, block: null, restriction: RESTRICTION, updatedBy: 'alice@x.com', updated: 'old' }
    fake.put('crm_units/U1', before)
    const id = await lift()
    await decideAs('boss@x.com', { id, decision: 'approve' })
    expect(changedKeys(before, row('crm_units/U1'))).toEqual(['restriction', 'updated', 'updatedBy'])
    expect(row('crm_units/U1').updatedBy).toBe('system:unit-controls')
  })
})

describe('A2.2 owner-transfer edges', () => {
  it('a transfer to the party and share it already has still writes and logs an event (not a no-op)', async () => {
    fake.put('crm_units/U1', { status: 'Available', ownerParty: 'Landowner', ownerSharePct: 40 })
    const id = await transfer({ ownerParty: 'Landowner', ownerSharePct: 40 })
    expect(await decideAs('boss@x.com', { id, decision: 'approve' })).toEqual({ id, status: 'approved' })
    expect(row('crm_units/U1')).toMatchObject({ ownerParty: 'Landowner', ownerSharePct: 40, updatedBy: 'system:unit-controls' })
    // Current behaviour: an event with from === to is written.
    expect(events()).toEqual([expect.objectContaining({ kind: 'owner', from: 'Landowner 40%', to: 'Landowner 40%' })])
  })
  it.each([[0, 'Landowner 0%'], [100, 'Landowner 100%']])('share %d is written as a number, not deleted', async (share, to) => {
    fake.put('crm_units/U1', { status: 'Available', ownerParty: 'Developer', ownerSharePct: 50 })
    const id = await transfer({ ownerParty: 'Landowner', ownerSharePct: share })
    await decideAs('boss@x.com', { id, decision: 'approve' })
    expect(row('crm_units/U1').ownerSharePct).toBe(share)
    expect(events()[0]).toMatchObject({ from: 'Developer 50%', to })
  })
  it('a villa with no previous owner logs from as an empty string', async () => {
    fake.put('crm_units/U1', { status: 'Available' })
    const id = await transfer()
    await decideAs('boss@x.com', { id, decision: 'approve' })
    expect(events()[0]).toMatchObject({ kind: 'owner', from: '', to: 'Landowner 40%' })
  })
  it('a party deactivated between the mid-chain step and the final approval: failed-precondition, still pending, villa unchanged', async () => {
    settings({ approvals: OWNER_CHAIN(MANAGER_THEN_ADMIN), lists: parties([{ id: 'c-trust', active: true }, { id: 'Developer', active: true }]) })
    fake.put('crm_units/U1', { status: 'Available', ownerParty: 'Developer', ownerSharePct: 100 })
    const id = await transfer({ ownerParty: 'c-trust', ownerSharePct: 30 })
    await decideAs('mgr@x.com', { id, decision: 'approve' })
    settings({ approvals: OWNER_CHAIN(MANAGER_THEN_ADMIN), lists: parties([{ id: 'c-trust', active: false }, { id: 'Developer', active: true }]) })
    await expect(decideAs('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row(`approvals/${id}`)).toMatchObject({ status: 'pending' })
    expect(row(`approvals/${id}`).log).toHaveLength(2)
    expect(row(`approvals/${id}`).steps[1].status).toBe('pending')
    expect(row('crm_units/U1')).toEqual({ status: 'Available', ownerParty: 'Developer', ownerSharePct: 100 })
    expect(events()).toEqual([])
    // Reactivating the party lets the same approval finish.
    settings({ approvals: OWNER_CHAIN(MANAGER_THEN_ADMIN), lists: parties([{ id: 'c-trust', active: true }, { id: 'Developer', active: true }]) })
    expect((await decideAs('boss@x.com', { id, decision: 'approve' })).status).toBe('approved')
    expect(row('crm_units/U1')).toMatchObject({ ownerParty: 'c-trust', ownerSharePct: 30 })
  })
  it('a party removed from the list entirely gives failed-precondition', async () => {
    settings({ lists: parties([{ id: 'c-trust', active: true }]) })
    const id = await transfer({ ownerParty: 'c-trust' })
    settings({ lists: parties([{ id: 'other', active: true }]) })
    await expect(decideAs('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row(`approvals/${id}`).status).toBe('pending')
  })
  it('a party deactivated mid-transaction (settings change before commit) retries and fails', async () => {
    const id = await transfer()
    fake.state.beforeCommit = () => settings({ lists: parties([{ id: 'Landowner', active: false }]) })
    await expect(decideAs('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_units/U1').ownerParty).toBeUndefined()
    expect(events()).toEqual([])
  })
  it('an approval stored without a payload gives failed-precondition', async () => {
    const id = await transfer()
    const { payload: _gone, ...rest } = row(`approvals/${id}`)
    fake.put(`approvals/${id}`, rest)
    await expect(decideAs('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row(`approvals/${id}`).status).toBe('pending')
  })
  it('a villa deleted between submit and decide gives not-found', async () => {
    const id = await transfer()
    fake.drop('crm_units/U1')
    await expect(decideAs('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'not-found' })
    expect(row(`approvals/${id}`).status).toBe('pending')
    expect(events()).toEqual([])
  })
  it('a rejection after a reduce leaves the owner unchanged', async () => {
    settings({ approvals: OWNER_CHAIN(MANAGER_THEN_ADMIN) })
    fake.put('crm_units/U1', { status: 'Available', ownerParty: 'Developer', ownerSharePct: 100 })
    const id = (await submit('exec@x.com', { type: 'owner-transfer', subjectId: 'U1', amount: 10, payload: { ownerParty: 'Landowner' } })).id
    await decideAs('mgr@x.com', { id, decision: 'reduce', amount: 2 })
    await decideAs('boss@x.com', { id, decision: 'reject' })
    expect(row('crm_units/U1')).toEqual({ status: 'Available', ownerParty: 'Developer', ownerSharePct: 100 })
    expect(events()).toEqual([])
  })
  it('only ownerParty, ownerSharePct, updatedBy and updated change on the villa', async () => {
    const before = { status: 'Blocked', price: 2, block: { by: 's@x.com', byName: 'S', at: 1, until: 2, extensions: 0 }, restriction: RESTRICTION, constructionStatus: 'Slab', ownerParty: 'Developer', ownerSharePct: 100, updatedBy: 'alice@x.com', updated: 'old' }
    fake.put('crm_units/U1', before)
    const id = await transfer({ ownerParty: 'Landowner', ownerSharePct: 40 })
    await decideAs('boss@x.com', { id, decision: 'approve' })
    expect(changedKeys(before, row('crm_units/U1'))).toEqual(['ownerParty', 'ownerSharePct', 'updated', 'updatedBy'])
  })
  it('HTML in the transfer reason is stored as typed', async () => {
    const id = await transfer(undefined, '<script>x()</script>')
    await decideAs('boss@x.com', { id, decision: 'approve' })
    expect(events()[0].reason).toBe('<script>x()</script>')
  })
})

describe('A2.2 unitHistory and the system stamp', () => {
  it('the lift write, replayed through unitHistory, adds no second event', async () => {
    fake.put('crm_units/U1', { status: 'Available', restriction: RESTRICTION, updatedBy: 'alice@x.com', updated: '__old' })
    const before = structuredClone(row('crm_units/U1'))
    const id = await lift()
    await decideAs('boss@x.com', { id, decision: 'approve' })
    expect(events()).toHaveLength(1)
    await runHistory(before, structuredClone(row('crm_units/U1')))
    expect(events()).toHaveLength(1)
  })
  it('the owner write after an earlier server write (both stamped, updated moved) adds no second event', async () => {
    fake.put('crm_units/U1', { status: 'Available', ownerParty: 'Developer', updatedBy: 'system:unit-controls', updated: '__earlier' })
    const before = structuredClone(row('crm_units/U1'))
    const id = await transfer()
    await decideAs('boss@x.com', { id, decision: 'approve' })
    await runHistory(before, structuredClone(row('crm_units/U1')))
    expect(events()).toHaveLength(1)
  })
  it('control: the same change without the stamp is logged by unitHistory', async () => {
    const before = { status: 'Available', restriction: RESTRICTION, updatedBy: 'alice@x.com', updated: '__a' }
    await runHistory(before, { status: 'Available', updatedBy: 'bob@x.com', updated: '__b' })
    expect(events()).toEqual([expect.objectContaining({ kind: 'lift', by: 'bob@x.com' })])
  })
})
