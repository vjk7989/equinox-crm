import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const events: Data[] = []
  const DEL = '__delete'
  const apply = (path: string, patch: Data) => {
    const next = { ...docs.get(path) }
    for (const [k, v] of Object.entries(patch)) if (v === DEL) delete next[k]; else next[k] = v
    docs.set(path, next)
  }
  const ref = (path: string) => ({ path, get: async () => ({ exists: docs.has(path), id: path.split('/').pop(), ref: ref(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }) })
  const tx = { get: (r: { get: () => Promise<unknown> }) => r.get(), update: (r: { path: string }, patch: Data) => apply(r.path, patch), set: (_r: unknown, data: Data) => { events.push(data) } }
  const db = {
    doc: ref,
    collection: (name: string) => ({
      doc: () => ({ path: `${name}/auto` }),
      where: (_f: string, _op: string, value: number) => ({ get: async () => ({ docs: [...docs.entries()].filter(([p, d]) => p.startsWith('crm_units/') && (d.block as { until?: number } | undefined)?.until !== undefined && (d.block as { until: number }).until <= value).map(([p]) => ref(p)).map(r => ({ id: r.path.split('/')[1], ref: r })) }) }),
    }),
    runTransaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    batch: () => { const pending: Data[] = []; return { set: (_r: unknown, d: Data) => { pending.push(d) }, commit: async () => { events.push(...pending) } } },
  }
  return { docs, events, db, handlers: {} as Record<string, (e: unknown) => Promise<unknown>> }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts', delete: () => '__delete' } }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentUpdated: (_p: string, h: (e: unknown) => Promise<unknown>) => (fake.handlers.history = h) }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_o: unknown, h: (e: unknown) => Promise<unknown>) => (fake.handlers.expire = h) }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (h: (r: unknown) => Promise<unknown>) => (fake.handlers.call = h) }
})

const { unitControl, expireUnitBlocks, unitHistory, applyApprovedUnit } = await import('./unitControls')
const call = (email: string | null, data: unknown) => (unitControl as unknown as (r: unknown) => Promise<unknown>)({ auth: email ? { token: { email, email_verified: true } } : undefined, data })
const unit = (id = 'U1') => fake.docs.get(`crm_units/${id}`) as Record<string, any>
const H = 3600000

beforeEach(() => {
  fake.docs.clear(); fake.events.length = 0
  fake.docs.set('allowlist/mgr@x.com', { role: 'manager' })
  fake.docs.set('allowlist/exec@x.com', { role: 'executive' })
  fake.docs.set('allowlist/sales@x.com', { role: 'sales' })
  fake.docs.set('allowlist/boss@x.com', { role: 'admin' })
  fake.docs.set('crm_units/U1', { status: 'Available' })
})

