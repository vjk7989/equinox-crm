import { beforeEach, describe, expect, it, vi } from 'vitest'

// E2.1 edge cases: bulk tag on leads and deals, the 50-tag cap, the store merge and the Firestore write.
const fs = vi.hoisted(() => {
  const batch = { set: vi.fn(), update: vi.fn(), delete: vi.fn(), commit: vi.fn(async () => undefined) }
  return {
    batch,
    collection: vi.fn(),
    doc: vi.fn((_db: unknown, name: string, id: string) => ({ path: `${name}/${id}` })),
    getDoc: vi.fn(),
    onSnapshot: vi.fn(),
    query: vi.fn(),
    where: vi.fn(),
    updateDoc: vi.fn(),
    serverTimestamp: vi.fn(() => 'SERVER_TS'),
    writeBatch: vi.fn(() => batch),
    runTransaction: vi.fn(),
  }
})
vi.mock('firebase/firestore', () => fs)
vi.mock('../firebase', () => ({ db: {} }))

const { MAX_TAGS, auditDetail, confirmText, tagChanges, tagsSkipped } = await import('./bulkActions')
const { MAX_BATCH, planChanges, rowsToDoc, writePlan } = await import('../data/crmCollections')
const { RECORD_STORES } = await import('../data/records')

type Row = Record<string, any>
const ids = (count: number, prefix = 'c-t') => Array.from({ length: count }, (_, index) => `${prefix}${String(index).padStart(4, '0')}`)
const lead = (id: string, extra: Row = {}) => ({ id, name: `Lead ${id}`, phone: '9876543210', email: '', source: 'Website', budget: 1, config: '3BHK', project: 'Regal Park', status: 'new', exec: 'E', execEmail: 'e@x.com', city: 'X', created: '2026-01-01T00:00:00.000Z', ...extra })
const deal = (id: string, extra: Row = {}) => ({ id, unit: 'A-1', unitId: 'A-1', customer: `Cust ${id}`, phone: '9876543210', email: '', value: 100, exec: 'E', stage: 'Negotiation', project: 'Regal Park', created: '2026-01-01T00:00:00.000Z', execEmail: 'e@x.com', ...extra })
const docOf = (kind: 'leads' | 'deals', rows: Row[]) => rowsToDoc(kind, rows.map(({ id, ...data }) => ({ id: String(id), data })))
const rowsOf = (kind: 'leads' | 'deals', doc: ReturnType<typeof docOf>) => RECORD_STORES[kind].merge(doc) as unknown as Row[]
// What App's patchEach does: one store patch per change, in one document update.
const patchEach = (kind: 'leads' | 'deals', doc: ReturnType<typeof docOf>, changes: { id: string; changes: Row }[]) => changes.reduce((next, item) => RECORD_STORES[kind].patch(next, item.id, item.changes), doc)

beforeEach(() => {
  fs.batch.update.mockClear()
  fs.batch.commit.mockReset()
  fs.batch.commit.mockImplementation(async () => undefined)
  fs.writeBatch.mockClear()
})

describe('tagChanges: mixed selections', () => {
  it('adding: rows that already have the tag are not written; others get it appended', () => {
    const rows = [{ id: 'a', custom: { tags: ['c-vip001'] } }, { id: 'b', custom: { tags: ['c-hot001'] } }, { id: 'c' }]
    expect(tagChanges(rows, ['c-vip001'], [])).toEqual([
      { id: 'b', changes: { custom: { tags: ['c-hot001', 'c-vip001'] } } },
      { id: 'c', changes: { custom: { tags: ['c-vip001'] } } },
    ])
  })
  it('removing: only rows that carry the tag are written; the other tags keep their order', () => {
    const rows = [{ id: 'a', custom: { tags: ['c-x00001', 'c-vip001', 'c-y00001'] } }, { id: 'b', custom: { tags: ['c-hot001'] } }]
    expect(tagChanges(rows, [], ['c-vip001'])).toEqual([{ id: 'a', changes: { custom: { tags: ['c-x00001', 'c-y00001'] } } }])
  })
  it('removing a tag no row has is a no-op: no changes at all', () => {
    const rows = [{ id: 'a', custom: { tags: ['c-hot001'] } }, { id: 'b' }, { id: 'c', custom: null }]
    expect(tagChanges(rows, [], ['c-vip001'])).toEqual([])
    expect(tagsSkipped(rows, [], ['c-vip001'])).toEqual([])
  })
  it('removing the last tag writes an empty list (not a missing key)', () => {
    expect(tagChanges([{ id: 'a', custom: { tags: ['c-vip001'] } }], [], ['c-vip001'])).toEqual([{ id: 'a', changes: { custom: { tags: [] } } }])
  })
  it('an empty selection yields no changes and no skips', () => {
    expect(tagChanges([], ['c-vip001'], [])).toEqual([])
    expect(tagsSkipped([], ['c-vip001'], [])).toEqual([])
    expect(confirmText('tag', 0, 'Add tag "VIP"')).toBe('Add tag "VIP" on 0 leads?')
  })
  it('the same id given twice is added once', () => {
    expect(tagChanges([{ id: 'a' }], ['c-vip001', 'c-vip001'], [])).toEqual([{ id: 'a', changes: { custom: { tags: ['c-vip001'] } } }])
  })
  it('a hidden or deleted tag id is handled like any other (no list lookup), so removing a hidden tag works', () => {
    expect(tagChanges([{ id: 'a', custom: { tags: ['c-hid001'] } }], [], ['c-hid001'])).toEqual([{ id: 'a', changes: { custom: { tags: [] } } }])
  })
  it('junk custom shapes count as no tags; non-string tag entries are dropped', () => {
    for (const custom of [null, 'x', 5, ['c-vip001'], { tags: 'c-vip001' }, { tags: null }]) expect(tagChanges([{ id: 'a', custom }], ['c-new001'], [])).toEqual([{ id: 'a', changes: { custom: { tags: ['c-new001'] } } }])
    expect(tagChanges([{ id: 'a', custom: { tags: ['c-old001', 7, null] } }], ['c-new001'], [])).toEqual([{ id: 'a', changes: { custom: { tags: ['c-old001', 'c-new001'] } } }])
  })
  it('numeric row ids become strings', () => {
    expect(tagChanges([{ id: 42 }], ['c-vip001'], [])[0].id).toBe('42')
  })
  it('the change carries only custom.tags, never other custom keys or row fields', () => {
    const [change] = tagChanges([{ id: 'a', name: 'N', custom: { tags: [], budgetNote: 'x' } }], ['c-vip001'], [])
    expect(Object.keys(change.changes)).toEqual(['custom'])
    expect(Object.keys(change.changes.custom)).toEqual(['tags'])
  })
})

