import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './mktFirestore.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./mktFirestore.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { mktSpendSave, mktSpendArchive, mktBudgetSet, mktReallocationRequest } = await import('./exports')
const { crmApprovalDecide, crmApprovalSubmit } = await import('../crmApprovals')
const { ADMIN, MARKETER, PROJECT, call, rowsOf } = fake

const MONTH = '2026-12'
const setBudget = (channelId: string, paise: unknown, extra: object = {}) => call(mktBudgetSet, ADMIN, { month: MONTH, channelId, paise, ...extra })
const spend = (paise: number, channelId = 'google') => call(mktSpendSave, ADMIN, { month: MONTH, channelId, paise })
const request = (paise: unknown, extra: object = {}, email = MARKETER) => call(mktReallocationRequest, email, { month: MONTH, fromChannelId: 'google', toChannelId: 'website', paise, reason: 'r', ...extra })
const decide = (id: string, decision = 'approve', email = ADMIN, extra: object = {}) => call(crmApprovalDecide, email, { id, decision, ...extra })
const budget = (channelId: string) => fake.docs.get(`mkt_budgets/${MONTH}_${channelId}`)
const total = () => rowsOf('mkt_budgets').reduce((sum, row) => sum + row.paise, 0)
const refusedWithoutWrite = async (run: () => Promise<unknown>, code: string) => {
  const before = fake.frozen()
  await expect(run()).rejects.toMatchObject({ code })
  expect(fake.frozen()).toBe(before)
}

beforeEach(async () => {
  fake.reset()
  await setBudget('google', 1000)
})

describe('mktBudgetSet', () => {
  it.each([[-1], [1.5], [NaN], ['5'], [1e21], [undefined]])('refuses %s', async paise => {
    await refusedWithoutWrite(() => setBudget('website', paise), 'invalid-argument')
  })
  it('checks the version, the month and the channel, and keeps every revision', async () => {
    await refusedWithoutWrite(() => setBudget('google', 5), 'aborted')
    await refusedWithoutWrite(() => setBudget('nope', 5), 'invalid-argument')
    await refusedWithoutWrite(() => setBudget('website', 5, { month: '2026-13' }), 'invalid-argument')
    await setBudget('google', 5, { version: 1, reason: 'cut', revisions: [], by: 'evil' })
    expect(budget('google')).toMatchObject({ paise: 5, version: 2 })
    expect(budget('google')?.revisions).toMatchObject([{ fromPaise: null, toPaise: 1000, by: ADMIN }, { fromPaise: 1000, toPaise: 5, by: ADMIN, reason: 'cut' }])
  })
  it('lets one of two first saves win', async () => {
    const results = await Promise.allSettled([setBudget('website', 1), setBudget('website', 2)])
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1)
  })
})

describe('reallocation request', () => {
  it.each([[0], [-5], [0.5], ['5'], [NaN], [null]])('refuses %s paise', async paise => {
    await refusedWithoutWrite(() => request(paise), 'invalid-argument')
  })
  it('refuses the same channel, unknown or retired channels, no reason and no budget', async () => {
    await refusedWithoutWrite(() => request(1, { toChannelId: 'google' }), 'invalid-argument')
    await refusedWithoutWrite(() => request(1, { toChannelId: 'nope' }), 'invalid-argument')
    await refusedWithoutWrite(() => request(1, { fromChannelId: 'nope' }), 'invalid-argument')
    await refusedWithoutWrite(() => request(1, { reason: ' ' }), 'invalid-argument')
    await refusedWithoutWrite(() => request(1, { fromChannelId: 'offline' }), 'failed-precondition')
    await refusedWithoutWrite(() => request(1, { month: '2026-11' }), 'failed-precondition')
    fake.settings({ marketing: { channels: [{ id: 'google' }, { id: 'website', active: false }] } })
    await refusedWithoutWrite(() => request(1, {}, ADMIN), 'invalid-argument')
  })
  it('allows exactly what is left and refuses one paisa more', async () => {
    await spend(300)
    await refusedWithoutWrite(() => request(701), 'failed-precondition')
    await expect(request(700)).resolves.toBeDefined()
  })
  it('moves nothing before approval, and cannot be raised or reduced through the general approvals calls', async () => {
    const { id, approvalId } = await request(400)
    expect(budget('google')?.paise).toBe(1000)
    expect(budget('website')).toBeUndefined()
    await refusedWithoutWrite(() => call(crmApprovalSubmit, ADMIN, { type: 'mkt-reallocation', subjectId: id, amount: 1 }), 'permission-denied')
    await refusedWithoutWrite(() => decide(approvalId, 'reduce', ADMIN, { amount: 1 }), 'invalid-argument')
    await refusedWithoutWrite(() => decide(approvalId, 'approve', MARKETER), 'failed-precondition')
  })
})

