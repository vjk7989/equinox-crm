import { beforeEach, describe, expect, it, vi } from 'vitest'

// Edge cases for B1.1. The fake buffers transaction writes and re-runs the body when a doc it read changed before commit, like Firestore.
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  type Op = { tx: number; op: 'update' | 'set'; path: string; data: Data }
  const docs = new Map<string, Data>()
  const versions = new Map<string, number>()
  const ops: Op[] = []
  const DEL = '__delete'
  const hooks: { afterTxRead?: (path: string) => void; afterQuery?: () => void } = {}
  const stats = { transactions: 0, attempts: 0 }
  const put = (path: string, data: Data) => { docs.set(path, data); versions.set(path, (versions.get(path) ?? 0) + 1) }
  const remove = (path: string) => { docs.delete(path); versions.set(path, (versions.get(path) ?? 0) + 1) }
  const apply = (path: string, patch: Data) => {
    const next = { ...docs.get(path) }
    for (const [k, v] of Object.entries(patch)) if (v === DEL) delete next[k]; else next[k] = v
    put(path, next)
  }
  let auto = 0
  const snapOf = (path: string) => ({ exists: docs.has(path), id: path.split('/').pop(), ref: ref(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const ref = (path: string): { path: string; get: () => Promise<ReturnType<typeof snapOf>> } => ({ path, get: async () => snapOf(path) })
  const db = {
    doc: ref,
    collection: (name: string) => ({
      doc: () => ({ path: `${name}/auto${++auto}` }),
      where: (_f: string, _op: string, value: number) => ({
        get: async () => {
          const hits = [...docs.entries()].filter(([p, d]) => p.startsWith('crm_units/') && typeof (d.block as { until?: unknown } | undefined)?.until === 'number' && (d.block as { until: number }).until <= value).map(([p]) => ({ id: p.split('/')[1], ref: ref(p) }))
          hooks.afterQuery?.()
          return { docs: hits }
        },
      }),
    }),
    runTransaction: async (fn: (t: unknown) => Promise<unknown>) => {
      stats.transactions++
      for (let attempt = 0; attempt < 5; attempt++) {
        stats.attempts++
        const id = stats.attempts
        const read = new Map<string, number>()
        const pending: Op[] = []
        const tx = {
          get: async (r: { path: string }) => {
            if (pending.length) throw new Error('reads must come before writes')
            read.set(r.path, versions.get(r.path) ?? 0)
            const snap = snapOf(r.path)
            hooks.afterTxRead?.(r.path)
            return snap
          },
          update: (r: { path: string }, data: Data) => { pending.push({ tx: id, op: 'update', path: r.path, data }) },
          set: (r: { path: string }, data: Data) => { pending.push({ tx: id, op: 'set', path: r.path, data }) },
        }
        const result = await fn(tx)
        if ([...read].some(([p, v]) => (versions.get(p) ?? 0) !== v)) continue
        for (const op of pending) {
          if (op.op === 'update' && !docs.has(op.path)) throw new Error(`NOT_FOUND ${op.path}`)
          if (op.op === 'update') apply(op.path, op.data); else put(op.path, op.data)
          ops.push(op)
        }
        return result
      }
      throw new Error('ABORTED: too much contention')
    },
    batch: () => {
      const pending: Op[] = []
      return { set: (r: { path: string }, data: Data) => { pending.push({ tx: 0, op: 'set', path: r.path, data }) }, commit: async () => { for (const op of pending) { put(op.path, op.data); ops.push(op) } } }
    },
  }
  return { docs, ops, db, hooks, stats, put, remove, opts: {} as Record<string, unknown> }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts', delete: () => '__delete' } }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentUpdated: (path: string, h: unknown) => { fake.opts.historyPath = path; return h } }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (o: unknown, h: unknown) => { fake.opts.schedule = o; return h } }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (h: unknown) => h }
})

const mod = await import('./unitControls')
const barrel = await import('./phase3/inventoryExports')
const { DEFAULT_LISTS } = await import('./crm/listsLib') as unknown as { DEFAULT_LISTS: { restrictionTypes: { id: string }[]; ownerParties: { id: string }[] } }

type Row = Record<string, any>
type Auth = { verified?: boolean; name?: string }
const H = 3600000
const SYSTEM = 'system:unit-controls'
const RESTRICTION = DEFAULT_LISTS.restrictionTypes[0].id
const OTHER_RESTRICTION = DEFAULT_LISTS.restrictionTypes[1].id
const PARTY = DEFAULT_LISTS.ownerParties[0].id
const OTHER_PARTY = DEFAULT_LISTS.ownerParties[1].id

const call = (email: string | null, data: unknown, auth: Auth = {}) =>
  (mod.unitControl as unknown as (r: unknown) => Promise<Row>)({ auth: email === null ? undefined : { token: { email, email_verified: auth.verified ?? true, ...(auth.name ? { name: auth.name } : {}) } }, data })
const expire = () => (mod.expireUnitBlocks as unknown as (e: unknown) => Promise<void>)({})
const fire = (before: Row | undefined, after: Row | undefined, id = 'U1') =>
  (mod.unitHistory as unknown as (e: unknown) => Promise<void>)({ params: { id }, data: { before: { data: () => before }, after: { data: () => after } } })
const unit = (id = 'U1') => fake.docs.get(`crm_units/${id}`) as Row
const events = () => fake.ops.filter(o => o.path.startsWith('unit_events/')).map(o => o.data as Row)
const unitWrites = () => fake.ops.filter(o => o.path.startsWith('crm_units/'))
const settings = (doc: Row) => fake.put('shared_documents/crm_settings', { doc })
const codeOf = (p: Promise<unknown>) => p.then(() => 'resolved', (e: { code?: string; message?: string }) => e.code ?? `plain:${e.message}`)
const heldBy = (by: string, until: number, extra: Row = {}) => ({ status: 'Hold', block: { by, byName: by, at: 0, until, extensions: 0 }, ...extra })

beforeEach(() => {
  fake.docs.clear(); fake.ops.length = 0
  fake.hooks.afterTxRead = undefined; fake.hooks.afterQuery = undefined
  fake.stats.transactions = 0; fake.stats.attempts = 0
  fake.put('allowlist/mgr@x.com', { role: 'manager' })
  fake.put('allowlist/exec@x.com', { role: 'executive' })
  fake.put('allowlist/hr@x.com', { role: 'hr' })
  fake.put('allowlist/norole@x.com', {})
  fake.put('allowlist/boss@x.com', { role: 'admin' })
  fake.put('crm_units/U1', { status: 'Available' })
})

describe('unitControl auth', () => {
  it('refuses an unverified email and a token with no email', async () => {
    expect(await codeOf(call('mgr@x.com', { action: 'block', unitId: 'U1' }, { verified: false }))).toBe('unauthenticated')
    expect(await codeOf(call('', { action: 'block', unitId: 'U1' }))).toBe('unauthenticated')
    expect(fake.ops).toEqual([])
  })
  it('refuses allowlisted roles missing from blockRoles (hr, no role)', async () => {
    expect(await codeOf(call('hr@x.com', { action: 'block', unitId: 'U1' }))).toBe('failed-precondition')
    expect(await codeOf(call('norole@x.com', { action: 'block', unitId: 'U1' }))).toBe('failed-precondition')
    expect(unit().status).toBe('Available')
    expect(fake.ops).toEqual([])
  })
  it('takes blockRoles from settings: a role removed by the admin can no longer block', async () => {
    settings({ inventoryControls: { blockRoles: ['manager'] } })
    expect(await codeOf(call('exec@x.com', { action: 'block', unitId: 'U1' }))).toBe('failed-precondition')
    expect(await codeOf(call('mgr@x.com', { action: 'block', unitId: 'U1' }))).toBe('resolved')
  })
  it('a role removed from blockRoles cannot extend a block it still holds', async () => {
    fake.put('crm_units/U1', heldBy('exec@x.com', Date.now() + H))
    settings({ inventoryControls: { blockRoles: ['manager'] } })
    expect(await codeOf(call('exec@x.com', { action: 'extend', unitId: 'U1' }))).toBe('failed-precondition')
  })
  it('an executive cannot restrict or allocate', async () => {
    expect(await codeOf(call('exec@x.com', { action: 'restrict', unitId: 'U1', typeId: RESTRICTION, reason: 'r' }))).toBe('permission-denied')
    expect(await codeOf(call('exec@x.com', { action: 'allocate', unitId: 'U1', ownerParty: PARTY }))).toBe('permission-denied')
    expect(fake.ops).toEqual([])
  })
  it('the owner email in any case is admin without an allowlist entry, and is stored lower-cased', async () => {
    const r = await call(' INFO@Sterlitee.COM ', { action: 'restrict', unitId: 'U1', typeId: RESTRICTION, reason: 'hold' })
    expect(r.ok).toBe(true)
    expect(unit().restriction.by).toBe('info@sterlitee.com')
    expect(events()[0].by).toBe('info@sterlitee.com')
  })
  it('a mixed-case admin email finds its allowlist entry; block.by and byName fallback are lower-cased', async () => {
    await call('Boss@X.COM', { action: 'block', unitId: 'U1' })
    expect(unit().block.by).toBe('boss@x.com')
    expect(unit().block.byName).toBe('boss@x.com')
    expect(events()[0].by).toBe('boss@x.com')
  })
})

describe('unitControl input validation', () => {
  it.each([['delete'], [''], [undefined], ['Block'], [42]])('rejects unknown action %s and writes nothing', async action => {
    expect(await codeOf(call('boss@x.com', { action, unitId: 'U1' }))).toBe('invalid-argument')
    expect(fake.ops).toEqual([])
  })
  it.each([[undefined], [''], ['   '], [42], [null]])('rejects unitId %s', async unitId => {
    expect(await codeOf(call('mgr@x.com', { action: 'block', unitId }))).toBe('invalid-argument')
    expect(fake.stats.transactions).toBe(0)
  })
  it('rejects missing data entirely', async () => {
    expect(await codeOf(call('mgr@x.com', undefined))).toBe('invalid-argument')
  })
  it.each([['crm_units/U1'], ['U1/x'], ['../U1'], ['/U1']])('rejects path-like unitId %s', async unitId => {
    expect(await codeOf(call('mgr@x.com', { action: 'block', unitId }))).toBe('invalid-argument')
    expect(fake.ops).toEqual([])
  })
  it.each([['.'], ['..']])('never acts on the reserved id %s', async unitId => {
    expect(['invalid-argument', 'not-found']).toContain(await codeOf(call('mgr@x.com', { action: 'block', unitId })))
    expect(fake.ops).toEqual([])
  })
  it('an over-long unitId is not silently truncated onto another villa', async () => {
    const short = 'A'.repeat(200)
    fake.put(`crm_units/${short}`, { status: 'Available' })
    expect(await codeOf(call('mgr@x.com', { action: 'block', unitId: `${short}B` }))).not.toBe('resolved')
    expect(unit(short).status).toBe('Available')
  })
  it('a villa that does not exist is not-found and nothing is written', async () => {
    expect(await codeOf(call('mgr@x.com', { action: 'block', unitId: 'NOPE' }))).toBe('not-found')
    expect(fake.docs.has('crm_units/NOPE')).toBe(false)
    expect(fake.ops).toEqual([])
  })
  it('restrict refuses an unknown or inactive type', async () => {
    settings({ lists: { restrictionTypes: [{ id: RESTRICTION, label: RESTRICTION, active: false }] } })
    expect(await codeOf(call('boss@x.com', { action: 'restrict', unitId: 'U1', typeId: RESTRICTION, reason: 'r' }))).toBe('invalid-argument')
    expect(await codeOf(call('boss@x.com', { action: 'restrict', unitId: 'U1', typeId: 'Made up', reason: 'r' }))).toBe('invalid-argument')
    expect(await codeOf(call('boss@x.com', { action: 'restrict', unitId: 'U1', reason: 'r' }))).toBe('invalid-argument')
    expect(await codeOf(call('boss@x.com', { action: 'restrict', unitId: 'U1', typeId: OTHER_RESTRICTION, reason: 'r' }))).toBe('resolved')
  })
  it.each([[''], ['   '], [undefined], [7]])('restrict refuses reason %s', async reason => {
    expect(await codeOf(call('boss@x.com', { action: 'restrict', unitId: 'U1', typeId: RESTRICTION, reason }))).toBe('invalid-argument')
    expect(unit().restriction).toBeUndefined()
  })
  it('restrict caps a very long reason at 500 chars on both unit and event', async () => {
    await call('boss@x.com', { action: 'restrict', unitId: 'U1', typeId: RESTRICTION, reason: `  ${'x'.repeat(5000)}  ` })
    expect(unit().restriction.reason).toHaveLength(500)
    expect(events()[0].reason).toHaveLength(500)
  })
  it.each([[-1], [101], [Number.NaN], [Number.POSITIVE_INFINITY], ['50'], [true]])('allocate refuses ownerSharePct %s', async share => {
    expect(await codeOf(call('boss@x.com', { action: 'allocate', unitId: 'U1', ownerParty: PARTY, ownerSharePct: share }))).toBe('invalid-argument')
    expect(unit().ownerParty).toBeUndefined()
    expect(fake.ops).toEqual([])
  })
  it.each([[0], [100], [0.5]])('allocate accepts boundary share %s', async share => {
    await call('boss@x.com', { action: 'allocate', unitId: 'U1', ownerParty: PARTY, ownerSharePct: share })
    expect(unit().ownerSharePct).toBe(share)
    expect(events()[0]).toMatchObject({ kind: 'owner', from: '', to: `${PARTY} ${share}%` })
  })
  it('allocate with no share stores no share field', async () => {
    await call('boss@x.com', { action: 'allocate', unitId: 'U1', ownerParty: PARTY, ownerSharePct: '' })
    expect(unit().ownerParty).toBe(PARTY)
    expect('ownerSharePct' in unit()).toBe(false)
  })
  it('allocate refuses an unknown, blank or inactive owner party', async () => {
    settings({ lists: { ownerParties: [{ id: OTHER_PARTY, label: OTHER_PARTY, active: false }] } })
    expect(await codeOf(call('boss@x.com', { action: 'allocate', unitId: 'U1', ownerParty: 'Someone' }))).toBe('invalid-argument')
    expect(await codeOf(call('boss@x.com', { action: 'allocate', unitId: 'U1', ownerParty: '' }))).toBe('invalid-argument')
    expect(await codeOf(call('boss@x.com', { action: 'allocate', unitId: 'U1', ownerParty: OTHER_PARTY }))).toBe('invalid-argument')
    expect(fake.ops).toEqual([])
  })
  it('allocate is refused when an owner is set, even to 0% share', async () => {
    fake.put('crm_units/U1', { status: 'Available', ownerParty: PARTY, ownerSharePct: 0 })
    expect(await codeOf(call('boss@x.com', { action: 'allocate', unitId: 'U1', ownerParty: OTHER_PARTY }))).toBe('failed-precondition')
    expect(unit().ownerParty).toBe(PARTY)
  })
})

describe('unitControl settings', () => {
  it('block is refused when no unit status is flagged blocked', async () => {
    settings({ lists: { unitStatuses: [{ id: 'Hold', label: 'Hold', blocked: false }] } })
    expect(await codeOf(call('mgr@x.com', { action: 'block', unitId: 'U1' }))).toBe('failed-precondition')
    expect(fake.ops).toEqual([])
  })
  it('block and release are refused when no unit status is flagged available', async () => {
    settings({ lists: { unitStatuses: [{ id: 'Available', label: 'Available', available: false }] } })
    expect(await codeOf(call('mgr@x.com', { action: 'block', unitId: 'U1' }))).toBe('failed-precondition')
    fake.put('crm_units/U1', heldBy('mgr@x.com', Date.now() + H))
    expect(await codeOf(call('mgr@x.com', { action: 'release', unitId: 'U1' }))).toBe('failed-precondition')
    expect(unit().status).toBe('Hold')
  })
  it('a renamed hold status from settings is the one written', async () => {
    settings({ lists: { unitStatuses: [{ id: 'Hold', label: 'Hold', blocked: false }, { id: 'c-reserved', label: 'Reserved', blocked: true, bookable: true }] } })
    await call('mgr@x.com', { action: 'block', unitId: 'U1' })
    expect(unit().status).toBe('c-reserved')
  })
  it.each([['missing doc', undefined], ['string', 'garbage'], ['array', [1, 2]], ['bad fields', { blockRoles: 'manager', blockHours: 'x' }]])('inventoryControls %s falls back to defaults', async (_label, controls) => {
    if (controls !== undefined) settings({ inventoryControls: controls })
    const before = Date.now()
    const r = await call('exec@x.com', { action: 'block', unitId: 'U1' })
    expect(r.until).toBeGreaterThanOrEqual(before + 48 * H)
    expect(r.until).toBeLessThanOrEqual(Date.now() + 48 * H)
  })
  it('blockHours out of range is clamped, not trusted', async () => {
    settings({ inventoryControls: { blockHours: -10 } })
    const before = Date.now()
    const r = await call('mgr@x.com', { action: 'block', unitId: 'U1' })
    expect(r.until - before).toBeGreaterThanOrEqual(H)
    expect(r.until - before).toBeLessThan(H + 5000)
  })
})

describe('unitControl transaction', () => {
  it('writes the unit and its event in the same transaction, stamped by the system', async () => {
    await call('mgr@x.com', { action: 'block', unitId: 'U1' })
    expect(fake.ops.map(o => [o.op, o.path.split('/')[0]])).toEqual([['update', 'crm_units'], ['set', 'unit_events']])
    expect(new Set(fake.ops.map(o => o.tx)).size).toBe(1)
    expect(fake.ops[0].tx).toBeGreaterThan(0)
    expect(unit().updatedBy).toBe(SYSTEM)
    expect(unit().updated).toBe('__ts')
  })
  it('a refused action writes neither the unit nor an event', async () => {
    fake.put('crm_units/U1', heldBy('other@x.com', Date.now() + H))
    expect(await codeOf(call('mgr@x.com', { action: 'block', unitId: 'U1' }))).toBe('failed-precondition')
    expect(fake.ops).toEqual([])
  })
  it('a second block that lands between the read and the commit makes the retry refuse', async () => {
    let raced = false
    fake.hooks.afterTxRead = path => {
      if (raced || path !== 'crm_units/U1') return
      raced = true
      fake.put('crm_units/U1', heldBy('other@x.com', Date.now() + H))
    }
    expect(await codeOf(call('mgr@x.com', { action: 'block', unitId: 'U1' }))).toBe('failed-precondition')
    expect(unit().block.by).toBe('other@x.com')
    expect(events()).toEqual([])
  })
  it('a block by the same user twice is refused and keeps the first until', async () => {
    const first = await call('mgr@x.com', { action: 'block', unitId: 'U1' })
    expect(await codeOf(call('MGR@x.com', { action: 'block', unitId: 'U1' }))).toBe('failed-precondition')
    expect(unit().block.until).toBe(first.until)
    expect(events()).toHaveLength(1)
  })
})

describe('expireUnitBlocks', () => {
  it('is scheduled every 15 minutes in Asia/Kolkata', () => {
    const opts = fake.opts.schedule as { schedule: string; timeZone: string }
    expect(opts.schedule).toMatch(/15 min/)
    expect(opts.timeZone).toBe('Asia/Kolkata')
  })
  it('an empty query opens no transaction and writes nothing', async () => {
    await expire()
    expect(fake.stats.transactions).toBe(0)
    expect(fake.ops).toEqual([])
  })
  it('skips a villa extended between the query and the transaction', async () => {
    fake.put('crm_units/U1', heldBy('a@x.com', Date.now() - 1000))
    fake.hooks.afterQuery = () => fake.put('crm_units/U1', heldBy('a@x.com', Date.now() + H, { block: { by: 'a@x.com', byName: 'A', at: 0, until: Date.now() + H, extensions: 1 } }))
    await expire()
    expect(unit().status).toBe('Hold')
    expect(unit().block.extensions).toBe(1)
    expect(fake.ops).toEqual([])
  })
  it('skips a villa released or deleted between the query and the transaction', async () => {
    fake.put('crm_units/U1', heldBy('a@x.com', Date.now() - 1000))
    fake.put('crm_units/U2', heldBy('a@x.com', Date.now() - 1000))
    fake.hooks.afterQuery = () => { fake.put('crm_units/U1', { status: 'Available' }); fake.remove('crm_units/U2') }
    await expire()
    expect(fake.ops).toEqual([])
    expect(fake.docs.has('crm_units/U2')).toBe(false)
  })
  it('a status already moved away from hold keeps its status; only the block goes', async () => {
    fake.put('crm_units/U1', heldBy('a@x.com', Date.now() - 1000, { status: 'Booked' }))
    await expire()
    expect(unit().status).toBe('Booked')
    expect(unit().block).toBeUndefined()
    expect(events()).toEqual([expect.objectContaining({ kind: 'expire', from: 'Booked', to: 'Booked' })])
  })
  it('a restricted villa on hold keeps its status and restriction; the block goes and expire is logged', async () => {
    const restriction = { typeId: RESTRICTION, reason: 'r', by: 'boss@x.com', at: 1 }
    fake.put('crm_units/U1', heldBy('a@x.com', Date.now() - 1000, { restriction }))
    await expire()
    expect(unit().status).toBe('Hold')
    expect(unit().restriction).toEqual(restriction)
    expect(unit().block).toBeUndefined()
    expect(events()[0].kind).toBe('expire')
  })
  it('expires a block whose until is exactly now-ish and stamps the system user', async () => {
    fake.put('crm_units/U1', heldBy('a@x.com', Date.now()))
    await expire()
    expect(unit().status).toBe('Available')
    expect(unit().updatedBy).toBe(SYSTEM)
    expect(new Set(fake.ops.map(o => o.tx)).size).toBe(1)
  })
  it('never sets an empty status when no status is flagged available', async () => {
    settings({ lists: { unitStatuses: [{ id: 'Available', label: 'Available', available: false }] } })
    fake.put('crm_units/U1', heldBy('a@x.com', Date.now() - 1000))
    await expire()
    expect(unit().status).not.toBe('')
  })
  it('a block with no holder still expires and the next villa is processed', async () => {
    fake.put('crm_units/U1', { status: 'Hold', block: { until: Date.now() - 1000 } })
    fake.put('crm_units/U2', heldBy('a@x.com', Date.now() - 1000))
    await expire()
    expect(unit('U2').status).toBe('Available')
  })
})

describe('unitHistory', () => {
  it('listens on crm_units updates', () => {
    expect(fake.opts.historyPath).toBe('crm_units/{id}')
  })
  it('skips server writes even when they change track, restriction and owner', async () => {
    await fire({ status: 'Available' }, { status: 'Hold', constructionStatus: 'Completed', ownerParty: PARTY, restriction: { typeId: RESTRICTION }, updatedBy: SYSTEM })
    expect(fake.ops).toEqual([])
  })
  it('logs a later human status change even if the stale system stamp was left on the doc', async () => {
    await fire({ status: 'Hold', updatedBy: SYSTEM }, { status: 'Booked', updatedBy: SYSTEM })
    expect(events().map(e => e.kind)).toEqual(['status'])
  })
  it('no relevant change gives no event', async () => {
    await fire({ status: 'Available', updated: 1, price: 1, agreementStatus: null }, { status: 'Available', updated: 2, price: 2, updatedBy: 'a@x.com' })
    expect(fake.ops).toEqual([])
  })
  it('logs a status change by system:deal-sync with that by', async () => {
    await fire({ status: 'Hold' }, { status: 'Booked', updatedBy: 'system:deal-sync' })
    expect(events()).toEqual([expect.objectContaining({ unitId: 'U1', kind: 'status', from: 'Hold', to: 'Booked', by: 'system:deal-sync' })])
  })
  it('a missing or non-string updatedBy still logs, with an empty by', async () => {
    await fire({ status: 'Hold', registrationStatus: 'Not started' }, { status: 'Hold', registrationStatus: 'Registered' })
    await fire({ status: 'Hold' }, { status: 'Sold', updatedBy: 7 })
    expect(events().map(e => [e.kind, e.field, e.by])).toEqual([['track', 'registration', ''], ['status', undefined, '']])
    expect(events().every(e => !('field' in e) || e.field !== undefined)).toBe(true)
  })
  it('a created or deleted doc (no before or after) logs nothing', async () => {
    await fire(undefined, { status: 'Available', updatedBy: 'a@x.com' })
    await fire({ status: 'Available' }, undefined)
    expect(fake.ops).toEqual([])
  })
})

describe('applyUnitApproval (barrel)', () => {
  it('a lift on an unrestricted villa is a no-op', async () => {
    await barrel.applyUnitApproval('restriction-lift', 'U1', { by: 'boss@x.com', reason: 'x' })
    expect(fake.ops).toEqual([])
    expect(unit()).toEqual({ status: 'Available' })
  })
  it('a lift lower-cases by, trims and stores reason, deletes the restriction in one transaction', async () => {
    fake.put('crm_units/U1', { status: 'Available', restriction: { typeId: RESTRICTION, reason: 'r', by: 'a', at: 1 } })
    await barrel.applyUnitApproval('restriction-lift', 'U1', { by: '  Boss@X.COM ', reason: '  Court cleared  ' })
    expect(unit().restriction).toBeUndefined()
    expect(unit().updatedBy).toBe(SYSTEM)
    expect(events()).toEqual([expect.objectContaining({ kind: 'lift', from: RESTRICTION, to: '', by: 'boss@x.com', reason: 'Court cleared' })])
    expect(new Set(fake.ops.map(o => o.tx)).size).toBe(1)
  })
  it('a blank reason is left off the event, and a blank by falls back to the system user', async () => {
    fake.put('crm_units/U1', { status: 'Available', restriction: { typeId: RESTRICTION, reason: 'r', by: 'a', at: 1 } })
    await barrel.applyUnitApproval('restriction-lift', 'U1', { by: '   ', reason: '   ' })
    expect('reason' in events()[0]).toBe(false)
    expect(events()[0].by).toBe(SYSTEM)
  })
  it('a transfer to an inactive party is refused and the villa is unchanged', async () => {
    settings({ lists: { ownerParties: [{ id: OTHER_PARTY, label: OTHER_PARTY, active: false }] } })
    fake.put('crm_units/U1', { status: 'Available', ownerParty: PARTY, ownerSharePct: 60 })
    expect(await codeOf(barrel.applyUnitApproval('owner-transfer', 'U1', { by: 'boss@x.com', ownerParty: OTHER_PARTY }))).toBe('invalid-argument')
    expect(unit()).toEqual({ status: 'Available', ownerParty: PARTY, ownerSharePct: 60 })
    expect(fake.ops).toEqual([])
  })
  it('a transfer with no share clears the old share and records from/to, by and reason', async () => {
    fake.put('crm_units/U1', { status: 'Available', ownerParty: PARTY, ownerSharePct: 60 })
    await barrel.applyUnitApproval('owner-transfer', 'U1', { by: 'Boss@X.com', ownerParty: OTHER_PARTY, reason: 'Sale deed' })
    expect(unit().ownerParty).toBe(OTHER_PARTY)
    expect('ownerSharePct' in unit()).toBe(false)
    expect(events()).toEqual([expect.objectContaining({ kind: 'owner', from: `${PARTY} 60%`, to: OTHER_PARTY, by: 'boss@x.com', reason: 'Sale deed' })])
  })
  it('a transfer refuses share 101 and a string share', async () => {
    expect(await codeOf(barrel.applyUnitApproval('owner-transfer', 'U1', { by: 'b@x.com', ownerParty: PARTY, ownerSharePct: 101 }))).toBe('invalid-argument')
    expect(await codeOf(barrel.applyUnitApproval('owner-transfer', 'U1', { by: 'b@x.com', ownerParty: PARTY, ownerSharePct: '5' as unknown as number }))).toBe('invalid-argument')
    expect(fake.ops).toEqual([])
  })
  it('a missing villa is not-found; an unknown type is rejected', async () => {
    expect(await codeOf(barrel.applyUnitApproval('restriction-lift', 'NOPE', { by: 'b@x.com' }))).toBe('not-found')
    expect(await codeOf(barrel.applyUnitApproval('bogus' as 'restriction-lift', 'U1', { by: 'b@x.com' }))).toBe('invalid-argument')
    expect(fake.ops).toEqual([])
  })
})

describe('exports', () => {
  it('the inventory barrel exports only the three triggers and the approval helper, all functions', () => {
    expect(Object.keys(barrel).sort()).toEqual(['applyUnitApproval', 'expireUnitBlocks', 'unitControl', 'unitHistory'])
    for (const [name, value] of Object.entries(barrel)) expect([name, typeof value]).toEqual([name, 'function'])
  })
  it('unitControls.ts exports no stray objects that could carry __endpoint', () => {
    const stray = Object.entries(mod).filter(([, value]) => typeof value !== 'function').map(([name]) => name)
    expect(stray).toEqual([])
    expect(Object.keys(mod).sort()).toEqual(['applyApprovedUnit', 'expireUnitBlocks', 'unitControl', 'unitHistory'])
  })
})
