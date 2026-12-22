import { beforeEach, describe, expect, it, vi } from 'vitest'

// J1.1 edges: who may call the desk callables, the admin toggles, and what may leave the server.
type Data = Record<string, unknown>
const fake = vi.hoisted(() => {
  const docs = new Map<string, Record<string, unknown>>()
  type Filter = [string, string, unknown]
  const query = (name: string, filters: Filter[] = [], order: [string, string] | null = null, cap = Infinity) => ({
    where: (field: string, op: string, value: unknown) => query(name, [...filters, [field, op, value]], order, cap),
    orderBy: (field: string, dir = 'asc') => query(name, filters, [field, dir], cap),
    limit: (n: number) => query(name, filters, order, n),
    get: async () => {
      let rows = [...docs.entries()].filter(([path, data]) => path.split('/').length === 2 && path.startsWith(`${name}/`) && filters.every(([f, op, v]) => {
        const x = data[f] as never
        return op === '==' ? x === v : op === '>=' ? x >= (v as never) : x <= (v as never)
      }))
      if (order) rows = rows.sort((a, b) => String(a[1][order[0]] ?? '').localeCompare(String(b[1][order[0]] ?? '')) * (order[1] === 'desc' ? -1 : 1))
      return { docs: rows.slice(0, cap).map(([path, data]) => ({ id: path.split('/').pop(), data: () => structuredClone(data) })) }
    },
  })
  const db = {
    doc: (path: string) => ({ get: async () => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }) }),
    collection: (name: string) => query(name),
  }
  return { docs, db }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (handler: (r: unknown) => Promise<unknown>) => handler }
})

const { greConfig, greLookup, greToday, greRecords } = await import('./greDesk')
type Callable = (r: unknown) => Promise<unknown>
const call = (fn: unknown, token: Data | null, data: unknown = {}) => (fn as Callable)({ auth: token ? { token } : undefined, data })
const tokenOf = (email: string, provider = 'custom', extra: Data = {}) => ({ email, email_verified: true, firebase: { sign_in_provider: provider }, ...extra })
const run = (fn: unknown, email: string, data: unknown = {}, provider = 'custom') => call(fn, tokenOf(email, provider), data)

const DESK = 'desk@x.com'
const PHONE = '9876543210'
const set = (path: string, data: Data) => fake.docs.set(path, data)
const settings = (gre: Data = {}, extra: Data = {}) => set('shared_documents/crm_settings', { doc: { gre, validation: { phoneLength: 10 }, ...extra } })
const perms = (permissions: Data) => settings({ permissions })
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
const istDaysAgo = (days: number) => new Date(Date.now() + 330 * 60000 - days * 86400000).toISOString().slice(0, 10)
const ALL_ON = { checkIn: true, todayList: true, returningSummary: true, cpMatch: true, photos: true, ownHistory: true, readLeads: true, readVisits: true }

beforeEach(() => {
  fake.docs.clear()
  set(`allowlist/${DESK}`, { role: 'gre-desk' })
  set('allowlist/desk2@x.com', { role: 'gre-desk' })
  for (const role of ['executive', 'manager', 'accounts', 'hr']) set(`allowlist/${role}@x.com`, { role })
  set('allowlist/norole@x.com', { name: 'No role' })
  set('allowlist/boss@x.com', { role: 'admin' })
  set('shared_documents/access', { doc: { users: [
    { email: 'host@x.com', name: 'Host', roleId: 'executive', status: 'Active' },
    { email: DESK, name: 'Desk', roleId: 'gre-desk', status: 'Active' },
  ] } })
  settings()
})

const CALLS: Array<[string, unknown, Data]> = [
  ['greConfig', greConfig, {}],
  ['greLookup', greLookup, { mobile: PHONE, category: 'direct' }],
  ['greToday', greToday, { scope: 'today' }],
  ['greRecords', greRecords, { kind: 'leads' }],
]

