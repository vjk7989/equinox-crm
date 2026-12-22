import { beforeEach, describe, expect, it, vi } from 'vitest'

// Phase 2b: score and reassignment logging inside the lead trigger. Minimal in-memory Firestore that records every lead update.
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const leadUpdates: Data[] = []
  const snap = (path: string) => ({ id: path.split('/').pop()!, exists: docs.has(path), ref: ref(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  function ref(path: string) {
    return {
      path,
      get: async () => snap(path),
      create: async (data: Data) => {
        if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
        docs.set(path, structuredClone(data))
      },
      update: async (data: Data) => {
        if (path.startsWith('crm_leads/')) leadUpdates.push(structuredClone(data))
        const next = { ...docs.get(path), ...data }
        for (const [key, value] of Object.entries(next)) if (value === '__delete') delete next[key]
        docs.set(path, next)
      },
    }
  }
  const query = (name: string, filters: [string, unknown][] = []): any => ({
    where: (field: string, _op: string, value: unknown) => query(name, [...filters, [field, value]]),
    get: async () => ({ docs: [...docs.keys()].filter(path => path.startsWith(`${name}/`) && filters.every(([field, value]) => docs.get(path)![field] === value)).sort().map(snap) }),
  })
  const db = {
    // Writes land together after the work, as a commit does.
    runTransaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const later: (() => Promise<void>)[] = []
      const out = await run({
        get: (target: { get: () => Promise<unknown> }) => target.get(),
        update: (target: { update: (data: Data) => Promise<void> }, data: Data) => { later.push(() => target.update(data)) },
        create: (target: { create: (data: Data) => Promise<void> }, data: Data) => { later.push(() => target.create(data)) },
      })
      for (const write of later) await write()
      return out
    },
    doc: ref,
    collection: (name: string) => query(name),
    batch: () => {
      const pending: (() => void)[] = []
      return { update: (target: { path: string }, data: Data) => { pending.push(() => { docs.set(target.path, { ...docs.get(target.path), ...data }) }) }, commit: async () => pending.forEach(apply => apply()) }
    },
  }
  return { docs, db, leadUpdates, handlers: {} as Record<string, (event: unknown) => Promise<void>> }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts', delete: () => '__delete' } }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (path: string, handler: (event: unknown) => Promise<void>) => { fake.handlers[path] = handler; return handler } }))

await import('./leadTriggers')
const AT = '2026-12-19T06:00:00.000Z'
const SCORING = { rules: [{ field: 'source', value: 'Walk-in', points: 70 }, { field: 'source', value: 'Web', points: 10 }], decayPerDay: 0, bands: { hot: 60, warm: 30 } }
const fire = (before: unknown, after: unknown, time = AT, leadId = 'L1') => fake.handlers['crm_leads/{leadId}']({
  time, params: { leadId }, data: { before: { data: () => before ?? undefined }, after: { data: () => after ?? undefined, ref: fake.db.doc(`crm_leads/${leadId}`) } },
})
// A write as Firestore would deliver it: store it, then fire with the stored before/after.
const write = async (changes: Record<string, unknown>, leadId = 'L1') => {
  const before = fake.docs.get(`crm_leads/${leadId}`) ?? null
  const after = { ...before, ...changes }
  fake.docs.set(`crm_leads/${leadId}`, after)
  await fire(before && structuredClone(before), structuredClone(after), AT, leadId)
}
const stored = (leadId = 'L1') => fake.docs.get(`crm_leads/${leadId}`)!
const activities = (prefix: string) => [...fake.docs.entries()].filter(([path]) => path.startsWith(`lead_activities/${prefix}`))
const scoreWrites = () => fake.leadUpdates.filter(update => 'score' in update).length
const base = { name: 'Asha', exec: 'Ravi', execEmail: 'ravi@x.com', status: 'pre-fresh', temperature: 'Cold' }

beforeEach(() => {
  fake.docs.clear()
  fake.leadUpdates.length = 0
  fake.docs.set('shared_documents/lead_settings', { doc: { statuses: [{ id: 'pre-fresh' }, { id: 'pre-hot' }] } })
  fake.docs.set('shared_documents/crm_settings', { doc: { scoring: structuredClone(SCORING) } })
})

describe('score in the lead trigger', () => {
  it('a new lead is scored with the system mark and the manual temperature untouched', async () => {
    await write({ ...base, source: 'Walk-in' })
    expect(stored()).toMatchObject({ score: 70, scoreBand: 'hot', updatedBy: 'system:score', temperature: 'Cold' })
    expect(fake.leadUpdates.every(update => !('temperature' in update))).toBe(true)
  })
  it('our own score write coming back does not write again (no loop)', async () => {
    fake.docs.set('crm_leads/L1', { ...base, source: 'Web', updatedBy: 'ravi@x.com' })
    await write({ source: 'Walk-in', updatedBy: 'ravi@x.com' })
    const before = structuredClone(stored())
    const afterEcho = structuredClone(stored())
    const preEcho = { ...afterEcho, score: undefined, scoreBand: undefined, scoreAt: undefined, updatedBy: 'ravi@x.com' }
    for (const key of ['score', 'scoreBand', 'scoreAt']) delete (preEcho as Record<string, unknown>)[key]
    const count = scoreWrites()
    await fire(preEcho, afterEcho)
    expect(scoreWrites()).toBe(count)
    expect(stored()).toEqual(before)
  })
  it('an unrelated write that leaves the score unchanged does not rewrite it', async () => {
    await write({ ...base, source: 'Walk-in' })
    const count = scoreWrites()
    await write({ name: 'Asha K', updatedBy: 'ravi@x.com' })
    expect(scoreWrites()).toBe(count)
  })
  it('archived leads (true and 1) are not scored', async () => {
    await write({ ...base, source: 'Walk-in', archived: true }, 'A')
    await write({ ...base, source: 'Walk-in', archived: 1 }, 'B')
    expect(stored('A').score).toBeUndefined()
    expect(stored('B').score).toBeUndefined()
  })
  it('scoring off writes no score', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { scoring: { ...SCORING, enabled: false } } })
    await write({ ...base, source: 'Walk-in' })
    expect(stored().score).toBeUndefined()
  })
  it('a pin sets the band, is logged once, and an invalid pin falls back to the computed band', async () => {
    await write({ ...base, source: 'Walk-in' })
    await write({ scoreBandPin: 'cold', updatedBy: 'boss@x.com' })
    expect(stored()).toMatchObject({ score: 70, scoreBand: 'cold' })
    expect(activities('sp-')).toHaveLength(1)
    await write({ scoreBandPin: 'boiling', updatedBy: 'boss@x.com' })
    expect(stored().scoreBand).toBe('hot')
  })
  it('a deleted lead does nothing', async () => {
    await expect(fire({ ...base }, null)).resolves.toBeUndefined()
    expect(fake.leadUpdates).toEqual([])
  })
  // Race: an older trigger run lands its score after a newer one. The echo of that stale write differs only in score fields,
  // so the guard drops it and the stale score sticks until the nightly job.
  it('a stale score write racing a newer status/source write is corrected', async () => {
    fake.docs.set('crm_leads/L1', { ...base, source: 'Web', score: 10, scoreBand: 'cold', firstSource: 'Web', firstSourceAt: '2026-12-01T00:00:00.000Z' })
    const older = structuredClone(stored())
    const olderAfter = { ...older, source: 'Walk-in', updatedBy: 'ravi@x.com' }
    const newerAfter = { ...olderAfter, source: 'Web', status: 'pre-hot' }
    fake.docs.set('crm_leads/L1', structuredClone(newerAfter))
    await fire(olderAfter, newerAfter)
    const beforeStale = structuredClone(stored())
    await fire(older, olderAfter)
    await fire(beforeStale, structuredClone(stored()))
    expect(stored().score).toBe(10)
  })
})

