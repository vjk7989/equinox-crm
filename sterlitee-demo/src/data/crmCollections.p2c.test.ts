import { beforeEach, describe, expect, it, vi } from 'vitest'

// OA2.10: the check-in write, and that a checked-in visit round-trips without resending the stamp.
const fs = vi.hoisted(() => ({
  collection: vi.fn(), getDoc: vi.fn(), onSnapshot: vi.fn(), query: vi.fn(), where: vi.fn(), runTransaction: vi.fn(), writeBatch: vi.fn(),
  doc: vi.fn((_db: unknown, name: string, id: string) => ({ path: `${name}/${id}` })),
  updateDoc: vi.fn(async () => undefined),
  serverTimestamp: vi.fn(() => 'SERVER_TS'),
}))
vi.mock('firebase/firestore', () => fs)
vi.mock('../firebase', () => ({ db: {} }))

const { checkInVisit, planChanges, rowsToDoc } = await import('./crmCollections')
const { RECORD_STORES } = await import('./records')

beforeEach(() => vi.clearAllMocks())

describe('checkInVisit', () => {
  it('stamps server time and the user, without location when none is given', async () => {
    await checkInVisit('V1', 'exec@x.com')
    expect(fs.updateDoc).toHaveBeenCalledWith({ path: 'crm_visits/V1' }, { checkedInAt: 'SERVER_TS', checkInBy: 'exec@x.com' })
    await checkInVisit('V1', 'exec@x.com', null)
    expect((fs.updateDoc.mock.calls[1] as unknown[])[1]).toEqual({ checkedInAt: 'SERVER_TS', checkInBy: 'exec@x.com' })
  })
  it('adds the location when given, including 0,0 and the range ends', async () => {
    await checkInVisit('V1', 'exec@x.com', { lat: 0, lng: 0 })
    expect((fs.updateDoc.mock.calls[0] as unknown[])[1]).toEqual({ checkedInAt: 'SERVER_TS', checkInBy: 'exec@x.com', checkInLat: 0, checkInLng: 0 })
    await checkInVisit('V1', 'exec@x.com', { lat: -90, lng: 180 })
    expect((fs.updateDoc.mock.calls[1] as unknown[])[1]).toMatchObject({ checkInLat: -90, checkInLng: 180 })
  })
  it('writes only the check-in fields (never status, created or anything else)', async () => {
    await checkInVisit('V1', 'exec@x.com', { lat: 1, lng: 2 })
    expect(Object.keys((fs.updateDoc.mock.calls[0] as unknown[])[1] as object).sort()).toEqual(['checkInBy', 'checkInLat', 'checkInLng', 'checkedInAt'])
  })
})

describe('checked-in visits in the store', () => {
  const visit = { lead: 'Asha', when: '2026-12-19T10:00:00.000Z', project: 'Regal Park', exec: 'E', status: 'Scheduled', execEmail: 'exec@x.com', created: '2026-12-01T00:00:00.000Z' }
  const stamped = { ...visit, checkedInAt: { toDate: () => new Date('2026-12-19T09:55:00Z') }, checkInBy: 'exec@x.com', checkInLat: 12.97, checkInLng: 77.59 }
  it('the Timestamp becomes an ISO string and the stamp fields survive', () => {
    const remote = rowsToDoc('visits', [{ id: 'V1', data: stamped }])
    expect(remote.added[0]).toMatchObject({ id: 'V1', checkedInAt: '2026-12-19T09:55:00.000Z', checkInBy: 'exec@x.com', checkInLat: 12.97, checkInLng: 77.59 })
  })
  it('a visit without a stamp has no checkedInAt (so the button can show)', () => {
    expect(rowsToDoc('visits', [{ id: 'V2', data: { ...visit, checkedInAt: null } }]).added[0].checkedInAt).toBeFalsy()
  })
  it('completing a checked-in visit sends only the changed fields, never the stamp', () => {
    const before = rowsToDoc('visits', [{ id: 'V1', data: stamped }])
    const after = RECORD_STORES.visits.patch(before, 'V1', { status: 'Completed' })
    const plan = planChanges('visits', before, after, 'exec@x.com')
    expect(plan.updates).toHaveLength(1)
    expect(Object.keys(plan.updates[0].fields)).toEqual(['status'])
  })
})
