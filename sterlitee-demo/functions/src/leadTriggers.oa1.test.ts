import { beforeEach, describe, expect, it, vi } from 'vitest'

// OA1.7: first-source stamp and change history from leadStatusTriggers, lastContactAt from leadContactTrigger. Minimal in-memory Firestore.
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const writes: { op: string; path: string; data?: Data }[] = []
  const snap = (path: string) => ({ id: path.split('/').pop()!, exists: docs.has(path), ref: ref(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  function ref(path: string) {
    return {
      path,
      get: async () => snap(path),
      create: async (data: Data) => {
        if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
        docs.set(path, structuredClone(data)); writes.push({ op: 'create', path, data })
      },
      update: async (data: Data) => { docs.set(path, { ...docs.get(path), ...data }); writes.push({ op: 'update', path, data }) },
    }
  }
  const query = (name: string, filters: [string, unknown][] = []): any => ({
    where: (field: string, _op: string, value: unknown) => query(name, [...filters, [field, value]]),
    get: async () => ({ docs: [...docs.keys()].filter(path => path.startsWith(`${name}/`) && filters.every(([field, value]) => docs.get(path)![field] === value)).sort().map(snap) }),
  })
  const db = {
    doc: ref,
    collection: (name: string) => query(name),
    batch: () => {
      const pending: (() => void)[] = []
      return { update: (target: { path: string }, data: Data) => { pending.push(() => { docs.set(target.path, { ...docs.get(target.path), ...data }); writes.push({ op: 'update', path: target.path, data }) }) }, commit: async () => pending.forEach(run => run()) }
    },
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
  }
  return { docs, writes, db, handlers: {} as Record<string, (event: unknown) => Promise<void>> }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-functions/v2/firestore', () => ({
  onDocumentWritten: (path: string, handler: (event: unknown) => Promise<void>) => { fake.handlers[path] = handler; return handler },
  onDocumentCreated: (path: string, handler: (event: unknown) => Promise<void>) => { fake.handlers[`created:${path}`] = handler; return handler },
}))

await import('./leadTriggers')
await import('./leadActivityTrigger')

const AT = '2026-12-18T18:45:00.000Z'
const leadEvent = (before: unknown, after: unknown, leadId = 'L1', time = AT) => fake.handlers['crm_leads/{leadId}']({
  time, params: { leadId },
  data: { before: { data: () => before ?? undefined }, after: { data: () => after ?? undefined, ref: fake.db.doc(`crm_leads/${leadId}`) } },
})
const activityEvent = (activity: unknown) => fake.handlers['created:lead_activities/{activityId}']({ data: activity === undefined ? undefined : { data: () => activity } })
const history = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('lead_activities/hc-'))
const setTracked = (trackedFields: unknown) => fake.docs.set('shared_documents/crm_settings', { doc: { history: { trackedFields } } })

beforeEach(() => {
  fake.docs.clear()
  fake.writes.length = 0
  fake.docs.set('shared_documents/lead_settings', { doc: { statuses: [] } })
})

describe('leadStatusTriggers: first source', () => {
  it('stamps firstSource/firstSourceAt on create from source', async () => {
    fake.docs.set('crm_leads/L1', { source: 'Website' })
    await leadEvent(null, { source: 'Website' })
    expect(fake.docs.get('crm_leads/L1')).toMatchObject({ firstSource: 'Website', firstSourceAt: AT })
  })
  it('never overwrites once set, even when source changes', async () => {
    fake.docs.set('crm_leads/L1', { source: 'Meta', firstSource: 'Website', firstSourceAt: '2026-01-01T00:00:00.000Z' })
    await leadEvent({ source: 'Website', firstSource: 'Website' }, { source: 'Meta', firstSource: 'Website', firstSourceAt: '2026-01-01T00:00:00.000Z' })
    expect(fake.docs.get('crm_leads/L1')).toMatchObject({ firstSource: 'Website', firstSourceAt: '2026-01-01T00:00:00.000Z' })
    // Only the automatic score may be written; nothing about the first source.
    expect(fake.writes.filter(write => write.path === 'crm_leads/L1').flatMap(write => Object.keys(write.data)).filter(key => !['score', 'scoreBand', 'scoreAt', 'updatedBy'].includes(key))).toEqual([])
  })
  it('no write on delete', async () => {
    await leadEvent({ source: 'Website' }, null)
    expect(fake.writes).toEqual([])
  })
})

