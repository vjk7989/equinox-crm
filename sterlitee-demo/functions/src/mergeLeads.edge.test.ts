import { getFirestore } from 'firebase-admin/firestore'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn(), FieldValue: { arrayUnion: (...items: unknown[]) => ({ __union: items }) } }))
vi.mock('firebase-functions/v2/https', () => ({ HttpsError: class extends Error { constructor(public code: string, message: string) { super(message) } }, onCall: (handler: unknown) => handler }))

import { OWNER_EMAIL } from './lib'
import { MERGE_CHILDREN, mergeLeads, planMerge, runMerge } from './mergeLeads'

type Data = Record<string, unknown>
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// In-memory Firestore, closer to the real one than mergeLeads.test.ts: queries come back in document-id order,
// arrayUnion skips elements already present, batches over 500 writes fail, deletes are counted, and a commit can be made to fail.
function fakeDb(seed: Record<string, Data>, options: { failCommitAfter?: number } = {}) {
  const docs = new Map(Object.entries(seed).map(([path, data]) => [path, structuredClone(data)]))
  const stats = { deletes: 0, commits: 0, biggestBatch: 0 }
  const snap = (path: string) => ({ exists: docs.has(path), id: path.split('/').pop()!, ref: ref(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  function ref(path: string) { return { path, id: path.split('/').pop()!, get: async () => snap(path) } }
  const apply = (path: string, patch: Data) => {
    if (!docs.has(path)) throw new Error(`NOT_FOUND ${path}`)
    const row = docs.get(path)!
    for (const [key, value] of Object.entries(patch)) {
      const union = (value as { __union?: unknown[] } | null)?.__union
      if (!union) { row[key] = value; continue }
      const list = Array.isArray(row[key]) ? [...(row[key] as unknown[])] : []
      for (const item of union) if (!list.some(existing => equal(existing, item))) list.push(item)
      row[key] = list
    }
  }
  const remove = () => { stats.deletes++ }
  return {
    docs, stats,
    doc: ref,
    collection: (name: string) => ({ where: (field: string, _op: string, value: unknown) => ({ limit: (max: number) => ({ get: async () => {
      const hits = [...docs.keys()].filter(path => path.startsWith(name + '/') && path.split('/').length === 2 && docs.get(path)![field] === value).sort().slice(0, max)
      return { size: hits.length, docs: hits.map(snap) }
    } }) }) }),
    runTransaction: async <TResult>(fn: (tx: unknown) => Promise<TResult>) => {
      const writes: (() => void)[] = []
      const result = await fn({
        get: async (r: { path: string }) => snap(r.path),
        update: (r: { path: string }, patch: Data) => { writes.push(() => apply(r.path, patch)) },
        set: (r: { path: string }, data: Data) => { writes.push(() => { docs.set(r.path, structuredClone(data)) }) },
        delete: () => { writes.push(remove) },
      })
      writes.forEach(write => write())
      return result
    },
    batch: () => {
      const ops: (() => void)[] = []
      return {
        update: (r: { path: string }, patch: Data) => { ops.push(() => apply(r.path, patch)) },
        delete: () => { ops.push(remove) },
        commit: async () => {
          if (ops.length > 500) throw new Error('INVALID_ARGUMENT: maximum 500 writes allowed per request')
          if (options.failCommitAfter !== undefined && stats.commits >= options.failCommitAfter) throw new Error('UNAVAILABLE')
          stats.commits++
          stats.biggestBatch = Math.max(stats.biggestBatch, ops.length)
          ops.forEach(op => op())
        },
      }
    },
  }
}
type FakeDb = ReturnType<typeof fakeDb>
const run = (db: FakeDb, primaryId: string, otherId: string) => runMerge(db as never, primaryId, otherId, 'admin@x.com', new Date('2026-12-20T00:00:00Z'))
const many = (collection: string, field: string, leadId: string, count: number, prefix = 'x') =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [`${collection}/${prefix}${String(index).padStart(4, '0')}`, { [field]: leadId }]))
const onLead = (db: FakeDb, collection: string, field: string, leadId: string) => [...db.docs].filter(([path, data]) => path.startsWith(collection + '/') && data[field] === leadId).length
const base = (): Record<string, Data> => ({
  'crm_leads/A': { name: 'Ravi', phone: '9000000001', registrations: [{ source: 'Website', at: '2026-01-01' }] },
  'crm_leads/B': { name: 'Ravi K', phone: '9876543210', source: 'Meta', created: '2026-02-02', registrations: [{ source: 'Meta', at: '2026-02-02' }] },
})

describe('mergeLeads callable: who may call it', () => {
  const call = (db: FakeDb, token: Data | undefined, data: Data = { primaryId: 'A', otherId: 'B' }) => {
    vi.mocked(getFirestore).mockReturnValue(db as never)
    return (mergeLeads as unknown as (request: unknown) => Promise<{ merged: boolean }>)({ auth: token ? { token } : undefined, data })
  }
  const seeded = () => fakeDb({ ...base(), 'allowlist/admin@x.com': { role: 'admin' }, 'allowlist/sales@x.com': { role: 'executive' } })
  beforeEach(() => vi.mocked(getFirestore).mockReset())

  it('refuses a signed-out caller, an unverified email, a non-admin role and an unknown email; nothing changes', async () => {
    for (const token of [undefined, { email: 'admin@x.com', email_verified: false }, { email: 'admin@x.com' }, { email: 'sales@x.com', email_verified: true }, { email: 'nobody@x.com', email_verified: true }, { email: '', email_verified: true }]) {
      const db = seeded()
      const before = JSON.stringify([...db.docs])
      await expect(call(db, token)).rejects.toMatchObject({ code: 'permission-denied' })
      expect(JSON.stringify([...db.docs])).toBe(before)
    }
  })
  it('lets an allowlisted admin (any email case) and the owner merge', async () => {
    expect((await call(seeded(), { email: ' Admin@X.com ', email_verified: true })).merged).toBe(true)
    expect((await call(seeded(), { email: OWNER_EMAIL, email_verified: true })).merged).toBe(true)
  })
  it('trims ids and refuses the same id twice after trimming, and non-string ids', async () => {
    const admin = { email: 'admin@x.com', email_verified: true }
    await expect(call(seeded(), admin, { primaryId: 'A', otherId: ' A ' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(seeded(), admin, { primaryId: 7, otherId: 'B' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(seeded(), admin, {})).rejects.toMatchObject({ code: 'invalid-argument' })
    expect((await call(seeded(), admin, { primaryId: ' A', otherId: 'B ' })).merged).toBe(true)
  })
})

describe('runMerge: refusals', () => {
  it('refuses empty ids and the same id', async () => {
    await expect(run(fakeDb(base()), '', 'B')).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run(fakeDb(base()), 'A', '')).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run(fakeDb(base()), 'B', 'B')).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('refuses a missing primary or a missing other lead', async () => {
    await expect(run(fakeDb(base()), 'Q', 'B')).rejects.toMatchObject({ code: 'not-found' })
    await expect(run(fakeDb(base()), 'A', 'Q')).rejects.toMatchObject({ code: 'not-found' })
  })
  it('refuses an archived primary (true or 1) and writes nothing', async () => {
    for (const archived of [true, 1]) {
      const db = fakeDb({ ...base(), 'crm_leads/A': { name: 'Ravi', archived }, 'crm_visits/V1': { leadId: 'B' } })
      const before = JSON.stringify([...db.docs])
      await expect(run(db, 'A', 'B')).rejects.toMatchObject({ code: 'failed-precondition' })
      expect(JSON.stringify([...db.docs])).toBe(before)
    }
  })
  it('allows an archived (not merged) other lead', async () => {
    const db = fakeDb({ ...base(), 'crm_leads/B': { name: 'Old', archived: true } })
    expect((await run(db, 'A', 'B')).merged).toBe(true)
  })
  it('refuses an other lead already merged into a third lead', async () => {
    const db = fakeDb({ ...base(), 'crm_leads/B': { name: 'Ravi K', archived: true, mergedInto: 'C' }, 'crm_leads/C': { name: 'C' } })
    await expect(run(db, 'A', 'B')).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('refuses a primary that was itself merged into another lead (chain), both directions of a past merge', async () => {
    const db = fakeDb({ ...base(), 'crm_leads/A': { name: 'Ravi', archived: true, mergedInto: 'C' }, 'crm_leads/C': { name: 'C' } })
    await expect(run(db, 'A', 'B')).rejects.toThrow()
    const reverse = fakeDb({ ...base(), 'crm_leads/B': { name: 'Ravi K', archived: true, mergedInto: 'A' } })
    await run(reverse, 'A', 'B')
    await expect(run(reverse, 'B', 'A')).rejects.toThrow()
  })
  // Bug: mergeLeads.ts:33 returns "already merged" before the primary's own mergedInto is checked (line 34), so when B was merged
  // into A and A was later merged into C, a re-run of A<-B passes and step 2 moves B's leftover children onto archived A.
  // Fix: check `!blank(primary.mergedInto)` (throw failed-precondition) before the `other.mergedInto === primaryId` early return.
  it('refuses to resume A<-B when A has since been merged into C, and moves nothing onto A', async () => {
    const db = fakeDb({
      'crm_leads/A': { name: 'Ravi', archived: true, mergedInto: 'C' }, 'crm_leads/B': { name: 'Ravi K', archived: true, mergedInto: 'A' }, 'crm_leads/C': { name: 'C' },
      'crm_visits/V1': { leadId: 'B' },
    })
    await expect(run(db, 'A', 'B')).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

describe('runMerge: blank-field fill', () => {
  it('never overwrites a value, including 0, false, an empty array and a non-blank string', async () => {
    const db = fakeDb({
      'crm_leads/A': { name: 'Ravi', budget: 0, vip: false, tags: [], city: 'Bengaluru', email: '  ', phone: null },
      'crm_leads/B': { name: 'Other', budget: 9_000_000, vip: true, tags: ['hot'], city: 'Mysuru', email: 'r@x.com', phone: '9876543210', project: 'Regal' },
    })
    await run(db, 'A', 'B')
    expect(db.docs.get('crm_leads/A')).toMatchObject({ name: 'Ravi', budget: 0, vip: false, tags: [], city: 'Bengaluru', email: 'r@x.com', phone: '9876543210', project: 'Regal' })
  })
  it('never copies exec, execEmail, status, archived, mergedInto, created or id', () => {
    const { fill } = planMerge({}, { id: 'B', exec: 'Ann', execEmail: 'ann@x.com', status: 'lost', archived: true, mergedInto: 'Z', mergedAt: 't', created: 'c', updated: 'u', updatedBy: 'x', registrations: [{}], note: 'n' }, 'B')
    expect(fill).toEqual({ note: 'n' })
  })
  it('a full merge leaves the primary owner, status and live state untouched', async () => {
    const db = fakeDb({ 'crm_leads/A': { name: 'Ravi', exec: '', execEmail: '', status: '' }, 'crm_leads/B': { name: 'O', exec: 'Ann', execEmail: 'ann@x.com', status: 'sm-sold', archived: true } })
    await run(db, 'A', 'B')
    const primary = db.docs.get('crm_leads/A')!
    expect([primary.exec, primary.execEmail, primary.status, primary.archived]).toEqual(['', '', '', undefined])
  })
  // Bug: mergeLib.ts:3 NOT_FILLED lacks the score fields, so a primary with no score takes the other lead's score/band/pin/temperature.
  // Fix: add 'score', 'scoreBand', 'scoreBandPin', 'scoreAt' and 'temperature' to NOT_FILLED (scores are recomputed for the primary).
  it('never copies score fields', () => {
    const { fill } = planMerge({ name: 'Ravi' }, { score: 88, scoreBand: 'hot', scoreBandPin: 'hot', scoreAt: '2026-12-01', temperature: 'hot' }, 'B')
    expect(fill).toEqual({})
  })
  // Bug: mergeLib.ts:3 NOT_FILLED lacks archivedAt/archivedBy, so merging an archived (not merged) lead stamps archive details on the live primary.
  // Fix: add 'archivedAt', 'archivedBy' (and any archive reason field) to NOT_FILLED.
  it('never copies archive bookkeeping from an archived other lead', async () => {
    const db = fakeDb({ ...base(), 'crm_leads/B': { name: 'Old', archived: true, archivedAt: '2026-03-03', archivedBy: 'm@x.com' } })
    await run(db, 'A', 'B')
    expect(db.docs.get('crm_leads/A')).not.toHaveProperty('archivedAt')
    expect(db.docs.get('crm_leads/A')).not.toHaveProperty('archivedBy')
  })
  // Bug: mergeLib.ts:10 fills phoneKey on its own; a primary with its own phone but no phoneKey gets the other's phoneKey,
  // so phone matching (intake dedupe, Data issues) then finds the primary by the wrong number.
  // Fix: add 'phoneKey' to NOT_FILLED, or copy it only together with phone (when phone is also in fill).
  it('does not give the primary a phoneKey that belongs to a different phone', () => {
    const { fill } = planMerge({ name: 'Ravi', phone: '9000000001' }, { phone: '9876543210', phoneKey: '9876543210' }, 'B')
    expect(fill).not.toHaveProperty('phoneKey')
  })
})

describe('runMerge: moving children', () => {
  it('moves more than 400 visits in one run, never more than 500 writes per batch', async () => {
    const db = fakeDb({ ...base(), ...many('crm_visits', 'leadId', 'B', 950) })
    const result = await run(db, 'A', 'B')
    expect(result.moved.crm_visits).toBe(950)
    expect(onLead(db, 'crm_visits', 'leadId', 'B')).toBe(0)
    expect(db.stats.biggestBatch).toBeLessThanOrEqual(500)
  })
  it('moves exactly 400 and 401 children (batch boundary)', async () => {
    for (const count of [400, 401]) {
      const db = fakeDb({ ...base(), ...many('crm_tasks', 'leadId', 'B', count) })
      expect((await run(db, 'A', 'B')).moved.crm_tasks).toBe(count)
    }
  })
  // Bug: mergeLeads.ts:56 stops when `rows.length < snap.size`. The other lead's own merge note (lead_id = other) always matches the
  // query; when it sorts inside a full page of 400 (ids are ordered, 'merge-…' before most auto-ids), that page moves 399 and the
  // loop stops with the rest of the activities still on the archived lead.
  // Fix: break on `snap.size < BATCH` instead of `rows.length < snap.size` (keep `if (!rows.length) break`).
  it('moves more than 400 activities in one run even though the merge note matches the query', async () => {
    const db = fakeDb({ ...base(), ...many('lead_activities', 'lead_id', 'B', 500) })
    const result = await run(db, 'A', 'B')
    expect(result.moved.lead_activities).toBe(500)
    expect(onLead(db, 'lead_activities', 'lead_id', 'B')).toBe(1)
  })
  it('resumes after step 2 failed half way: the re-run moves the rest and does not touch the leads again', async () => {
    const seed = { ...base(), ...many('crm_visits', 'leadId', 'B', 900), ...many('crm_deals', 'leadId', 'B', 3) }
    const broken = fakeDb(seed, { failCommitAfter: 1 })
    await expect(run(broken, 'A', 'B')).rejects.toThrow('UNAVAILABLE')
    expect(broken.docs.get('crm_leads/B')).toMatchObject({ archived: true, mergedInto: 'A' })
    expect(onLead(broken, 'crm_visits', 'leadId', 'B')).toBe(500)
    const db = fakeDb(Object.fromEntries(broken.docs))
    const primaryBefore = JSON.stringify(db.docs.get('crm_leads/A'))
    const result = await run(db, 'A', 'B')
    expect(result).toEqual({ merged: false, moved: { crm_visits: 500, crm_tasks: 0, crm_deals: 3, lead_activities: 0 } })
    expect(onLead(db, 'crm_visits', 'leadId', 'A')).toBe(900)
    expect(JSON.stringify(db.docs.get('crm_leads/A'))).toBe(primaryBefore)
  })
  it('a deal and a visit on each lead all end on the primary; none is dropped or merged together', async () => {
    const db = fakeDb({ ...base(), 'crm_deals/DA': { leadId: 'A', unit: 'V-12' }, 'crm_deals/DB': { leadId: 'B', unit: 'V-12' }, 'crm_visits/VA': { leadId: 'A' }, 'crm_visits/VB': { leadId: 'B' } })
    await run(db, 'A', 'B')
    expect(db.docs.get('crm_deals/DA')).toEqual({ leadId: 'A', unit: 'V-12' })
    expect(db.docs.get('crm_deals/DB')).toEqual({ leadId: 'A', unit: 'V-12' })
    expect(onLead(db, 'crm_visits', 'leadId', 'A')).toBe(2)
  })
  it('only re-points the lead id field; other fields and other leads\' children stay as they were', async () => {
    const db = fakeDb({ ...base(), 'crm_tasks/T1': { leadId: 'B', title: 'Call', status: 'Open' }, 'crm_tasks/T2': { leadId: 'Z', title: 'Other' } })
    await run(db, 'A', 'B')
    expect(db.docs.get('crm_tasks/T1')).toEqual({ leadId: 'A', title: 'Call', status: 'Open' })
    expect(db.docs.get('crm_tasks/T2')).toEqual({ leadId: 'Z', title: 'Other' })
  })
  it('covers visits, tasks, deals and activities', () => {
    expect(MERGE_CHILDREN.map(([collection]) => collection).sort()).toEqual(['crm_deals', 'crm_tasks', 'crm_visits', 'lead_activities'])
  })
})

describe('runMerge: idempotence, no deletes, registrations, activity ids', () => {
  const full = () => ({ ...base(), ...many('crm_visits', 'leadId', 'B', 3), 'lead_activities/X1': { lead_id: 'B' } })

  it('running twice is a no-op and nothing is ever deleted', async () => {
    const db = fakeDb(full())
    const count = db.docs.size
    await run(db, 'A', 'B')
    const after = JSON.stringify([...db.docs])
    expect(await run(db, 'A', 'B')).toEqual({ merged: false, moved: { crm_visits: 0, crm_tasks: 0, crm_deals: 0, lead_activities: 0 } })
    expect(JSON.stringify([...db.docs])).toBe(after)
    expect(db.stats.deletes).toBe(0)
    expect(db.docs.size).toBe(count + 2)
    expect(db.docs.has('crm_leads/B')).toBe(true)
  })
  it('keeps the registrations of both leads plus one entry for the merged lead', async () => {
    const db = fakeDb(base())
    await run(db, 'A', 'B')
    expect(db.docs.get('crm_leads/A')!.registrations).toEqual([{ source: 'Website', at: '2026-01-01' }, { source: 'Meta', at: '2026-02-02' }, { mergedFrom: 'B', source: 'Meta', at: '2026-02-02' }])
  })
  it('creates registrations when the primary had none, and survives a non-array registrations on the other', async () => {
    const db = fakeDb({ 'crm_leads/A': { name: 'Ravi' }, 'crm_leads/B': { name: 'O', registrations: 'junk' } })
    await run(db, 'A', 'B')
    expect(db.docs.get('crm_leads/A')!.registrations).toEqual([{ mergedFrom: 'B' }])
  })
  // Bug: mergeLeads.ts:37 uses FieldValue.arrayUnion, which drops elements equal to ones already on the primary, so a registration
  // both leads carry (same source and time, e.g. one form submission imported twice) is kept once and the other lead's copy is lost.
  // Fix: read the primary's registrations in the transaction and write `[...primaryRegistrations, ...plan.registrations]` (a re-run
  // returns early on mergedInto, so the append still happens only once).
  it('keeps the other lead\'s registration even when it equals one already on the primary', async () => {
    const same = { source: 'Meta', at: '2026-02-02' }
    const db = fakeDb({ 'crm_leads/A': { name: 'Ravi', registrations: [same] }, 'crm_leads/B': { name: 'O', registrations: [same] } })
    await run(db, 'A', 'B')
    expect(db.docs.get('crm_leads/A')!.registrations).toHaveLength(3)
  })
  it('writes one note on each lead with deterministic ids, and the other lead keeps its own note', async () => {
    const db = fakeDb(full())
    await run(db, 'A', 'B')
    expect(db.docs.get('lead_activities/merge-B-into-A-A')).toMatchObject({ lead_id: 'A', kind: 'system', meta: { merge: true, primaryId: 'A', otherId: 'B' } })
    expect(db.docs.get('lead_activities/merge-B-into-A-B')).toMatchObject({ lead_id: 'B' })
    expect(db.docs.get('lead_activities/X1')!.lead_id).toBe('A')
    const again = fakeDb(full())
    await run(again, 'A', 'B')
    expect(again.docs.get('lead_activities/merge-B-into-A-A')).toEqual(db.docs.get('lead_activities/merge-B-into-A-A'))
  })
  it('archives the other lead with mergedInto and mergedAt, and the primary note names the filled fields', async () => {
    const db = fakeDb({ 'crm_leads/A': { name: 'Ravi' }, 'crm_leads/B': { name: 'O', email: 'r@x.com' } })
    await run(db, 'A', 'B')
    expect(db.docs.get('crm_leads/B')).toMatchObject({ archived: true, mergedInto: 'A', mergedAt: '2026-12-20T00:00:00.000Z', updatedBy: 'admin@x.com' })
    expect(db.docs.get('lead_activities/merge-B-into-A-A')!.body).toContain('email')
  })
})
