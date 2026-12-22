import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './mktFirestore.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./mktFirestore.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { mktCampaignSave, mktCampaignArchive, mktSpendSave, mktSpendArchive, mktBudgetSet, mktReallocationRequest, mktReport } = await import('./exports')
const { ADMIN, MARKETER, call } = fake

const MONTH = '2026-12'
const ALL: [string, unknown, object][] = [
  ['mktCampaignSave', mktCampaignSave, { name: 'C', channelId: 'google' }],
  ['mktCampaignArchive', mktCampaignArchive, { id: 'C1', version: 1 }],
  ['mktSpendSave', mktSpendSave, { month: MONTH, channelId: 'google', paise: 5 }],
  ['mktSpendArchive', mktSpendArchive, { id: 'S1', version: 1 }],
  ['mktBudgetSet', mktBudgetSet, { month: MONTH, channelId: 'offline', paise: 5 }],
  ['mktReallocationRequest', mktReallocationRequest, { month: MONTH, fromChannelId: 'google', toChannelId: 'website', paise: 5, reason: 'r' }],
  ['mktReport', mktReport, { from: MONTH, to: MONTH }],
]
const REFUSED: [string, string, object][] = [
  ['a role that is not listed', 'exe@x.com', {}],
  ['HR', 'hr@x.com', {}],
  ['an empty role', 'none@x.com', {}],
  ['someone not invited', 'out@x.com', {}],
  ['an unverified email', ADMIN, { email_verified: false }],
  ['a blocked Google token of an admin', ADMIN, { passwordOnly: true, firebase: { sign_in_provider: 'google.com' } }],
  ['a portal buyer with an admin email', ADMIN, { portalCustomerId: 'c1' }],
  ['a partner login with an admin email', ADMIN, { portalPartnerId: 'p1' }],
  ['a partner login with the owner email', 'info@sterlitee.com', { portalPartnerId: 'p1' }],
  ['a desk account, even when its role is listed', 'desk@x.com', { firebase: { sign_in_provider: 'custom' } }],
]

beforeEach(() => {
  fake.reset()
  fake.docs.set('mkt_campaigns/C1', { name: 'C', channelId: 'google', projectId: '', agencyId: '', version: 1, archived: false })
  fake.docs.set('mkt_spend/S1', { month: MONTH, channelId: 'website', projectId: '', agencyId: '', campaignId: '', billId: '', paise: 1, version: 1, archived: false })
  fake.docs.set(`mkt_budgets/${MONTH}_google`, { month: MONTH, channelId: 'google', paise: 100, version: 1, spendRev: 0, revisions: [] })
})

describe.each(ALL)('%s access', (name, fn, data) => {
  it.each(REFUSED)('refuses %s and writes nothing', async (_, email, token) => {
    const before = fake.frozen()
    await expect(call(fn, email, data, token)).rejects.toMatchObject({ code: expect.stringMatching(/^(permission-denied|unauthenticated)$/) })
    expect(fake.frozen()).toBe(before)
  })
  it('refuses a call without sign-in', async () => {
    await expect((fn as (request: unknown) => Promise<unknown>)({ data })).rejects.toMatchObject({ code: 'unauthenticated' })
  })
  it('lets only the admin in when no marketing role is set, or the list is junk', async () => {
    for (const permissions of [undefined, {}, { marketingRoles: [] }, { marketingRoles: 'marketing' }, { marketingRoles: [' ', null, { role: 'marketing' }] }]) {
      fake.settings(permissions === undefined ? {} : { permissions })
      await expect(call(fn, MARKETER, data)).rejects.toMatchObject({ code: 'permission-denied' })
    }
    await expect(call(fn, ADMIN, data)).resolves.toBeDefined()
  })
  it(name === 'mktBudgetSet' ? 'is closed to a listed marketing role' : 'is open to a listed marketing role', async () => {
    const run = call(fn, MARKETER, data)
    if (name === 'mktBudgetSet') await expect(run).rejects.toMatchObject({ code: 'permission-denied' })
    else await expect(run).resolves.toBeDefined()
  })
  it('works with damaged marketing settings, using the default channels', async () => {
    fake.settings({ marketing: { channels: [null, 'x', { id: '../bad' }], sourceGroups: 7, alerts: 'x' }, lists: 'x', dashboard: 3, waBot: [] })
    await expect(call(fn, ADMIN, data)).resolves.toBeDefined()
  })
})