describe('unitControl', () => {
  it('rejects signed-out and unlisted callers', async () => {
    await expect(call(null, { action: 'block', unitId: 'U1' })).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(call('nobody@x.com', { action: 'block', unitId: 'U1' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('blocks, stores lower-cased by, logs one event', async () => {
    fake.docs.set('allowlist/mgr@x.com', { role: 'manager' })
    const r = await call('Mgr@X.com', { action: 'block', unitId: 'U1', leadId: 'L1' }) as { until: number }
    expect(unit().status).toBe('Hold')
    expect(unit().block).toMatchObject({ by: 'mgr@x.com', extensions: 0, leadId: 'L1', until: r.until })
    expect(unit().updatedBy).toBe('system:unit-controls')
    expect(fake.events).toHaveLength(1)
    expect(fake.events[0]).toMatchObject({ unitId: 'U1', kind: 'block', from: 'Available', to: 'Hold', by: 'mgr@x.com' })
  })
  it('refuses a second block and a role outside blockRoles', async () => {
    await call('mgr@x.com', { action: 'block', unitId: 'U1' })
    await expect(call('exec@x.com', { action: 'block', unitId: 'U1' })).rejects.toMatchObject({ code: 'failed-precondition' })
    fake.docs.set('crm_units/U2', { status: 'Available' })
    await expect(call('sales@x.com', { action: 'block', unitId: 'U2' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('reads blockHours and roles from settings', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { inventoryControls: { blockHours: 2, blockRoles: ['sales'] } } })
    const r = await call('sales@x.com', { action: 'block', unitId: 'U1' }) as { until: number }
    expect(r.until - Date.now()).toBeLessThanOrEqual(2 * H)
    expect(r.until - Date.now()).toBeGreaterThan(2 * H - 5000)
  })
  it('extends once then refuses, releases back to available', async () => {
    await call('mgr@x.com', { action: 'block', unitId: 'U1' })
    await call('mgr@x.com', { action: 'extend', unitId: 'U1' })
    expect(unit().block.extensions).toBe(1)
    await expect(call('mgr@x.com', { action: 'extend', unitId: 'U1' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await call('mgr@x.com', { action: 'release', unitId: 'U1' })
    expect(unit().status).toBe('Available')
    expect(unit().block).toBeUndefined()
    expect(fake.events.map(e => e.kind)).toEqual(['block', 'extend', 'release'])
  })
  it('restrict is admin only, needs a listed type and reason; blocks later blocks', async () => {
    await expect(call('mgr@x.com', { action: 'restrict', unitId: 'U1', typeId: 'Lien', reason: 'r' })).rejects.toMatchObject({ code: 'permission-denied' })
    const typeId = (await import('./crm/listsLib')).DEFAULT_LISTS as unknown as { restrictionTypes?: { id: string }[] }
    const id = typeId.restrictionTypes?.[0]?.id ?? 'x'
    await expect(call('boss@x.com', { action: 'restrict', unitId: 'U1', typeId: id, reason: '' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await call('boss@x.com', { action: 'restrict', unitId: 'U1', typeId: id, reason: 'Court order' })
    expect(unit().restriction).toMatchObject({ typeId: id, reason: 'Court order', by: 'boss@x.com' })
    expect(fake.events[0]).toMatchObject({ kind: 'restrict', reason: 'Court order' })
    await expect(call('mgr@x.com', { action: 'block', unitId: 'U1' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('allocate is admin only and only when no owner is set', async () => {
    const lists = (await import('./crm/listsLib')).DEFAULT_LISTS as unknown as { ownerParties?: { id: string }[] }
    const party = lists.ownerParties?.[0]?.id ?? 'x'
    await expect(call('mgr@x.com', { action: 'allocate', unitId: 'U1', ownerParty: party })).rejects.toMatchObject({ code: 'permission-denied' })
    await call('boss@x.com', { action: 'allocate', unitId: 'U1', ownerParty: party, ownerSharePct: 40 })
    expect(unit()).toMatchObject({ ownerParty: party, ownerSharePct: 40 })
    expect(fake.events[0]).toMatchObject({ kind: 'owner', from: '', to: `${party} 40%` })
    await expect(call('boss@x.com', { action: 'allocate', unitId: 'U1', ownerParty: party })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(call('boss@x.com', { action: 'allocate', unitId: 'U1', ownerParty: party, ownerSharePct: 140 })).rejects.toBeTruthy()
  })
  it('validates input', async () => {
    await expect(call('mgr@x.com', { action: 'block' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call('mgr@x.com', { action: 'nope', unitId: 'U1' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call('mgr@x.com', { action: 'block', unitId: 'NONE' })).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('expireUnitBlocks', () => {
  it('frees only expired holds and logs expire', async () => {
    fake.docs.set('crm_units/U1', { status: 'Hold', block: { by: 'a@x.com', byName: 'A', at: 0, until: Date.now() - 1000, extensions: 0 } })
    fake.docs.set('crm_units/U2', { status: 'Hold', block: { by: 'a@x.com', byName: 'A', at: 0, until: Date.now() + H, extensions: 0 } })
    await (expireUnitBlocks as unknown as () => Promise<void>)()
    expect(unit('U1').status).toBe('Available')
    expect(unit('U1').block).toBeUndefined()
    expect(unit('U2').status).toBe('Hold')
    expect(fake.events).toHaveLength(1)
    expect(fake.events[0]).toMatchObject({ unitId: 'U1', kind: 'expire', from: 'Hold', to: 'Available' })
  })
})

describe('unitHistory', () => {
  const fire = (before: unknown, after: unknown) => (unitHistory as unknown as (e: unknown) => Promise<void>)({ params: { id: 'U1' }, data: { before: { data: () => before }, after: { data: () => after } } })
  it('logs status and track changes with by = updatedBy', async () => {
    await fire({ status: 'Available' }, { status: 'Booked', agreementStatus: 'Signed', updatedBy: 'a@x.com' })
    expect(fake.events.map(e => [e.kind, e.by])).toEqual([['status', 'a@x.com'], ['track', 'a@x.com']])
  })
  it('skips its own server writes and no-change updates', async () => {
    await fire({ status: 'Available' }, { status: 'Hold', updatedBy: 'system:unit-controls' })
    await fire({ status: 'Available', note: 'a' }, { status: 'Available', note: 'b', updatedBy: 'a@x.com' })
    expect(fake.events).toHaveLength(0)
  })
})

describe('applyApprovedUnit', () => {
  it('lifts a restriction and keeps the reason on the event', async () => {
    fake.docs.set('crm_units/U1', { status: 'Available', restriction: { typeId: 'Lien', reason: 'r', by: 'a', at: 1 } })
    await applyApprovedUnit(fake.db as never, 'restriction-lift', 'U1', { by: 'Boss@x.com', reason: 'Cleared' })
    expect(unit().restriction).toBeUndefined()
    expect(fake.events[0]).toMatchObject({ kind: 'lift', from: 'Lien', by: 'boss@x.com', reason: 'Cleared' })
  })
  it('transfers owner with a logged reason', async () => {
    const lists = (await import('./crm/listsLib')).DEFAULT_LISTS as unknown as { ownerParties?: { id: string }[] }
    const party = lists.ownerParties?.[0]?.id ?? 'x'
    fake.docs.set('crm_units/U1', { status: 'Available', ownerParty: 'Old', ownerSharePct: 10 })
    await applyApprovedUnit(fake.db as never, 'owner-transfer', 'U1', { by: 'boss@x.com', reason: 'Deal', ownerParty: party })
    expect(unit()).toMatchObject({ ownerParty: party })
    expect(unit().ownerSharePct).toBeUndefined()
    expect(fake.events[0]).toMatchObject({ kind: 'owner', from: 'Old 10%', to: party, reason: 'Deal' })
  })
})