describe('requireDesk: who may call the desk callables', () => {
  for (const [name, fn, data] of CALLS) {
    it(`${name} refuses every non-desk, non-admin role`, async () => {
      perms(ALL_ON)
      for (const who of ['executive@x.com', 'manager@x.com', 'accounts@x.com', 'hr@x.com', 'norole@x.com', 'stranger@x.com'])
        await expect(run(fn, who, data)).rejects.toMatchObject({ code: 'permission-denied' })
    })
    it(`${name} refuses a desk account signed in with Google, password or no provider claim`, async () => {
      perms(ALL_ON)
      for (const provider of ['google.com', 'password', 'anonymous', ''])
        await expect(run(fn, DESK, data, provider)).rejects.toMatchObject({ code: 'permission-denied' })
      await expect(call(fn, { email: DESK, email_verified: true }, data)).rejects.toMatchObject({ code: 'permission-denied' })
    })
    it(`${name} refuses unauthenticated and unverified callers`, async () => {
      await expect(call(fn, null, data)).rejects.toMatchObject({ code: 'unauthenticated' })
      await expect(call(fn, tokenOf(DESK, 'custom', { email_verified: false }), data)).rejects.toMatchObject({ code: 'unauthenticated' })
      await expect(call(fn, { email_verified: true, firebase: { sign_in_provider: 'custom' } }, data)).rejects.toMatchObject({ code: 'unauthenticated' })
    })
  }
  it('admin (any provider) and the owner email may test the desk', async () => {
    await expect(run(greConfig, 'boss@x.com', {}, 'google.com')).resolves.toBeTruthy()
    await expect(run(greConfig, 'info@sterlitee.com', {}, 'google.com')).resolves.toBeTruthy()
  })
  it('a mixed-case desk email is normalised to the allowlist key', async () => {
    await expect(run(greConfig, '  Desk@X.com ')).resolves.toBeTruthy()
  })
})

