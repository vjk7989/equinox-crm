import { describe, expect, it, vi } from 'vitest'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_config: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))

const { leadSummaryHandler } = await import('./summary')

const snap = (data?: Record<string, unknown>) => ({ exists: !!data, data: () => data })
const event = (before?: Record<string, unknown>, after?: Record<string, unknown>) => ({ data: { before: snap(before), after: snap(after) } })
// Throws if recompute runs and touches the db.
const db = () => ({ collection: vi.fn(() => { throw new Error('recomputed') }), doc: vi.fn(() => { throw new Error('recomputed') }) })

describe('leadSummaryHandler', () => {
  it('skips when only score fields changed', async () => {
    const stub = db()
    await expect(leadSummaryHandler(event({ status: 'new', score: 1 }, { status: 'new', score: 9, scoreBand: 'hot', scoreAt: 't', updatedBy: 'system:score' }) as never, stub as never)).resolves.toBeUndefined()
    expect(stub.collection).not.toHaveBeenCalled()
  })
  it('recomputes when a real field changed', async () => {
    await expect(leadSummaryHandler(event({ status: 'new', score: 1 }, { status: 'won', score: 9 }) as never, db() as never)).rejects.toThrow('recomputed')
  })
  it('recomputes on create', async () => {
    await expect(leadSummaryHandler(event(undefined, { status: 'new' }) as never, db() as never)).rejects.toThrow('recomputed')
  })
})
