// R10: the live 09:15 job also sends construction delay alerts. Neither part may stop, repeat or starve the other.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFake } from '../phase4/testKit'

const host = vi.hoisted(() => ({ db: null as unknown, options: null as null | { timeoutSeconds: number; schedule: string } }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => host.db }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (options: never, handler: unknown) => { host.options = options; return handler } }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})

const { partnerExpiryDaily } = await import('./partnerExpiry')
const job = partnerExpiryDaily as unknown as () => Promise<void>

type Row = Record<string, any>
let fake: ReturnType<typeof createFake>
// Milliseconds per trip to the server, and paths that fail.
let trip = 0
let broken: (path: string) => boolean = () => false
const go = async (path: string) => {
  if (trip) await new Promise(resolve => setTimeout(resolve, trip))
  if (broken(path)) throw Object.assign(new Error(`unavailable ${path}`), { code: 14 })
}
const slowRef = (ref: any): any => ({ ...ref, get: async () => { await go(ref.path); return ref.get() }, create: async (data: Row) => { await go(ref.path); return ref.create(data) } })
const slowQuery = (query: any): any => ({ ...query, where: (...args: unknown[]) => slowQuery(query.where(...args)), get: async () => { await go(query.name); return query.get() } })
const wrap = () => ({
  ...fake.db,
  doc: (path: string) => slowRef(fake.db.doc(path)),
  collection: (name: string) => ({ ...slowQuery(fake.db.collection(name)), doc: (id?: string) => slowRef(fake.db.collection(name).doc(id)) }),
  runTransaction: async (work: (tx: any) => Promise<unknown>) => {
    const writes: (() => void)[] = []
    const result = await work({
      get: async (target: any) => { await go(target.path ?? target.name); return target.get() },
      set: (ref: any, data: Row) => { writes.push(() => { fake.docs.set(ref.path, data) }) },
    })
    // The commit.
    await go('commit')
    writes.forEach(write => write())
    return result
  },
})
const put = (path: string, data: Row) => void fake.docs.set(path, data)
const told = (kind: string) => [...fake.docs].filter(([path, row]) => path.startsWith('notifications/') && row.kind === kind).map(([, row]) => row as Row)
const late = (id: string) => ({ id, name: `Work ${id}`, plannedStart: '2026-12-01', plannedEnd: '2026-12-05', actualStart: '', actualEnd: '', progress: 0, dependsOn: [], contractorId: '', cancelled: false })
const site = (unit: string, count = 1) => put(`con_schedules/u-${unit}`, { projectId: 'Park', unitId: unit, activities: Array.from({ length: count }, (_, index) => late(`a${index}`)), rev: 1, history: [] })
const partner = (id: string) => put(`crm_partners/${id}`, { status: 'active', name: `Agency ${id}`, reraNumber: 'R1', reraExpiry: '2026-12-25', agreementExpiry: '2026-12-25', kyc: [] })

beforeEach(() => {
  vi.useFakeTimers({ loopLimit: 1_000_000 })
  vi.setSystemTime(new Date('2026-12-22T03:45:00Z'))
  fake = createFake()
  trip = 0
  broken = () => false
  host.db = wrap()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  put('allowlist/adm@x.com', { role: 'admin' })
  put('shared_documents/access', { doc: { users: [{ email: 'adm@x.com', roleId: 'admin', status: 'Active', name: 'Adm' }] } })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('the 09:15 job', () => {
  it('still has 300 seconds and its time', () => {
    expect(host.options).toMatchObject({ schedule: '15 9 * * *', timeZone: 'Asia/Kolkata', timeoutSeconds: 300, retryCount: 0 })
  })
  it('tells about partners and sites, and running again the same day tells nobody twice', async () => {
    partner('p1')
    site('V1')
    await job()
    const [first, second] = [told('partner_expiry').length, told('construction_delay').length]
    expect(first).toBeGreaterThan(0)
    expect(second).toBe(1)
    await job()
    expect([told('partner_expiry').length, told('construction_delay').length]).toEqual([first, second])
  })
  it('without construction settings or plans, construction writes nothing and partners are as before', async () => {
    partner('p1')
    await job()
    expect(told('partner_expiry').length).toBeGreaterThan(0)
    expect([...fake.docs.keys()].filter(path => path.startsWith('con_'))).toEqual([])
    expect(told('construction_delay')).toEqual([])
  })
  it.each(['con_settings/main', 'con_schedules', 'hr_employees', 'commit', 'crm_units/V1'])('construction failing at %s does not stop or fail the partner alerts', async where => {
    partner('p1')
    site('V1')
    broken = path => path === where
    await expect(job()).resolves.toBeUndefined()
    expect(told('partner_expiry').length).toBeGreaterThan(0)
  })
  it.each([
    ['the partner list', (path: string) => path === 'crm_partners'],
    ['the admin list', (path: string) => path === 'allowlist'],
    ['one partner notice', (path: string) => path.startsWith('notifications/')],
  ])('partner alerts failing at %s do not stop the construction alerts', async (_name, where) => {
    partner('p1')
    site('V1')
    broken = where
    await job().catch(() => undefined)
    expect(told('construction_delay')).toHaveLength(1)
  })
  it('a site that failed is told the next day, and the others are not told again', async () => {
    site('V1')
    site('V2')
    broken = path => path === 'crm_units/V2'
    await job()
    expect(told('construction_delay')).toHaveLength(1)
    broken = () => false
    vi.setSystemTime(new Date('2026-12-23T03:45:00Z'))
    await job()
    expect(told('construction_delay').map(row => row.title.slice(0, 26)).sort()).toEqual(['Delay at Park, Villa V1: W', 'Delay at Park, Villa V2: W'])
  })
  it('stays inside 300 s with 1000 late villas and 100 partners, at 50 ms a trip', async () => {
    for (let index = 0; index < 1000; index += 1) site(`V${index}`, 20)
    for (let index = 0; index < 100; index += 1) partner(`p${index}`)
    trip = 50
    for (const day of ['2026-12-22', '2026-12-23']) {
      vi.setSystemTime(new Date(`${day}T03:45:00Z`))
      const start = Date.now()
      const work = job()
      await vi.runAllTimersAsync()
      await work
      expect(Date.now() - start).toBeLessThan(300_000)
    }
    expect(told('construction_delay')).toHaveLength(1000)
  }, 60_000)
})