describe('the 50-tag cap (AC: at most 50 tags, skipped rows reported)', () => {
  it('MAX_TAGS is 50', () => expect(MAX_TAGS).toBe(50))
  it('49 tags + 1 fits: 50 tags, nothing skipped', () => {
    const rows = [{ id: 'a', custom: { tags: ids(49) } }]
    expect(tagChanges(rows, ['c-new001'], [])[0].changes.custom.tags).toHaveLength(50)
    expect(tagsSkipped(rows, ['c-new001'], [])).toEqual([])
  })
  it('50 tags + 1 is skipped: the row is not written and the tag is reported', () => {
    const rows = [{ id: 'a', custom: { tags: ids(50) } }, { id: 'b', custom: { tags: [] } }]
    expect(tagChanges(rows, ['c-new001'], [])).toEqual([{ id: 'b', changes: { custom: { tags: ['c-new001'] } } }])
    expect(tagsSkipped(rows, ['c-new001'], [])).toEqual(['c-new001'])
  })
  it('a full row that already has the tag is not reported as skipped', () => {
    const full = ids(50)
    expect(tagsSkipped([{ id: 'a', custom: { tags: full } }], [full[3]], [])).toEqual([])
  })
  it('removing from a full row and adding in the same call stays at 50', () => {
    const full = ids(50)
    const [change] = tagChanges([{ id: 'a', custom: { tags: full } }], ['c-new001'], [full[0]])
    expect(change.changes.custom.tags).toHaveLength(50)
    expect(change.changes.custom.tags).toContain('c-new001')
  })
  it('a row over the cap (legacy) keeps all its tags; removing still works', () => {
    const over = ids(52)
    expect(tagChanges([{ id: 'a', custom: { tags: over } }], ['c-new001'], [])).toEqual([])
    expect(tagChanges([{ id: 'a', custom: { tags: over } }], [], [over[0]])[0].changes.custom.tags).toHaveLength(51)
  })
  it('the skip report names the tag, so the screen can say how many rows were skipped only if it counts rows itself', () => {
    // tagsSkipped returns tag ids, deduplicated across rows: two skipped rows give one entry.
    const rows = [{ id: 'a', custom: { tags: ids(50) } }, { id: 'b', custom: { tags: ids(50, 'c-u') } }]
    expect(tagsSkipped(rows, ['c-new001'], [])).toEqual(['c-new001'])
  })
})

describe('confirm text and audit on deals and leads (AC: audited like bulk_update)', () => {
  it('deals use the deal noun', () => {
    expect(confirmText('tag', 1, 'Add tag "VIP"', 'deal')).toBe('Add tag "VIP" on 1 deal?')
    expect(confirmText('tag', 3, 'Remove tag "VIP"', 'deal')).toBe('Remove tag "VIP" on 3 deals?')
  })
  it('the audit is bulk_update with a count only', () => {
    expect(auditDetail('tag', 0)).toEqual({ event: 'bulk_update', detail: 'tag 0' })
    expect(auditDetail('tag', 501)).toEqual({ event: 'bulk_update', detail: 'tag 501' })
  })
})

