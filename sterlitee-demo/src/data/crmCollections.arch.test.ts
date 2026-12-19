import { beforeEach, describe, expect, it, vi } from 'vitest'

const fs = vi.hoisted(() => {
  const batch = { set: vi.fn(), update: vi.fn(), delete: vi.fn(), commit: vi.fn(async () => undefined) }
  return {
    batch,
    collection: vi.fn((_db: unknown, name: string) => ({ collection: name })),
    doc: vi.fn((_db: unknown, name: string, id: string) => ({ path: `${name}/${id}` })),
    getDoc: vi.fn(),
    onSnapshot: vi.fn(),
    query: vi.fn(),
    where: vi.fn(),
    serverTimestamp: vi.fn(() => 'SERVER_TS'),
    writeBatch: vi.fn(() => batch),
    runTransaction: vi.fn(),
  }
})
vi.mock('firebase/firestore', () => fs)
vi.mock('../firebase', () => ({ db: {} }))

const { planChanges, rowsToDoc, writePlan } = await import('./crmCollections')
const { RECORD_STORES } = await import('./records')
const { isArchived } = await import('../crm/leadViews')
const { assignChanges } = await import('../crm/bulkActions')

// Archive model on the data layer: rows carry archived as 0/1, Firestore holds a boolean, leads are never deleted.
type Row = Record<string, string | number>
const lead = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `Lead ${id}`, phone: '9876543210', email: '', source: 'Website', budget: 1, project: 'Regal Park', status: 'new', exec: 'E', execEmail: 'e@x.com', city: 'X', created: '2026-01-01T00:00:00.000Z', ...extra })
const docOf = (rows: Array<Record<string, unknown>>) => rowsToDoc('leads', rows.map(({ id: rowId, ...data }) => ({ id: String(rowId), data })))
const rowsOf = (doc: ReturnType<typeof docOf>) => RECORD_STORES.leads.merge(doc) as unknown as Row[]
const rowOf = (doc: ReturnType<typeof docOf>, id: string) => rowsOf(doc).find(row => row.id === id)!
const ARCHIVE = { archived: 1, archivedAt: '2026-12-19T00:00:00.000Z', archivedBy: 'boss@example.com' }
const RESTORE = { archived: 0, archivedAt: '', archivedBy: '' }

beforeEach(() => { vi.clearAllMocks() })

describe('reading archived from Firestore (rowsToDoc + isArchived)', () => {
  it('boolean true reads as 1 and counts as archived', () => {
    const row = rowOf(docOf([lead('a', { archived: true })]), 'a')
    expect(row.archived).toBe(1)
    expect(isArchived(row)).toBe(true)
  })
  it('boolean false reads as 0 and is live', () => {
    const row = rowOf(docOf([lead('a', { archived: false })]), 'a')
    expect(row.archived).toBe(0)
    expect(isArchived(row)).toBe(false)
  })
  it('missing archived is live (field omitted, not defaulted)', () => {
    const row = rowOf(docOf([lead('a')]), 'a')
    expect(row).not.toHaveProperty('archived')
    expect(isArchived(row)).toBe(false)
  })
  it('null archived is live', () => {
    expect(isArchived(rowOf(docOf([lead('a', { archived: null })]), 'a'))).toBe(false)
  })
  it('the string "true" is dropped by the schema and is live', () => {
    const row = rowOf(docOf([lead('a', { archived: 'true' })]), 'a')
    expect(row).not.toHaveProperty('archived')
    expect(isArchived(row)).toBe(false)
  })
  it('a stray number other than 1 (e.g. 2) is not archived', () => {
    expect(isArchived(rowOf(docOf([lead('a', { archived: 2 })]), 'a'))).toBe(false)
  })
  it('archivedAt and archivedBy survive the round trip', () => {
    const row = rowOf(docOf([lead('a', { archived: true, archivedAt: ARCHIVE.archivedAt, archivedBy: ARCHIVE.archivedBy })]), 'a')
    expect(row).toMatchObject({ archivedAt: ARCHIVE.archivedAt, archivedBy: ARCHIVE.archivedBy })
  })
  it('isArchived on a raw (unsanitised) row with boolean true is false: callers must go through the store', () => {
    expect(isArchived({ archived: true } as never)).toBe(false)
  })
})

describe('AC1: planChanges never deletes leads', () => {
  it('a lead removed from the doc produces no delete', () => {
    const before = docOf([lead('a'), lead('b')])
    expect(planChanges('leads', before, RECORD_STORES.leads.remove(before, 'b'), null).deletes).toEqual([])
  })
  it('removing every lead produces no delete', () => {
    const before = docOf([lead('a'), lead('b'), lead('c', { archived: true })])
    const after = ['a', 'b', 'c'].reduce((doc, id) => RECORD_STORES.leads.remove(doc, id), before)
    expect(planChanges('leads', before, after, null)).toEqual({ creates: [], updates: [], deletes: [] })
  })
  it('a removed archived lead produces no delete', () => {
    const before = docOf([lead('a', { archived: true })])
    expect(planChanges('leads', before, RECORD_STORES.leads.remove(before, 'a'), 'boss@example.com').deletes).toEqual([])
  })
  it('removal mixed with an edit keeps the edit and still no delete', () => {
    const before = docOf([lead('a'), lead('b')])
    const after = RECORD_STORES.leads.patch(RECORD_STORES.leads.remove(before, 'b'), 'a', { city: 'Y' })
    const plan = planChanges('leads', before, after, null)
    expect(plan.deletes).toEqual([])
    expect(plan.updates).toEqual([{ docId: 'a', fields: { city: 'Y' } }])
  })
  it('other modules still delete (the exemption is leads only)', () => {
    const deals = rowsToDoc('deals', [{ id: 'D1', data: { unit: 'V-1', unitId: 'v-1', customer: 'C', value: 1, exec: 'E', stage: 'Token Paid', project: 'Regal Park', created: '2026-01-01T00:00:00.000Z' } }])
    expect(planChanges('deals', deals, RECORD_STORES.deals.remove(deals, 'D1'), null).deletes).toEqual(['D1'])
  })
  it('writePlan for leads issues no batch.delete for a plan built by planChanges', async () => {
    const before = docOf([lead('a'), lead('b')])
    await writePlan('leads', planChanges('leads', before, RECORD_STORES.leads.remove(before, 'b'), null))
    expect(fs.batch.delete).not.toHaveBeenCalled()
  })
  it('writePlan refuses a hand-built leads delete (defence in depth)', async () => {
    await writePlan('leads', { creates: [], updates: [], deletes: ['a'] }).catch(() => undefined)
    expect(fs.batch.delete).not.toHaveBeenCalled()
  })
})

