import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})
vi.mock('../crmApprovals', () => ({ submitServerApproval: async () => ({ id: 'A1', status: 'pending' }) }))

const { mktSpendSave, mktSpendArchive } = await import('./spend')
const { mktBudgetSet, mktReallocationRequest } = await import('./budgets')
const { registeredApproval } = await import('../approvalRegistry')

const call = (fn: unknown, email: string, data: unknown) => (fn as (request: unknown) => Promise<any>)({ auth: { token: { email, email_verified: true } }, data })
const spend = (data: object, email = 'adm@x.com') => call(mktSpendSave, email, { month: '2026-12', channelId: 'google', ...data })
const move = (id: string) => fake.db.runTransaction((tx: any) => registeredApproval('mkt-reallocation')!.approve(tx, fake.db, { subjectId: id } as never, 'adm@x.com', 'A1'))
const request = (paise: number) => call(mktReallocationRequest, 'adm@x.com', { month: '2026-12', fromChannelId: 'google', toChannelId: 'website', paise, reason: 'r' })

beforeEach(() => {
  fake.reset()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('crm_bills/B1', { status: 'open', taxablePaise: 700, projectId: 'Sterlitee Heights' })
})

describe('mktSpendSave', () => {
  it('refuses other roles and stale versions', async () => {
    await expect(spend({ paise: 1 }, 'exe@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    const { id } = await spend({ paise: 1 })
    await expect(spend({ id, version: 2, paise: 3 })).rejects.toMatchObject({ code: 'aborted' })
  })
  it('counts a bill once, and never beside typed spend of the same slot', async () => {
    const { id } = await spend({ billId: 'B1' })
    expect(fake.docs.get(`mkt_spend/${id}`)).toMatchObject({ paise: 700, projectId: 'Sterlitee Heights' })
    await expect(spend({ billId: 'B1', month: '2026-11' })).rejects.toMatchObject({ code: 'already-exists' })
    await expect(spend({ paise: 700, projectId: 'Sterlitee Heights' })).rejects.toMatchObject({ code: 'already-exists' })
    await call(mktSpendArchive, 'adm@x.com', { id, version: 1 })
    await expect(spend({ billId: 'B1', month: '2026-11' })).resolves.toBeDefined()
  })
})

describe('reallocation', () => {
  it('cannot take a channel below what it spent, even when two are decided together', async () => {
    await call(mktBudgetSet, 'adm@x.com', { month: '2026-12', channelId: 'google', paise: 1000 })
    await spend({ paise: 200 })
    await expect(request(801)).rejects.toMatchObject({ code: 'failed-precondition' })
    const [first, second] = [await request(500), await request(500)]
    const results = await Promise.allSettled([move(first.id), move(second.id)])
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    expect(fake.docs.get('mkt_budgets/2026-12_google')).toMatchObject({ paise: 500, spendRev: 1 })
    expect(fake.docs.get('mkt_budgets/2026-12_website')).toMatchObject({ paise: 500 })
  })
})
