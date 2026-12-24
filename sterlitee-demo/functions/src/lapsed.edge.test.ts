// The certificate certifyMilestone writes is the one the demand job and the overdue alerts read, whatever the ids look like.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from './phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('./phase4/testKit').createFake> }))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.current!.db, FieldValue: { arrayUnion: (...items: unknown[]) => items } }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => fake.current!.bucket }) }))
vi.mock('./hr/pdf', () => ({ renderLetter: async () => new Uint8Array([1, 2, 3]) }))
vi.mock('firebase-functions/v2/https', async () => ({ ...(await import('./phase4/testKit')).httpsMock(), onCall: (first: unknown, second?: unknown) => second ?? first }))
vi.mock('firebase-functions/v2/scheduler', async () => (await import('./phase4/testKit')).schedulerMock())
const { certifyMilestone, runDemandDaily } = await import('./demands')
const { runCollectionAlerts } = await import('./collectionAlerts')

const NOW = Date.parse('2026-12-20T05:00:00Z')
const put = (path: string, data: Record<string, unknown>) => void fake.current!.docs.set(path, data)
const under = (name: string) => [...fake.current!.docs.keys()].filter(path => path.startsWith(`${name}/`))
const certify = (projectId: unknown, rowKey: unknown) => (certifyMilestone as unknown as (request: unknown) => Promise<{ id: string; already: boolean }>)({ auth: authed('adm@x.com'), data: { projectId, rowKey } })
const row = (over: Record<string, unknown> = {}) => ({ bookingId: 'B1', customerId: 'C1', milestone: 'Slab', due: '2026-12-10', amount: 1000, paid: 0, status: 'Due', execEmail: 'exe@x.com', ...over })
const demanded = async () => { await runDemandDaily(fake.current!.db as never, NOW); return under('crm_demands').length }
const alerted = () => runCollectionAlerts(fake.current!.db as never, new Date(NOW))
const needsBySetting = (rowKey: string) => put('shared_documents/crm_settings', { doc: { bookings: { rowNeedsCertification: { [rowKey]: true } } } })

beforeEach(() => {
  fake.current = createFake()
  put('allowlist/adm@x.com', { role: 'admin' })
  put('crm_bookings/B1', { number: 'B-1', customerId: 'C1', status: 'confirmed' })
  put('crm_customers/C1', { applicants: [{ name: 'Ravi', email: 'r@x.com' }] })
})

const IDS: [string, string][] = [
  ['Regal Park', 'slab 1'], ['a_b', 'c_d'], ['50% off', '100% done'], ['%5F', '_'], ['रीगल पार्क', 'पहला स्लैब'], ['Ünit', '🏠'], [' padded ', ' slab '], ['a+b&c', "o'neil (x)*!"], ['p', 'k'.repeat(200)], ['AB', 'floor 1/2'],
]
describe('one certificate for the writer and both readers', () => {
  it.each(IDS)('project "%s", row key "%s": held back by both jobs until certified, then asked for by both', async (projectId, rowKey) => {
    put('crm_payments/P1', row({ projectId, rowKey, needsCertification: true }))
    expect([await demanded(), await alerted()]).toEqual([0, 0])
    const { id } = await certify(projectId, rowKey)
    expect(under('milestone_certs')).toEqual([`milestone_certs/${id}`])
    expect([await demanded(), await alerted()]).toEqual([1, 1])
  })

  it('keeps the stored form of the id', async () => {
    expect((await certify('Regal Park_2', '100% पहला')).id).toBe('Regal%20Park%5F2_100%25%20%E0%A4%AA%E0%A4%B9%E0%A4%B2%E0%A4%BE')
  })

  it('a certificate for a_b + c does not release a + b_c', async () => {
    put('crm_payments/P1', row({ projectId: 'a', rowKey: 'b_c', needsCertification: true }))
    await certify('a_b', 'c')
    expect([await demanded(), await alerted()]).toEqual([0, 0])
  })
})

describe('the admin setting for a key', () => {
  it.each([['80 letters', 'k'.repeat(80)], ['81 letters', 'k'.repeat(81)], ['non-Latin letters', 'पहला स्लैब_1'], ['spaces round it', ' slab ']])('%s: holds the row in both jobs until certified', async (_, rowKey) => {
    needsBySetting(rowKey)
    put('crm_payments/P1', row({ projectId: 'regal', rowKey }))
    expect([await demanded(), await alerted()]).toEqual([0, 0])
    await certify('regal', rowKey)
    expect([await demanded(), await alerted()]).toEqual([1, 1])
  })

  it('for another key, or a key every object has, holds nothing', async () => {
    needsBySetting('other')
    put('crm_payments/P1', row({ projectId: 'regal', rowKey: 'toString' }))
    expect([await demanded(), await alerted()]).toEqual([1, 1])
  })
})

describe('a damaged row that needs a certificate', () => {
  it.each([['no row key', { projectId: 'regal' }], ['a number for a key', { projectId: 'regal', rowKey: 7 }], ['an object for a project', { projectId: {}, rowKey: 'slab' }], ['null for a project', { projectId: null, rowKey: 'slab' }]])('%s: neither demanded nor called overdue', async (_, over) => {
    await certify('regal', 'slab')
    put('crm_payments/P1', row({ ...over, needsCertification: true }))
    expect([await demanded(), await alerted()]).toEqual([0, 0])
  })

  it('a key too long to encode costs nobody else their demand', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    put('crm_payments/BAD', row({ projectId: 'regal', rowKey: `${'k'.repeat(199)}🏠`, needsCertification: true }))
    put('crm_bookings/B2', { number: 'B-2', customerId: 'C1', status: 'confirmed' })
    put('crm_payments/P2', row({ bookingId: 'B2', projectId: 'regal' }))
    const result = await runDemandDaily(fake.current!.db as never, NOW).then(({ demands }) => demands, error => String(error))
    logged.mockRestore()
    expect(result).toBe(1)
  })
})