describe('manual reassignment logging', () => {
  it('a person reassigning with a reason is logged once and the reason is cleared', async () => {
    await write({ ...base, source: 'Web' })
    await write({ exec: 'Meera', execEmail: 'meera@x.com', updatedBy: 'boss@x.com', reassignReason: ' on leave ' })
    const logs = activities('ra-')
    expect(logs).toHaveLength(1)
    expect(logs[0][1]).toMatchObject({ author_email: 'boss@x.com', meta: { reassign: true, from: 'Ravi', to: 'Meera', by: 'boss@x.com', reason: 'on leave' } })
    expect(stored().reassignReason).toBeUndefined()
  })
  it('a replay of the same event does not log twice', async () => {
    const before = { ...base }
    const after = { ...base, exec: 'Meera', execEmail: 'meera@x.com', updatedBy: 'boss@x.com', reassignReason: 'x' }
    fake.docs.set('crm_leads/L1', structuredClone(after))
    await fire(before, after)
    await fire(before, after)
    expect(activities('ra-')).toHaveLength(1)
  })
  it('clearing the reason does not produce a second log', async () => {
    await write({ ...base })
    await write({ exec: 'Meera', execEmail: 'meera@x.com', updatedBy: 'boss@x.com', reassignReason: 'x' })
    const before = { ...stored(), reassignReason: 'x' }
    await fire(before, structuredClone(stored()), '2026-12-19T06:00:01.000Z')
    expect(activities('ra-')).toHaveLength(1)
  })
  it('intake creation and system owner changes are not logged as manual', async () => {
    await write({ ...base, updatedBy: 'boss@x.com' })
    await write({ exec: 'Meera', execEmail: 'meera@x.com', updatedBy: 'system:roundrobin' })
    await write({ exec: 'Sita', execEmail: 'sita@x.com', updatedBy: undefined })
    expect(activities('ra-')).toEqual([])
  })
  it('a reassignment without a reason is still logged, marked none given', async () => {
    await write({ ...base })
    await write({ exec: 'Meera', execEmail: 'meera@x.com', updatedBy: 'boss@x.com' })
    expect(String(activities('ra-')[0][1].body)).toContain('(none given)')
  })
})
