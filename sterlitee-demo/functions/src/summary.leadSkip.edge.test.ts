import { describe, expect, it, vi } from 'vitest'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }))
// Keep the trigger options visible: the mock returns both config and handler.
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (config: unknown, handler: unknown) => ({ config, handler }) }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))

const { leadSummaryHandler, summaryOnLead } = await import('./summary')

const snap = (data?: Record<string, unknown>) => ({ exists: !!data, data: () => data })
const event = (before?: Record<string, unknown>, after?: Record<string, unknown>) => ({ data: { before: snap(before), after: snap(after) } })
// Throws if recompute runs and touches the db.
const db = () => ({ collection: vi.fn(() => { throw new Error('recomputed') }), doc: vi.fn(() => { throw new Error('recomputed') }) })
const base = { name: 'Pandurangan', status: 'Negotiation', exec: 'E', execEmail: 'e@example.com', budget: '3cr', created: '2026-11-14T00:00:00.000Z', custom: { tower: 'A' }, score: 40, scoreBand: 'warm', scoreAt: 't0', updatedBy: 'a@x', updated: 'u0' }

const skips = async (before: Record<string, unknown>, after: Record<string, unknown>) => {
  const stub = db()
  await expect(leadSummaryHandler(event(before, after) as never, stub as never)).resolves.toBeUndefined()
  expect(stub.collection).not.toHaveBeenCalled()
  expect(stub.doc).not.toHaveBeenCalled()
}
const recomputes = (e: unknown) => expect(leadSummaryHandler(e as never, db() as never)).rejects.toThrow('recomputed')

describe('leadSummaryHandler skips score-only writes', () => {
  it.each([
    ['score', { score: 90 }],
    ['scoreBand', { scoreBand: 'hot' }],
    ['scoreAt', { scoreAt: 't1' }],
    ['updatedBy', { updatedBy: 'system:score' }],
    ['updated', { updated: 'u1' }],
    ['all five together', { score: 90, scoreBand: 'hot', scoreAt: 't1', updatedBy: 'system:score', updated: 'u1' }],
  ])('only %s changed', async (_label, change) => { await skips(base, { ...base, ...change }) })
  it('score fields added to a lead that had none', async () => {
    const { score: _s, scoreBand: _b, scoreAt: _a, ...bare } = base
    await skips(bare, { ...bare, score: 10, scoreBand: 'cold', scoreAt: 't1' })
  })
  it('score fields removed', async () => {
    const { score: _s, scoreBand: _b, ...rest } = base
    await skips(base, rest)
  })
  it('an identical rewrite', async () => { await skips(base, { ...base }) })
})

describe('leadSummaryHandler recomputes on real changes', () => {
  it('create', async () => { await recomputes(event(undefined, base)) })
  it('delete', async () => { await recomputes(event(base, undefined)) })
  it.each([
    ['status', { status: 'Won' }],
    ['exec', { exec: 'Sudeep', execEmail: 'sudeep@example.com' }],
    ['archived', { archived: true }],
    ['created', { created: '2026-12-01T00:00:00.000Z' }],
    ['budget', { budget: '4cr' }],
    ['a custom field', { custom: { tower: 'B' } }],
    ['scoreBandPin (not a score-job field)', { scoreBandPin: 'hot' }],
    ['a score field together with status', { score: 90, status: 'Lost' }],
    ['a brand-new field', { config: '3BHK' }],
  ])('%s changed', async (_label, change) => { await recomputes(event(base, { ...base, ...change })) })
  it('a non-score field removed', async () => {
    const { budget: _b, ...rest } = base
    await recomputes(event(base, rest))
  })
})

describe('leadSummaryHandler with missing before/after does not throw a TypeError', () => {
  it('no event.data at all', async () => { await recomputes({}) })
  it('event.data undefined', async () => { await recomputes({ data: undefined }) })
  it('before exists but data() is undefined', async () => {
    await recomputes({ data: { before: { exists: true, data: () => undefined }, after: snap(base) } })
  })
  it('after exists but data() is undefined', async () => {
    await recomputes({ data: { before: snap(base), after: { exists: true, data: () => undefined } } })
  })
  it('both missing (neither exists)', async () => { await recomputes(event(undefined, undefined)) })
})

describe('summaryOnLead trigger options', () => {
  const trigger = summaryOnLead as unknown as { config: { document: string; memory: string; maxInstances: number } }
  it('listens on crm_leads with 512MiB and maxInstances 5', () => {
    expect(trigger.config).toMatchObject({ document: 'crm_leads/{id}', memory: '512MiB', maxInstances: 5 })
  })
})
