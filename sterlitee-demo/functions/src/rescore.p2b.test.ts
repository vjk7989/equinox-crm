import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sanitizeLists } from './crm/listsLib'

// Phase 2b: the nightly rescore over a minimal in-memory Firestore with paging.
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const updates: string[] = []
  const snap = (path: string) => ({ id: path.split('/').pop()!, exists: docs.has(path), ref: ref(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  function ref(path: string) {
    return { path, get: async () => snap(path) }
  }
  type Options = { limit: number; after?: string }
  const query = (name: string, filters: [string, unknown][] = [], options: Options = { limit: Infinity }): any => ({
    where: (field: string, _op: string, value: unknown) => query(name, [...filters, [field, value]], options),
    orderBy: () => query(name, filters, options),
    limit: (limit: number) => query(name, filters, { ...options, limit }),
    startAfter: (last: { ref: { path: string } }) => query(name, filters, { ...options, after: last.ref.path }),
    get: async () => {
      const found = [...docs.keys()].filter(path => path.startsWith(`${name}/`) && path.split('/').length === 2 && filters.every(([field, value]) => docs.get(path)![field] === value) && (!options.after || path > options.after)).sort().slice(0, options.limit).map(snap)
      return { docs: found, empty: !found.length }
    },
  })
  const db = {
    doc: ref,
    collection: (name: string) => query(name),
    batch: () => {
      const pending: (() => void)[] = []
      return {
        update: (target: { path: string }, data: Data) => { pending.push(() => { updates.push(target.path); docs.set(target.path, { ...docs.get(target.path), ...data }) }) },
        commit: async () => pending.forEach(apply => apply()),
      }
    },
  }
  return { docs, db, updates, handlers: {} as Record<string, () => Promise<void>> }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: () => Promise<void>) => { fake.handlers.rescore = handler; return handler } }))

await import('./rescore')
const run = () => fake.handlers.rescore()
const NOW = new Date('2026-12-19T21:00:00.000Z')
const DAY = 86_400_000
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString()
const DONE = sanitizeLists(undefined).visitStatuses.find(item => item.state === 'done')!.id
const SCORING = { rules: [{ field: 'source', value: 'Walk-in', points: 50 }], events: { visitDone: { points: 20, max: 2 }, callConnected: { points: 5, max: 4 } }, decayPerDay: 2, graceDays: 3, bands: { hot: 60, warm: 30 } }
const lead = (id: string) => fake.docs.get(`crm_leads/${id}`)!

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  fake.docs.clear()
  fake.updates.length = 0
  fake.docs.set('shared_documents/crm_settings', { doc: { scoring: structuredClone(SCORING) } })
})
afterEach(() => vi.useRealTimers())

describe('nightlyRescore', () => {
  it('applies decay to a quiet lead and marks the write as the system score', async () => {
    fake.docs.set('crm_leads/L1', { source: 'Walk-in', created: ago(10), temperature: 'Hot', score: 50, scoreBand: 'warm' })
    await run()
    expect(lead('L1')).toMatchObject({ score: 36, scoreBand: 'warm', updatedBy: 'system:score', scoreAt: '__ts', temperature: 'Hot' })
  })
  it('does not write an unchanged lead', async () => {
    fake.docs.set('crm_leads/L1', { source: 'Walk-in', lastContactAt: ago(1), score: 50, scoreBand: 'warm' })
    await run()
    expect(fake.updates).toEqual([])
  })
  it('skips archived leads (true and 1)', async () => {
    fake.docs.set('crm_leads/A', { source: 'Walk-in', archived: true })
    fake.docs.set('crm_leads/B', { source: 'Walk-in', archived: 1 })
    fake.docs.set('crm_leads/C', { source: 'Walk-in', archived: false })
    await run()
    expect(fake.updates).toEqual(['crm_leads/C'])
  })
  it('does nothing when scoring is off', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { scoring: { ...SCORING, enabled: false } } })
    fake.docs.set('crm_leads/L1', { source: 'Walk-in' })
    await run()
    expect(fake.updates).toEqual([])
  })
  it('a lead with no created or contact date does not decay', async () => {
    fake.docs.set('crm_leads/L1', { source: 'Walk-in' })
    await run()
    expect(lead('L1').score).toBe(50)
  })
  it('counts done visits and connected calls per lead, capped, and ignores unanswered calls', async () => {
    fake.docs.set('crm_leads/L1', { lastContactAt: ago(0) })
    for (const id of ['v1', 'v2', 'v3']) fake.docs.set(`crm_visits/${id}`, { leadId: 'L1', status: DONE })
    fake.docs.set('crm_visits/v4', { leadId: 'L1', status: 'Scheduled' })
    fake.docs.set('lead_activities/c1', { lead_id: 'L1', kind: 'call', body: 'Call', meta: { durationSec: 40 } })
    fake.docs.set('lead_activities/c2', { lead_id: 'L1', kind: 'call', body: 'Not answered', meta: { durationSec: 0 } })
    fake.docs.set('lead_activities/c3', { lead_id: 'L2', kind: 'call', body: 'Call' })
    await run()
    expect(lead('L1')).toMatchObject({ score: 45, scoreBand: 'warm' })
  })
  it('keeps a pinned band while the number decays', async () => {
    fake.docs.set('crm_leads/L1', { source: 'Walk-in', created: ago(10), scoreBandPin: 'hot' })
    await run()
    expect(lead('L1')).toMatchObject({ score: 36, scoreBand: 'hot' })
  })
  it('pages through more than one page of leads', async () => {
    for (let index = 0; index < 450; index++) fake.docs.set(`crm_leads/L${String(index).padStart(4, '0')}`, { source: 'Walk-in' })
    await run()
    expect(new Set(fake.updates).size).toBe(450)
  })
  it('a visit or call with no lead id does not throw', async () => {
    fake.docs.set('crm_visits/v1', { status: DONE })
    fake.docs.set('lead_activities/c1', { kind: 'call', body: 'Call' })
    fake.docs.set('crm_leads/L1', { source: 'Walk-in' })
    await expect(run()).resolves.toBeUndefined()
    expect(lead('L1').score).toBe(50)
  })
})