describe('leadStatusTriggers: change history', () => {
  it('no history on create', async () => {
    await leadEvent(null, { city: 'Pune', firstSource: 'x' })
    expect(history()).toEqual([])
  })
  it('one entry per changed default-tracked field, by updatedBy', async () => {
    await leadEvent({ city: 'Pune', exec: 'A', firstSource: 'x' }, { city: 'Goa', exec: 'B', name: 'renamed', firstSource: 'x', updatedBy: 'rep@sterlitee.com' })
    const entries = history()
    expect(entries.map(([, data]) => (data.meta as { field: string }).field).sort()).toEqual(['city', 'exec'])
    for (const [, data] of entries) expect(data).toMatchObject({ lead_id: 'L1', kind: 'system', author_email: 'rep@sterlitee.com', at: AT, meta: { history: true, by: 'rep@sterlitee.com' } })
  })
  it('by falls back to system when updatedBy is missing or blank', async () => {
    await leadEvent({ city: 'Pune', firstSource: 'x' }, { city: 'Goa', firstSource: 'x', updatedBy: '' })
    expect(history()[0][1]).toMatchObject({ author_email: 'system', meta: { by: 'system' } })
  })
  it('null vs undefined vs empty string makes no entry', async () => {
    await leadEvent({ city: null, project: '', budgetRange: undefined, firstSource: 'x' }, { city: '', project: null, firstSource: 'x' })
    expect(history()).toEqual([])
  })
  it('replay of the same event is idempotent (deterministic ids, no duplicates, no throw)', async () => {
    const before = { city: 'Pune', firstSource: 'x' }
    const after = { city: 'Goa', firstSource: 'x' }
    await leadEvent(before, after)
    await leadEvent(before, after)
    expect(history()).toHaveLength(1)
    expect(history()[0][0]).toBe(`lead_activities/hc-L1-${Date.parse(AT)}-city`)
  })
  it('admin trackedFields drive it, custom fields included; empty list tracks nothing', async () => {
    setTracked(['custom.vip', 'name'])
    await leadEvent({ city: 'A', name: 'X', custom: { vip: 'no' }, firstSource: 'x' }, { city: 'B', name: 'Y', custom: { vip: 'yes' }, firstSource: 'x' })
    expect(history().map(([, data]) => (data.meta as { field: string }).field).sort()).toEqual(['custom.vip', 'name'])
    fake.docs.clear(); setTracked([])
    await leadEvent({ city: 'A', firstSource: 'x' }, { city: 'B', firstSource: 'x' })
    expect(history()).toEqual([])
  })
  it('two tracked fields that differ only by . vs _ each get their own entry', async () => {
    setTracked(['custom.vip', 'custom_vip'])
    await leadEvent({ custom: { vip: 'no' }, custom_vip: 1, firstSource: 'x' }, { custom: { vip: 'yes' }, custom_vip: 2, firstSource: 'x' })
    expect(history()).toHaveLength(2)
  })
  it('a different event time for the same change is a separate entry', async () => {
    await leadEvent({ city: 'A', firstSource: 'x' }, { city: 'B', firstSource: 'x' })
    await leadEvent({ city: 'B', firstSource: 'x' }, { city: 'A', firstSource: 'x' }, 'L1', '2026-12-18T18:46:00.000Z')
    expect(history()).toHaveLength(2)
  })
})

describe('leadContactTrigger', () => {
  const lead = (lastContactAt?: string) => fake.docs.set('crm_leads/L1', lastContactAt ? { lastContactAt } : {})
  it('call/note/meeting move lastContactAt forward', async () => {
    lead()
    await activityEvent({ lead_id: 'L1', kind: 'call', at: '2026-12-18T10:00:00.000Z', author_email: 'rep@x' })
    expect(fake.docs.get('crm_leads/L1')!.lastContactAt).toBe('2026-12-18T10:00:00.000Z')
    await activityEvent({ lead_id: 'L1', kind: 'meeting', at: '2026-12-18T11:00:00.000Z', author_email: 'rep@x' })
    expect(fake.docs.get('crm_leads/L1')!.lastContactAt).toBe('2026-12-18T11:00:00.000Z')
  })
  it('out-of-order older event does not move it back', async () => {
    lead('2026-12-18T11:00:00.000Z')
    await activityEvent({ lead_id: 'L1', kind: 'note', at: '2026-12-18T09:00:00.000Z', author_email: 'rep@x' })
    expect(fake.docs.get('crm_leads/L1')!.lastContactAt).toBe('2026-12-18T11:00:00.000Z')
    expect(fake.writes).toEqual([])
  })
  it('bot intake notes ignored; mcube calls count', async () => {
    lead()
    for (const bot of ['website', 'meta', 'googleads', 'mcube', 'calendar']) await activityEvent({ lead_id: 'L1', kind: 'note', at: '2026-12-18T10:00:00.000Z', author_email: `${bot}@sterlitee.com` })
    expect(fake.docs.get('crm_leads/L1')!.lastContactAt).toBeUndefined()
    await activityEvent({ lead_id: 'L1', kind: 'call', at: '2026-12-18T10:00:00.000Z', author_email: 'mcube@sterlitee.com' })
    expect(fake.docs.get('crm_leads/L1')!.lastContactAt).toBe('2026-12-18T10:00:00.000Z')
  })
  it('history system entries do not count as contact', async () => {
    lead()
    await activityEvent({ lead_id: 'L1', kind: 'system', at: '2026-12-18T10:00:00.000Z', author_email: 'rep@x', meta: { history: true } })
    expect(fake.writes).toEqual([])
  })
  it('missing lead, missing lead_id, empty event: nothing written, no throw', async () => {
    await activityEvent({ lead_id: 'NOPE', kind: 'call', at: '2026-12-18T10:00:00.000Z' })
    await activityEvent({ kind: 'call', at: '2026-12-18T10:00:00.000Z' })
    await activityEvent({ lead_id: 7, kind: 'call', at: '2026-12-18T10:00:00.000Z' })
    await activityEvent(undefined)
    expect(fake.writes).toEqual([])
    expect(fake.docs.has('crm_leads/NOPE')).toBe(false)
  })
})