describe('reallocation approval', () => {
  it('moves the money, keeps the total and records both sides', async () => {
    await setBudget('website', 50)
    const { id, approvalId } = await request(400)
    await decide(approvalId)
    expect([budget('google')?.paise, budget('website')?.paise, total()]).toEqual([600, 450, 1050])
    expect(budget('google')?.revisions.at(-1)).toMatchObject({ fromPaise: 1000, toPaise: 600, reallocationId: id, by: ADMIN })
    expect(budget('website')?.revisions.at(-1)).toMatchObject({ fromPaise: 50, toPaise: 450, reallocationId: id })
    expect(fake.docs.get(`mkt_reallocations/${id}`)).toMatchObject({ status: 'approved', requestedBy: MARKETER, decidedBy: ADMIN })
  })
  it('opens a budget for a channel that had none, with the same total', async () => {
    await decide((await request(400)).approvalId)
    expect([budget('website')?.paise, total()]).toEqual([400, 1000])
  })
  it('moves once when approved twice, one after the other or together', async () => {
    const first = await request(100)
    await decide(first.approvalId)
    await refusedWithoutWrite(() => decide(first.approvalId), 'failed-precondition')
    const second = await request(100)
    const results = await Promise.allSettled([decide(second.approvalId), decide(second.approvalId)])
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect([budget('google')?.paise, total()]).toEqual([800, 1000])
  })
  it('lets one of two requests through when both cannot fit', async () => {
    const [first, second] = await Promise.all([request(600), request(600, { toChannelId: 'offline' })])
    const results = await Promise.allSettled([decide(first.approvalId), decide(second.approvalId)])
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect([budget('google')?.paise, total()]).toEqual([400, 1000])
  })
  it('refuses when spend was added after the request', async () => {
    const { id, approvalId } = await request(700)
    await spend(301)
    await refusedWithoutWrite(() => decide(approvalId), 'failed-precondition')
    expect(fake.docs.get(`mkt_reallocations/${id}`)?.status).toBe('pending')
  })
  it('refuses when spend lands while the approval commits', async () => {
    const { approvalId } = await request(700)
    fake.hooks.beforeCommit = () => fake.docs.set('mkt_spend/late', { month: MONTH, channelId: 'google', projectId: '', agencyId: '', billId: '', paise: 301, version: 1, archived: false })
    await expect(decide(approvalId)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(budget('google')?.paise).toBe(1000)
  })
  it('refuses when the budget was cut after the request', async () => {
    const { approvalId } = await request(700)
    await setBudget('google', 699, { version: 1 })
    await refusedWithoutWrite(() => decide(approvalId), 'failed-precondition')
  })
  it('does not count archived spend or a cancelled bill', async () => {
    const { id } = await spend(600)
    fake.docs.set('crm_bills/B1', { status: 'open', taxablePaise: 400, projectId: PROJECT })
    await call(mktSpendSave, ADMIN, { month: MONTH, channelId: 'google', billId: 'B1' })
    await refusedWithoutWrite(() => request(1), 'failed-precondition')
    await call(mktSpendArchive, ADMIN, { id, version: 1 })
    fake.docs.get('crm_bills/B1')!.status = 'cancelled'
    await decide((await request(1000)).approvalId)
    expect(budget('google')?.paise).toBe(0)
  })
  it('counts synced Meta spend, not typed, on the synced channel, also when it syncs after the request', async () => {
    await setBudget('meta', 1000)
    await spend(900, 'meta')
    fake.docs.set('meta_ad_stats/a', { date: '2026-12-31', spend: 2 })
    fake.docs.set('meta_ad_stats/b', { date: '2027-01-01', spend: 50 })
    await refusedWithoutWrite(() => request(801, { fromChannelId: 'meta' }), 'failed-precondition')
    const { approvalId } = await request(800, { fromChannelId: 'meta' })
    fake.docs.set('meta_ad_stats/c', { date: '2026-12-01', spend: 0.01 })
    await refusedWithoutWrite(() => decide(approvalId), 'failed-precondition')
  })
  it('changes no budget on rejection', async () => {
    const { id, approvalId } = await request(400)
    await decide(approvalId, 'reject')
    expect(fake.docs.get(`mkt_reallocations/${id}`)?.status).toBe('rejected')
    expect([budget('google')?.paise, budget('website')]).toEqual([1000, undefined])
    await refusedWithoutWrite(() => decide(approvalId), 'failed-precondition')
  })
})
