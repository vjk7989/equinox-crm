import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { budgetSet, validPeriodKey } = await import('./budgets')
type Fn = (r: unknown) => Promise<any>
const call = (email: string, data: unknown) => (budgetSet as unknown as Fn)({ auth: { token: { email, email_verified: true } }, data })
const input = { projectId: 'regal', departmentId: 'Construction', headId: 'Materials', periodKey: '2026-27', amount: 50000 }
const ID = 'sterlitee-developers-llp_regal_Construction_Materials_2026-27'

beforeEach(() => {
  fake.reset()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
})

describe('validPeriodKey', () => {
  it('matches the admin period', () => {
    expect(validPeriodKey('2026-27', 'year')).toBe(true)
    expect(validPeriodKey('2026-28', 'year')).toBe(false)
    expect(validPeriodKey('2026-27-Q3', 'quarter')).toBe(true)
    expect(validPeriodKey('2026-27', 'quarter')).toBe(false)
    expect(validPeriodKey('2026-12', 'month')).toBe(true)
    expect(validPeriodKey('2026-13', 'month')).toBe(false)
  })
})

describe('budgetSet', () => {
  it('creates one deterministic document with a first revision', async () => {
    const out = await call('acc@x.com', input)
    expect(out.id).toBe(ID)
    expect(fake.docs.get(`crm_budgets/${ID}`)).toMatchObject({ amountPaise: 5_000_000, periodKey: '2026-27', archived: false, revisions: [{ by: 'acc@x.com', fromPaise: null, toPaise: 5_000_000 }] })
  })
  it('a change appends a revision and keeps the same document', async () => {
    await call('acc@x.com', input)
    await call('adm@x.com', { ...input, amount: 60000, reason: 'scope up' })
    const doc = fake.docs.get(`crm_budgets/${ID}`)
    expect(doc?.amountPaise).toBe(6_000_000)
    expect(doc?.revisions).toHaveLength(2)
    expect(doc?.revisions[1]).toMatchObject({ fromPaise: 5_000_000, toPaise: 6_000_000, reason: 'scope up' })
    expect([...fake.docs.keys()].filter(path => path.startsWith('crm_budgets/'))).toHaveLength(1)
  })
  it('allows zero, refuses negatives, bad periods, unknown lists and other roles', async () => {
    await expect(call('adm@x.com', { ...input, amount: 0 })).resolves.toHaveProperty('id')
    await expect(call('adm@x.com', { ...input, amount: -5 })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call('adm@x.com', { ...input, periodKey: '2026-12' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call('adm@x.com', { ...input, headId: 'Nope' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call('adm@x.com', { ...input, projectId: '' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call('exe@x.com', input)).rejects.toMatchObject({ code: 'permission-denied' })
  })
})
