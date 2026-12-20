import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const budgetsModule = await import('./budgets')
const { budgetSet, validPeriodKey } = budgetsModule
type Fn = (r: unknown) => Promise<any>
const call = (email: string, data: unknown) => (budgetSet as unknown as Fn)({ auth: { token: { email, email_verified: true } }, data })
const input = { projectId: 'regal', departmentId: 'Construction', headId: 'Materials', periodKey: '2026-27', amount: 50000 }
const ID = 'sterlitee-developers-llp_regal_Construction_Materials_2026-27'
const budgetDocs = () => [...fake.docs.keys()].filter(path => path.startsWith('crm_budgets/'))
const period = (value: string) => fake.docs.set('shared_documents/crm_settings', { doc: { finance: { budget: { period: value } } } })

beforeEach(() => {
  fake.reset()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/mgr@x.com', { role: 'manager' })
})

describe('amounts', () => {
  it('negative amounts are refused in every form and nothing is stored', async () => {
    for (const amount of [-1, -0.01, '-0.01', '-5', ' -5']) await expect(call('adm@x.com', { ...input, amount })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(budgetDocs()).toHaveLength(0)
  })
  it('zero is allowed and is stored as 0, not deleted', async () => {
    await expect(call('adm@x.com', { ...input, amount: 0 })).resolves.toEqual({ id: ID, amountPaise: 0 })
    expect(fake.docs.get(`crm_budgets/${ID}`)?.amountPaise).toBe(0)
  })
  it('setting an existing budget to zero keeps the document and appends a revision', async () => {
    await call('adm@x.com', input)
    await call('adm@x.com', { ...input, amount: '0' })
    expect(fake.docs.get(`crm_budgets/${ID}`)).toMatchObject({ amountPaise: 0, revisions: [{ toPaise: 5_000_000 }, { fromPaise: 5_000_000, toPaise: 0 }] })
  })
  it('the smallest positive amount and rupee strings work', async () => {
    await expect(call('adm@x.com', { ...input, amount: '0.01' })).resolves.toMatchObject({ amountPaise: 1 })
    await expect(call('adm@x.com', { ...input, amount: '₹1,00,000.50' })).resolves.toMatchObject({ amountPaise: 10_000_050 })
  })
  it('three decimals, text, NaN and missing amounts are refused', async () => {
    for (const amount of ['1.001', 'abc', Number.NaN, undefined, null, '']) await expect(call('adm@x.com', { ...input, amount })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('period key', () => {
  it('a key for a different period than the admin set is refused (default year)', async () => {
    for (const periodKey of ['2026-12', '2026-27-Q1', '2026-28', '2026', '26-27', '']) await expect(call('adm@x.com', { ...input, periodKey })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(budgetDocs()).toHaveLength(0)
  })
  it('month period refuses year and quarter keys', async () => {
    period('month')
    await expect(call('adm@x.com', { ...input, periodKey: '2026-27' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call('adm@x.com', { ...input, periodKey: '2026-27-Q1' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call('adm@x.com', { ...input, periodKey: '2026-00' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call('adm@x.com', { ...input, periodKey: '2026-12' })).resolves.toHaveProperty('id')
  })
  it('quarter period refuses a plain year and a bad quarter', async () => {
    period('quarter')
    for (const periodKey of ['2026-27', '2026-27-Q0', '2026-27-Q5', '2026-28-Q1']) await expect(call('adm@x.com', { ...input, periodKey })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call('adm@x.com', { ...input, periodKey: '2026-27-Q4' })).resolves.toHaveProperty('id')
  })
  it('validPeriodKey handles the century wrap and month edges', () => {
    expect(validPeriodKey('2099-00', 'year')).toBe(true)
    expect(validPeriodKey('2099-01', 'year')).toBe(false)
    expect(validPeriodKey('2026-01', 'month')).toBe(true)
    expect(validPeriodKey('2026-1', 'month')).toBe(false)
  })
})

describe('revisions only ever appended', () => {
  it('three changes give three revisions, earlier ones unchanged', async () => {
    await call('acc@x.com', input)
    const first = structuredClone(fake.docs.get(`crm_budgets/${ID}`)?.revisions[0])
    await call('adm@x.com', { ...input, amount: 60000, reason: 'scope' })
    const second = structuredClone(fake.docs.get(`crm_budgets/${ID}`)?.revisions[1])
    await call('acc@x.com', { ...input, amount: 55000 })
    const doc = fake.docs.get(`crm_budgets/${ID}`)!
    expect(doc.revisions).toHaveLength(3)
    expect(doc.revisions[0]).toEqual(first)
    expect(doc.revisions[1]).toEqual(second)
    expect(doc.revisions[2]).toMatchObject({ by: 'acc@x.com', fromPaise: 6_000_000, toPaise: 5_500_000 })
    expect(doc.revisions[2]).not.toHaveProperty('reason')
    expect(doc.createdBy).toBe('acc@x.com')
  })
  it('setting the same amount again still records a revision', async () => {
    await call('adm@x.com', input)
    await call('adm@x.com', input)
    expect(fake.docs.get(`crm_budgets/${ID}`)?.revisions).toHaveLength(2)
  })
  it('the request cannot supply its own revisions', async () => {
    await call('adm@x.com', input)
    await call('adm@x.com', { ...input, amount: 1, revisions: [] })
    expect(fake.docs.get(`crm_budgets/${ID}`)?.revisions).toHaveLength(2)
  })
  it('the same key from explicit entity and from project resolves to one document', async () => {
    await call('adm@x.com', input)
    await call('adm@x.com', { ...input, entityId: 'sterlitee-developers-llp', amount: 1 })
    expect(budgetDocs()).toEqual([`crm_budgets/${ID}`])
  })
})

describe('no delete path', () => {
  it('the module exports no delete or archive callable', () => {
    expect(Object.keys(budgetsModule).filter(name => /delete|remove|archive|purge/i.test(name))).toEqual([])
  })
  it('a delete-looking request is just a set and keeps the document', async () => {
    await call('adm@x.com', input)
    await expect(call('adm@x.com', { ...input, amount: 0, delete: true, archived: true })).resolves.toHaveProperty('id')
    expect(fake.docs.get(`crm_budgets/${ID}`)).toMatchObject({ archived: false, amountPaise: 0 })
  })
})

describe('roles', () => {
  it('setBudget role list governs; admin always allowed', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: { roles: { setBudget: ['manager'] } }, permissions: { financeRoles: ['accounts', 'manager'] } } }) // financeRoles gate: the role must be listed there too
    await expect(call('mgr@x.com', input)).resolves.toHaveProperty('id')
    await expect(call('acc@x.com', input)).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call('adm@x.com', input)).resolves.toHaveProperty('id')
  })
  it('an archived department or head is refused', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { lists: { departments: [{ id: 'Construction', label: 'Construction', active: false }] } } })
    await expect(call('adm@x.com', input)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})