describe('each admin toggle off denies its callable', () => {
  it('todayList off denies greToday today; ownHistory off denies mine', async () => {
    perms({ ...ALL_ON, todayList: false })
    await expect(run(greToday, DESK, { scope: 'today' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(greToday, DESK, { scope: 'mine' })).resolves.toEqual([])
    perms({ ...ALL_ON, ownHistory: false })
    await expect(run(greToday, DESK, { scope: 'mine' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(greToday, DESK, { scope: 'today' })).resolves.toEqual([])
  })
  it('readLeads off denies leads but not visits; readVisits off denies visits but not leads', async () => {
    perms({ ...ALL_ON, readLeads: false })
    await expect(run(greRecords, DESK, { kind: 'leads' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(greRecords, DESK, { kind: 'visits' })).resolves.toEqual([])
    perms({ ...ALL_ON, readVisits: false })
    await expect(run(greRecords, DESK, { kind: 'visits' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(greRecords, DESK, { kind: 'leads' })).resolves.toEqual([])
  })
  it('defaults: readLeads, readVisits and ownHistory are off with no gre settings at all', async () => {
    fake.docs.delete('shared_documents/crm_settings')
    await expect(run(greRecords, DESK, { kind: 'leads' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(greRecords, DESK, { kind: 'visits' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(greToday, DESK, { scope: 'mine' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(greToday, DESK, { scope: 'today' })).resolves.toEqual([])
  })
  it('a non-boolean toggle value does not switch a read on', async () => {
    perms({ readLeads: 'yes', readVisits: 1, ownHistory: 'true' })
    await expect(run(greRecords, DESK, { kind: 'leads' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(greRecords, DESK, { kind: 'visits' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(greToday, DESK, { scope: 'mine' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('returningSummary off nulls returning only; cpMatch off nulls registration only', async () => {
    set('gre_checkins/a', { mobile: PHONE, date: '2026-12-01', time: '10:00', category: 'direct', host: { name: 'Host' } })
    set('crm_leads/L1', { phoneKey: PHONE, cpName: 'Ravi', partner: 'Acme', created: '2026-11-01T00:00:00.000Z' })
    perms({ returningSummary: false, cpMatch: true })
    const a = await run(greLookup, DESK, { mobile: PHONE, category: 'direct' }) as Data
    expect(a.returning).toBeNull()
    expect(a.registration).toEqual({ cpName: 'Ravi', cpCompany: 'Acme', date: '2026-11-01' })
    perms({ returningSummary: true, cpMatch: false })
    const b = await run(greLookup, DESK, { mobile: PHONE, category: 'direct' }) as Data
    expect(b.registration).toBeNull()
    expect(b.returning).toMatchObject({ count: 1 })
  })
})

describe('greLookup: a summary, never lead data', () => {
  const RICH_LEAD = { name: 'Secret Name', phone: PHONE, phoneKey: PHONE, altPhone: '9123456780', email: 'lead@mail.com', budget: 45000000, budgetRange: '₹4 – 4.5 Cr', notes: 'private note', remarks: 'secret remark', exec: 'Owner', execEmail: 'owner@x.com', cpName: 'Ravi', cpPhone: '9000000001', partner: 'Acme', created: '2026-11-01T00:00:00.000Z' }

  it('returns exactly the allowed keys, with no phone, budget, email or note values', async () => {
    set('crm_leads/L1', RICH_LEAD)
    set('crm_visits/V1', { leadId: 'L1', when: '2026-11-05T10:00:00.000Z', status: 'Completed', exec: 'Owner', execEmail: 'owner@x.com', feedback: 'visit note' })
    const out = await run(greLookup, DESK, { mobile: PHONE, category: 'direct' }) as { returning: Data; registration: Data }
    expect(Object.keys(out).sort()).toEqual(['registration', 'returning'])
    expect(Object.keys(out.returning).sort()).toEqual(['attendedBy', 'category', 'count', 'lastDate'])
    expect(Object.keys(out.registration).sort()).toEqual(['cpCompany', 'cpName', 'date'])
    const json = JSON.stringify(out)
    for (const leak of [PHONE, '9123456780', '9000000001', 'lead@mail.com', 'owner@x.com', '45000000', '4.5 Cr', 'private note', 'secret remark', 'visit note', 'Secret Name'])
      expect(json).not.toContain(leak)
  })
  it('never includes the host email or the mobile of a check-in', async () => {
    set('gre_checkins/a', { mobile: PHONE, date: '2026-12-01', time: '10:00', category: 'direct', host: { name: 'Host', email: 'host@x.com' }, budget: '₹6 Cr +', remarks: 'desk remark' })
    const json = JSON.stringify(await run(greLookup, DESK, { mobile: PHONE, category: 'direct' }))
    for (const leak of ['host@x.com', PHONE, '6 Cr', 'desk remark']) expect(json).not.toContain(leak)
  })
  it('does not count other visitors or other leads', async () => {
    set('gre_checkins/mine', { mobile: PHONE, date: '2026-12-01', time: '10:00', category: 'direct', host: { name: 'Host' } })
    set('gre_checkins/other', { mobile: '9000000000', date: '2026-12-10', time: '11:00', category: 'cpCustomer', host: { name: 'Other Host' } })
    set('crm_leads/OTHER', { phoneKey: '9000000000', cpName: 'Someone', partner: 'Elsewhere', name: 'Other Lead' })
    const out = await run(greLookup, DESK, { mobile: PHONE, category: 'direct' })
    expect(out).toEqual({ returning: { count: 1, lastDate: '2026-12-01', attendedBy: 'Host', category: 'direct' }, registration: null })
    expect(JSON.stringify(out)).not.toMatch(/Other|Someone|Elsewhere/)
  })
  it('an archived lead (archived true or 1) is ignored: no registration and no visit-based summary', async () => {
    set('crm_leads/A1', { ...RICH_LEAD, archived: true })
    set('crm_leads/A2', { ...RICH_LEAD, archived: 1 })
    set('crm_visits/V1', { leadId: 'A1', when: '2026-11-05T10:00:00.000Z', status: 'Completed', exec: 'Owner' })
    set('crm_visits/V2', { leadId: 'A2', when: '2026-11-06T10:00:00.000Z', status: 'Completed', exec: 'Owner' })
    expect(await run(greLookup, DESK, { mobile: PHONE, category: 'direct' })).toEqual({ returning: null, registration: null })
  })
  it('with an archived and a live lead on the same phone, only the live one counts', async () => {
    set('crm_leads/A1', { phoneKey: PHONE, cpName: 'Old CP', partner: 'Old Co', archived: true })
    set('crm_leads/L2', { phoneKey: PHONE, cpName: 'New CP', partner: 'New Co', created: '2026-12-02T00:00:00.000Z' })
    expect((await run(greLookup, DESK, { mobile: PHONE, category: 'cpCustomer' }) as Data).registration).toEqual({ cpName: 'New CP', cpCompany: 'New Co', date: '2026-12-02' })
  })
  it('falls back to done visits of a live lead, counting only done ones', async () => {
    set('crm_leads/L1', { phoneKey: PHONE, name: 'X' })
    set('crm_visits/V1', { leadId: 'L1', when: '2026-11-05T10:00:00.000Z', status: 'Completed', exec: 'Owner' })
    set('crm_visits/V2', { leadId: 'L1', when: '2026-11-20T10:00:00.000Z', status: 'Scheduled', exec: 'Later' })
    expect(await run(greLookup, DESK, { mobile: PHONE, category: 'direct' })).toEqual({ returning: { count: 1, lastDate: '2026-11-05', attendedBy: 'Owner', category: '' }, registration: null })
  })
  it('wrong-length mobiles are refused on both sides of the limit; formatting characters are stripped', async () => {
    for (const mobile of ['987654321', '98765432101', '', '   ', 'abcdefghij', '+91'])
      await expect(run(greLookup, DESK, { mobile, category: 'direct' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run(greLookup, DESK, { mobile: '(987) 654-3210', category: 'direct' })).resolves.toEqual({ returning: null, registration: null })
  })
  it('a non-string mobile, missing data or null data is refused, not crashed', async () => {
    await expect(run(greLookup, DESK, { mobile: 9876543210, category: 'direct' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run(greLookup, DESK, { category: 'direct' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run(greLookup, DESK, null)).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run(greLookup, DESK, [PHONE, 'direct'])).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('follows the admin phone length (12 digits)', async () => {
    settings({}, { validation: { phoneLength: 12 } })
    await expect(run(greLookup, DESK, { mobile: PHONE, category: 'direct' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run(greLookup, DESK, { mobile: '91' + PHONE, category: 'direct' })).resolves.toEqual({ returning: null, registration: null })
  })
  it('an out-of-range phone length falls back to 10', async () => {
    settings({}, { validation: { phoneLength: 99 } })
    await expect(run(greLookup, DESK, { mobile: PHONE, category: 'direct' })).resolves.toBeTruthy()
  })
})

describe('greToday and greRecords return only fixed safe columns', () => {
  it('greToday rows carry only entryId, slNo, time, date, category, name and hostName', async () => {
    set('gre_checkins/a', { entryId: 'a', slNo: 3, date: istToday(), time: '10:00', category: 'direct', name: 'Asha', mobile: PHONE, email: 'asha@mail.com', budget: '₹6 Cr +', remarks: 'secret', host: { name: 'Host', email: 'host@x.com' }, execEmail: 'host@x.com', deskEmail: DESK })
    const rows = await run(greToday, DESK, { scope: 'today' }) as Data[]
    expect(rows).toHaveLength(1)
    expect(Object.keys(rows[0]).sort()).toEqual(['category', 'date', 'entryId', 'hostName', 'name', 'slNo', 'time'])
    expect(JSON.stringify(rows)).not.toMatch(/9876543210|asha@mail|6 Cr|secret|host@x\.com/)
  })
  it("today is the IST day only; 'mine' is this desk only and 30 days back", async () => {
    perms({ ownHistory: true })
    set('gre_checkins/t', { entryId: 't', date: istToday(), time: '09:00', deskEmail: 'desk2@x.com', host: {} })
    set('gre_checkins/y', { entryId: 'y', date: istDaysAgo(1), time: '23:59', deskEmail: DESK, host: {} })
    set('gre_checkins/old', { entryId: 'old', date: istDaysAgo(31), time: '10:00', deskEmail: DESK, host: {} })
    set('gre_checkins/edge', { entryId: 'edge', date: istDaysAgo(30), time: '10:00', deskEmail: DESK, host: {} })
    expect((await run(greToday, DESK, { scope: 'today' }) as Data[]).map(row => row.entryId)).toEqual(['t'])
    expect((await run(greToday, DESK, { scope: 'mine' }) as Data[]).map(row => row.entryId)).toEqual(['y', 'edge'])
  })
  it('greToday refuses a missing or unknown scope', async () => {
    for (const data of [{}, null, { scope: 'all' }, { scope: 'TODAY' }])
      await expect(run(greToday, DESK, data)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('greRecords leads: exactly name, phone, status, exec, created; non-archived; at most 200', async () => {
    perms({ readLeads: true })
    for (let i = 0; i < 205; i++) set(`crm_leads/L${i}`, { name: `Lead ${i}`, phone: '9', status: 's', exec: 'E', created: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(), budget: 5e7, email: 'x@mail.com', notes: 'n', execEmail: 'e@x.com' })
    set('crm_leads/ZZ', { name: 'Gone', archived: true, created: '2027-01-01T00:00:00.000Z' })
    const rows = await run(greRecords, DESK, { kind: 'leads' }) as Data[]
    expect(rows).toHaveLength(200)
    expect(rows.some(row => row.name === 'Gone')).toBe(false)
    expect(rows[0].name).toBe('Lead 204')
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(['created', 'exec', 'name', 'phone', 'status'])
    expect(JSON.stringify(rows)).not.toMatch(/x@mail|e@x\.com|50000000/)
  })
  it('greRecords visits: exactly when, lead, exec, status, within ±7 days', async () => {
    perms({ readVisits: true })
    const day = 86400000
    set('crm_visits/in', { when: new Date(Date.now() + day).toISOString(), lead: 'A', exec: 'E', status: 'Scheduled', execEmail: 'e@x.com', feedback: 'secret', leadId: 'L1' })
    set('crm_visits/past', { when: new Date(Date.now() - 8 * day).toISOString(), lead: 'B' })
    set('crm_visits/future', { when: new Date(Date.now() + 8 * day).toISOString(), lead: 'C' })
    const rows = await run(greRecords, DESK, { kind: 'visits' }) as Data[]
    expect(rows.map(row => row.lead)).toEqual(['A'])
    expect(Object.keys(rows[0]).sort()).toEqual(['exec', 'lead', 'status', 'when'])
  })
  it('greRecords refuses a missing kind', async () => {
    perms(ALL_ON)
    for (const data of [{}, null, { kind: 'LEADS' }]) await expect(run(greRecords, DESK, data)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('greConfig', () => {
  it('never lists a desk account as a host, even if the admin names the desk role as a host role', async () => {
    settings({ hostRoles: ['gre-desk', 'executive'] })
    const out = await run(greConfig, DESK) as { hosts: Data[] }
    expect(out.hosts).toEqual([{ email: 'host@x.com', name: 'Host' }])
  })
  it('carries only desk configuration, no lead or user data', async () => {
    set('crm_leads/L1', { name: 'Secret Lead', phone: PHONE })
    const out = await run(greConfig, DESK) as Data
    expect(Object.keys(out).sort()).toEqual(['categories', 'fields', 'hosts', 'idleSeconds', 'maskPhones', 'options', 'permissions', 'phoneLength', 'security', 'texts', 'waOptIn'])
    expect(JSON.stringify(out)).not.toMatch(/Secret Lead|9876543210|desk@x\.com/)
  })
})