describe('store merge (withPatch) for a tag change', () => {
  it('row custom null: the patch creates the custom map with tags', () => {
    const doc = docOf('leads', [lead('a', { custom: null })])
    const [row] = rowsOf('leads', patchEach('leads', doc, tagChanges(rowsOf('leads', doc), ['c-vip001'], [])))
    expect(row.custom).toEqual({ tags: ['c-vip001'] })
  })
  it('other custom keys on the row survive a tag change', () => {
    const doc = docOf('leads', [lead('a', { custom: { tags: ['c-old001'], budgetNote: 'cash', score2: 3 } })])
    const [row] = rowsOf('leads', patchEach('leads', doc, tagChanges(rowsOf('leads', doc), ['c-vip001'], [])))
    expect(row.custom).toEqual({ tags: ['c-old001', 'c-vip001'], budgetNote: 'cash', score2: 3 })
    expect(row.name).toBe('Lead a')
  })
  it('a patch with custom null leaves the row custom map as it was', () => {
    const doc = docOf('leads', [lead('a', { custom: { tags: ['c-old001'] } })])
    const after = RECORD_STORES.leads.patch(doc, 'a', { custom: null })
    expect(rowsOf('leads', after)[0].custom).toEqual({ tags: ['c-old001'] })
  })
  it('removing the last tag keeps an empty tags list on the row', () => {
    const doc = docOf('deals', [deal('d1', { custom: { tags: ['c-vip001'], note: 'x' } })])
    const [row] = rowsOf('deals', patchEach('deals', doc, tagChanges(rowsOf('deals', doc), [], ['c-vip001'])))
    expect(row.custom).toEqual({ tags: [], note: 'x' })
  })
  it('two tag changes in a row on the same record both land', () => {
    let doc = docOf('deals', [deal('d1')])
    doc = patchEach('deals', doc, tagChanges(rowsOf('deals', doc), ['c-a00001'], []))
    doc = patchEach('deals', doc, tagChanges(rowsOf('deals', doc), ['c-b00001'], []))
    expect(rowsOf('deals', doc)[0].custom).toEqual({ tags: ['c-a00001', 'c-b00001'] })
  })
})

describe('Firestore write of a bulk tag (AC: only custom.tags is written)', () => {
  it('leads: one update per changed row with custom.tags (+ updatedBy for the rules), nothing else', () => {
    const before = docOf('leads', [lead('a', { custom: { tags: ['c-vip001'], note: 'x' } }), lead('b', { custom: { note: 'y' } })])
    const after = patchEach('leads', before, tagChanges(rowsOf('leads', before), ['c-vip001'], []))
    const plan = planChanges('leads', before, after, 'e@x.com', 'boss@x.com')
    expect(plan.creates).toEqual([])
    expect(plan.deletes).toEqual([])
    expect(plan.updates).toEqual([{ docId: 'b', fields: { 'custom.tags': ['c-vip001'], updatedBy: 'boss@x.com' } }])
  })
  it('deals: only custom.tags, no updatedBy, no stage guard', () => {
    const before = docOf('deals', [deal('d1'), deal('d2', { custom: { tags: ['c-hot001'] } })])
    const after = patchEach('deals', before, tagChanges(rowsOf('deals', before), ['c-vip001'], []))
    const plan = planChanges('deals', before, after, 'e@x.com', 'boss@x.com')
    expect(plan.updates).toEqual([
      { docId: 'd1', fields: { 'custom.tags': ['c-vip001'] } },
      { docId: 'd2', fields: { 'custom.tags': ['c-hot001', 'c-vip001'] } },
    ])
  })
  it('a no-op remove produces no write at all', () => {
    const before = docOf('leads', [lead('a'), lead('b', { custom: { tags: ['c-hot001'] } })])
    const after = patchEach('leads', before, tagChanges(rowsOf('leads', before), [], ['c-vip001']))
    expect(after).toBe(before)
    expect(planChanges('leads', before, after, null, 'boss@x.com').updates).toEqual([])
  })
  it(`more than 500 rows: every row is written, in batches of at most ${MAX_BATCH}`, async () => {
    const rows = Array.from({ length: 1001 }, (_, index) => lead(`L${index}`))
    const before = docOf('leads', rows)
    const changes = tagChanges(rowsOf('leads', before), ['c-vip001'], [])
    expect(changes).toHaveLength(1001)
    const plan = planChanges('leads', before, patchEach('leads', before, changes), null, 'boss@x.com')
    expect(plan.updates).toHaveLength(1001)
    await writePlan('leads', plan)
    expect(fs.batch.update).toHaveBeenCalledTimes(1001)
    expect(fs.batch.commit).toHaveBeenCalledTimes(Math.ceil(1001 / MAX_BATCH))
    expect(MAX_BATCH).toBeLessThanOrEqual(500)
  })
  it('one failing batch: earlier batches stay committed, the write rejects (partial success)', async () => {
    const before = docOf('leads', Array.from({ length: MAX_BATCH + 10 }, (_, index) => lead(`L${index}`)))
    const plan = planChanges('leads', before, patchEach('leads', before, tagChanges(rowsOf('leads', before), ['c-vip001'], [])), null, 'boss@x.com')
    fs.batch.commit.mockImplementationOnce(async () => undefined).mockImplementationOnce(async () => { throw new Error('permission-denied') })
    await expect(writePlan('leads', plan)).rejects.toThrow('permission-denied')
    expect(fs.batch.commit).toHaveBeenCalledTimes(2)
  })
})