describe('archive and restore patches become boolean Firestore writes', () => {
  it('archive sends archived: true with archivedAt and archivedBy', () => {
    const before = docOf([lead('a')])
    const plan = planChanges('leads', before, RECORD_STORES.leads.patch(before, 'a', ARCHIVE), 'boss@example.com', 'boss@example.com')
    expect(plan.updates).toHaveLength(1)
    expect(plan.updates[0].fields).toMatchObject({ archived: true, archivedAt: ARCHIVE.archivedAt, archivedBy: ARCHIVE.archivedBy, updatedBy: 'boss@example.com' })
    expect(plan.deletes).toEqual([])
  })
  it('AC4: restore clears all three fields (archived false, timestamps blank)', () => {
    const before = docOf([lead('a', { archived: true, archivedAt: ARCHIVE.archivedAt, archivedBy: ARCHIVE.archivedBy })])
    const after = RECORD_STORES.leads.patch(before, 'a', RESTORE)
    const plan = planChanges('leads', before, after, null)
    expect(plan.updates[0].fields).toMatchObject({ archived: false, archivedAt: '', archivedBy: '' })
    expect(isArchived(rowOf(after, 'a'))).toBe(false)
  })
  it('restoring an archived lead that never had archivedAt/archivedBy still sends archived: false', () => {
    const before = docOf([lead('a', { archived: true })])
    const plan = planChanges('leads', before, RECORD_STORES.leads.patch(before, 'a', RESTORE), null)
    expect(plan.updates[0].fields.archived).toBe(false)
  })
  it('archiving an already archived lead (same values) writes nothing', () => {
    const before = docOf([lead('a', { archived: true, archivedAt: ARCHIVE.archivedAt, archivedBy: ARCHIVE.archivedBy })])
    expect(planChanges('leads', before, RECORD_STORES.leads.patch(before, 'a', ARCHIVE), null).updates).toEqual([])
  })
  it('an unrelated edit on an archived lead does not resend archived (rules would reject it for non-admin)', () => {
    const before = docOf([lead('a', { archived: true })])
    const plan = planChanges('leads', before, RECORD_STORES.leads.patch(before, 'a', { city: 'Y' }), null, 'exec@example.com')
    expect(plan.updates[0].fields).toEqual({ city: 'Y', updatedBy: 'exec@example.com' })
  })
  it('a new lead created with archived: 1 is written as a boolean, matching the server filter', () => {
    const before = docOf([])
    const plan = planChanges('leads', before, RECORD_STORES.leads.add(before, lead('n', ARCHIVE)), 'boss@example.com')
    expect(plan.creates).toHaveLength(1)
    expect(plan.creates[0].fields.archived).toBe(true)
  })
  it('a new lead without archived carries no archive keys (rules reject them for non-admin)', () => {
    const before = docOf([])
    const plan = planChanges('leads', before, RECORD_STORES.leads.add(before, lead('n')), 'exec@example.com')
    expect(Object.keys(plan.creates[0].fields)).not.toEqual(expect.arrayContaining(['archived']))
    expect(plan.creates[0].fields).not.toHaveProperty('archivedAt')
    expect(plan.creates[0].fields).not.toHaveProperty('archivedBy')
  })
})

describe('AC6: reassigning archived leads', () => {
  const person = { email: 'e2@x.com', name: 'E2' }
  it('single reassign of an archived lead updates exec/execEmail only and keeps it archived', () => {
    const before = docOf([lead('a', { archived: true })])
    const after = RECORD_STORES.leads.patch(before, 'a', assignChanges(person))
    const plan = planChanges('leads', before, after, null, 'boss@example.com')
    expect(plan.updates).toEqual([{ docId: 'a', fields: { exec: 'E2', execEmail: 'e2@x.com', updatedBy: 'boss@example.com' } }])
    expect(isArchived(rowOf(after, 'a'))).toBe(true)
  })
  it('bulk reassign over a mix of live and archived leads updates every row and no archive key', () => {
    const before = docOf([lead('a'), lead('b', { archived: true }), lead('c', { archived: true })])
    const after = ['a', 'b', 'c'].reduce((doc, id) => RECORD_STORES.leads.patch(doc, id, assignChanges(person)), before)
    const plan = planChanges('leads', before, after, null)
    expect(plan.updates.map(item => item.docId).sort()).toEqual(['a', 'b', 'c'])
    for (const item of plan.updates) expect(Object.keys(item.fields).sort()).toEqual(['exec', 'execEmail'])
    expect(rowsOf(after).filter(isArchived).map(row => row.id).sort()).toEqual(['b', 'c'])
  })
})
