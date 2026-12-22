import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './mktFirestore.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./mktFirestore.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { mktCampaignSave, mktCampaignArchive, mktSpendSave, mktSpendArchive, mktReport } = await import('./exports')
const { ADMIN, MARKETER, PROJECT, call, rowsOf } = fake

const MONTH = '2026-12'
const spend = (data: object, email = ADMIN) => call(mktSpendSave, email, { month: MONTH, channelId: 'google', ...data })
const archive = (id: string, version = 1) => call(mktSpendArchive, ADMIN, { id, version })
const campaign = (data: object) => call(mktCampaignSave, ADMIN, { name: 'Diwali', channelId: 'google', ...data })
const spent = async (from = MONTH, to = MONTH): Promise<number> => (await call(mktReport, ADMIN, { from, to })).totals.spendPaise
const refusedWithoutWrite = async (run: () => Promise<unknown>, code: string) => {
  const before = fake.frozen()
  await expect(run()).rejects.toMatchObject({ code })
  expect(fake.frozen()).toBe(before)
}

beforeEach(() => {
  fake.reset()
  fake.docs.set('crm_bills/B1', { status: 'open', taxablePaise: 700, projectId: PROJECT })
  fake.docs.set('crm_bills/B2', { status: 'open', taxablePaise: 900, projectId: PROJECT })
  fake.docs.set('crm_partners/AG1', { kind: 'agency', name: 'A' })
  fake.docs.set('crm_partners/AG2', { kind: 'agency', name: 'B' })
  fake.docs.set('crm_partners/CP1', { kind: 'channel-partner', name: 'C' })
  fake.docs.set('crm_partners/OLD', { kind: 'agency', archived: true })
})

describe('amounts and months', () => {
  it.each([[-1], [0.5], [Number.MAX_SAFE_INTEGER + 1], [1e21], [NaN], [Infinity], ['100'], [''], [null], [undefined], [[5]], [true]])('refuses %s as an amount', async paise => {
    await refusedWithoutWrite(() => spend({ paise }), 'invalid-argument')
  })
  it.each([[0], [1], [Number.MAX_SAFE_INTEGER]])('accepts %s paise', async paise => {
    const { id } = await spend({ paise })
    expect(fake.docs.get(`mkt_spend/${id}`)?.paise).toBe(paise)
  })
  it.each([['2026-00'], ['2026-13'], ['2026-1'], ['2026-12-01'], ['2026-12\n'], [' 2026-12'], [202612], [null], ['']])('refuses month %j', async month => {
    await refusedWithoutWrite(() => spend({ month, paise: 1 }), 'invalid-argument')
  })
  it.each([[-1], [0.5], ['700'], [undefined]])('refuses a bill whose stored amount is %s', async taxablePaise => {
    fake.docs.set('crm_bills/BAD', { status: 'open', projectId: PROJECT, ...(taxablePaise === undefined ? {} : { taxablePaise }) })
    await refusedWithoutWrite(() => spend({ billId: 'BAD' }), 'invalid-argument')
  })
  it('refuses unknown references', async () => {
    await refusedWithoutWrite(() => spend({ paise: 1, channelId: 'nope' }), 'invalid-argument')
    await refusedWithoutWrite(() => spend({ paise: 1, projectId: 'nope' }), 'invalid-argument')
    await refusedWithoutWrite(() => spend({ paise: 1, agencyId: 'nope' }), 'invalid-argument')
    await refusedWithoutWrite(() => spend({ paise: 1, agencyId: 'CP1' }), 'invalid-argument')
    await refusedWithoutWrite(() => spend({ paise: 1, agencyId: 'OLD' }), 'invalid-argument')
    await refusedWithoutWrite(() => spend({ paise: 1, campaignId: 'nope' }), 'invalid-argument')
    await refusedWithoutWrite(() => spend({ billId: 'nope' }), 'not-found')
    await refusedWithoutWrite(() => spend({ billId: 'a/b' }), 'invalid-argument')
    await refusedWithoutWrite(() => spend({ id: 'a/b', version: 1, paise: 1 }), 'invalid-argument')
    await refusedWithoutWrite(() => spend({ id: 'nope', version: 1, paise: 1 }), 'not-found')
  })
})

describe('one bill, one row', () => {
  it('lets one of two concurrent links win, across months and channels', async () => {
    const results = await Promise.allSettled([spend({ billId: 'B1' }), spend({ billId: 'B1', month: '2026-11', channelId: 'website' })])
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect(await spent('2026-11', MONTH)).toBe(700)
  })
  it('lets one of concurrent typed and billed rows win in one slot', async () => {
    const results = await Promise.allSettled([spend({ billId: 'B1' }), spend({ paise: 700, projectId: PROJECT })])
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect(await spent()).toBe(700)
  })
  it('sees typed spend that commits while a bill is being linked', async () => {
    fake.hooks.beforeCommit = () => {
      fake.docs.set('mkt_spend/rival', { month: MONTH, channelId: 'google', projectId: PROJECT, agencyId: '', billId: '', paise: 700, version: 1, archived: false })
      fake.docs.set(`mkt_spend_slots/${MONTH}_google`, { rev: 1 })
    }
    await expect(spend({ billId: 'B1' })).rejects.toMatchObject({ code: 'already-exists' })
    expect(fake.hooks.retries).toBe(1)
    expect(await spent()).toBe(700)
    expect(fake.docs.has('mkt_bill_links/B1')).toBe(false)
  })
  it('sees a bill that is cancelled while it is being linked', async () => {
    fake.hooks.beforeCommit = () => { fake.docs.get('crm_bills/B1')!.status = 'cancelled' }
    await expect(spend({ billId: 'B1' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(rowsOf('mkt_spend')).toEqual([])
  })
  it('refuses typed spend beside a bill in either order, and allows another agency, project or month', async () => {
    await spend({ billId: 'B1', agencyId: 'AG1' })
    await refusedWithoutWrite(() => spend({ paise: 1, projectId: PROJECT, agencyId: 'AG1' }), 'already-exists')
    await spend({ paise: 1, projectId: PROJECT, agencyId: 'AG2' })
    await refusedWithoutWrite(() => spend({ billId: 'B2', agencyId: 'AG2' }), 'already-exists')
    await spend({ paise: 1, agencyId: 'AG1' })
    await spend({ paise: 1, projectId: PROJECT, agencyId: 'AG1', month: '2026-11' })
    await spend({ billId: 'B2', agencyId: 'AG1' })
    expect(await spent()).toBe(700 + 900 + 1 + 1)
  })
  it('refuses an edit that moves a typed row beside a bill', async () => {
    await spend({ billId: 'B1' })
    const { id } = await spend({ paise: 5, projectId: PROJECT, month: '2026-11' })
    await refusedWithoutWrite(() => spend({ id, version: 1, paise: 5, projectId: PROJECT }), 'already-exists')
    const other = await spend({ paise: 5, projectId: PROJECT, agencyId: 'AG1' })
    await refusedWithoutWrite(() => spend({ id: other.id, version: 1, paise: 5, projectId: PROJECT }), 'already-exists')
  })
  it('frees the bill on archive, and one of two concurrent re-links wins', async () => {
    const { id } = await spend({ billId: 'B1' })
    await archive(id)
    const results = await Promise.allSettled([spend({ billId: 'B1' }), spend({ billId: 'B1', month: '2026-11' })])
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect(await spent('2026-11', MONTH)).toBe(700)
  })
  it('does not free a bill that has moved on when the old row is archived twice', async () => {
    const { id } = await spend({ billId: 'B1' })
    await archive(id)
    const next = await spend({ billId: 'B1' })
    await archive(id, 2)
    expect(fake.docs.get('mkt_bill_links/B1')).toEqual({ spendId: next.id })
    await refusedWithoutWrite(() => spend({ billId: 'B1', month: '2026-11' }), 'already-exists')
  })
  it('swaps a bill on a row and frees the old one', async () => {
    const { id } = await spend({ billId: 'B1' })
    await spend({ id, version: 1, billId: 'B2' })
    expect(await spent()).toBe(900)
    await spend({ billId: 'B1', month: '2026-11' })
    await refusedWithoutWrite(() => spend({ billId: 'B2', month: '2026-11' }), 'already-exists')
  })
  it.each([['cancelled'], ['rejected']])('drops a bill that is %s later, and refuses to link it', async status => {
    await spend({ billId: 'B1' })
    fake.docs.get('crm_bills/B1')!.status = status
    expect(await spent()).toBe(0)
    await refusedWithoutWrite(() => spend({ billId: 'B1', month: '2026-11' }), 'failed-precondition')
  })
  it('counts a bill once after its amount changes, and takes the new amount on the next save', async () => {
    const { id } = await spend({ billId: 'B1' })
    fake.docs.get('crm_bills/B1')!.taxablePaise = 650
    await refusedWithoutWrite(() => spend({ billId: 'B1', month: '2026-11' }), 'already-exists')
    await refusedWithoutWrite(() => spend({ id, version: 1, billId: 'B1', paise: 700 }), 'invalid-argument')
    await spend({ id, version: 1, billId: 'B1' })
    expect(await spent()).toBe(650)
  })
  it('takes the amount and project from the bill, never from the caller', async () => {
    await refusedWithoutWrite(() => spend({ billId: 'B1', paise: 1 }), 'invalid-argument')
    await refusedWithoutWrite(() => spend({ billId: 'B1', projectId: 'Sterlitee Greens' }), 'invalid-argument')
  })
  it('lets finance roles and admin link, and no one else', async () => {
    await refusedWithoutWrite(() => spend({ billId: 'B1' }, MARKETER), 'permission-denied')
    const { id } = await spend({ paise: 1 }, MARKETER)
    await refusedWithoutWrite(() => spend({ id, version: 1, billId: 'B1' }, MARKETER), 'permission-denied')
    await expect(spend({ billId: 'B1' }, 'both@x.com')).resolves.toBeDefined()
    const billed = rowsOf('mkt_spend').find(row => row.billId === 'B1')!
    await refusedWithoutWrite(() => spend({ id: billed.id, version: 1, billId: 'B2' }, MARKETER), 'permission-denied')
    await expect(spend({ id: billed.id, version: 1, billId: 'B1', note: 'n' }, MARKETER)).resolves.toBeDefined()
  })
  it('does not let a marketing role without finance rights take a bill off its row', async () => {
    const { id } = await spend({ billId: 'B1' })
    await refusedWithoutWrite(() => spend({ id, version: 1, paise: 700, projectId: PROJECT }, MARKETER), 'permission-denied')
  })
})

describe('edits and archive', () => {
  it('lets one of two edits on the same version win', async () => {
    const { id } = await spend({ paise: 1 })
    const results = await Promise.allSettled([spend({ id, version: 1, paise: 2 }), spend({ id, version: 1, paise: 3 }), archive(id)])
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect(fake.docs.get(`mkt_spend/${id}`)?.version).toBe(2)
  })
  it.each([[undefined], [null], ['1'], [0], [2]])('refuses version %j on every update', async version => {
    const { id } = await spend({ paise: 1 })
    const made = await campaign({})
    await refusedWithoutWrite(() => spend({ id, version, paise: 2 }), 'aborted')
    await refusedWithoutWrite(() => call(mktSpendArchive, ADMIN, { id, version }), 'aborted')
    await refusedWithoutWrite(() => campaign({ id: made.id, version }), 'aborted')
    await refusedWithoutWrite(() => call(mktCampaignArchive, ADMIN, { id: made.id, version }), 'aborted')
  })
  it('keeps an archived row on file, out of the figures and closed to edits', async () => {
    const { id } = await spend({ paise: 40 })
    await spend({ paise: 2 })
    await archive(id)
    expect(fake.docs.get(`mkt_spend/${id}`)).toMatchObject({ archived: true, paise: 40, archivedBy: ADMIN, version: 2 })
    expect(await spent()).toBe(2)
    await refusedWithoutWrite(() => spend({ id, version: 2, paise: 1 }), 'failed-precondition')
  })
  it('ignores audit and state fields sent by the client', async () => {
    const forged = { createdBy: 'evil', created: 'x', updatedBy: 'evil', archivedBy: 'evil', archived: true, spendRev: 9, evil: 1 }
    const { id } = await spend({ paise: 1, ...forged })
    expect(fake.docs.get(`mkt_spend/${id}`)).toEqual({ month: MONTH, channelId: 'google', projectId: '', agencyId: '', campaignId: '', billId: '', paise: 1, note: '', version: 1, archived: false, createdBy: ADMIN, created: '__ts' })
    await spend({ id, version: 1, paise: 1, ...forged }, MARKETER)
    expect(fake.docs.get(`mkt_spend/${id}`)).toMatchObject({ createdBy: ADMIN, updatedBy: MARKETER, archived: false, version: 2 })
    const made = await campaign(forged)
    expect(fake.docs.get(`mkt_campaigns/${made.id}`)).toEqual({ name: 'Diwali', channelId: 'google', projectId: '', agencyId: '', startDate: '', endDate: '', note: '', version: 1, archived: false, createdBy: ADMIN, created: '__ts' })
  })
  it('keeps a retired channel on an old row but not on a new one', async () => {
    const { id } = await spend({ paise: 1 })
    fake.settings({ marketing: { channels: [{ id: 'google', active: false }, { id: 'website' }] } })
    await expect(spend({ id, version: 1, paise: 2 })).resolves.toBeDefined()
    await refusedWithoutWrite(() => spend({ paise: 1 }), 'invalid-argument')
    expect(await spent()).toBe(2)
  })
})

describe('campaigns', () => {
  it('updates, archives without deleting, and closes the campaign', async () => {
    const { id } = await campaign({ agencyId: 'AG1', projectId: PROJECT, startDate: '2026-12-01', endDate: '2026-12-01' })
    await campaign({ id, version: 1, name: 'New' })
    await call(mktCampaignArchive, ADMIN, { id, version: 2 })
    expect(fake.docs.get(`mkt_campaigns/${id}`)).toMatchObject({ name: 'New', archived: true, version: 3, archivedBy: ADMIN })
    await refusedWithoutWrite(() => campaign({ id, version: 3 }), 'failed-precondition')
    await refusedWithoutWrite(() => spend({ paise: 1, campaignId: id }), 'invalid-argument')
  })
  it('refuses missing names and unknown choices', async () => {
    await refusedWithoutWrite(() => campaign({ name: '  ' }), 'invalid-argument')
    await refusedWithoutWrite(() => campaign({ name: 5 }), 'invalid-argument')
    await refusedWithoutWrite(() => campaign({ channelId: '' }), 'invalid-argument')
    await refusedWithoutWrite(() => campaign({ projectId: 'nope' }), 'invalid-argument')
    await refusedWithoutWrite(() => campaign({ agencyId: 'CP1' }), 'invalid-argument')
    await refusedWithoutWrite(() => campaign({ id: 'nope', version: 1 }), 'not-found')
    await refusedWithoutWrite(() => call(mktCampaignArchive, ADMIN, { id: 'nope', version: 1 }), 'not-found')
    await refusedWithoutWrite(() => call(mktCampaignArchive, ADMIN, {}), 'invalid-argument')
  })
  it.each([['01-12-2026'], ['2026-13-01'], ['2026-12-32'], ['tomorrow']])('refuses the date %s', async startDate => {
    await refusedWithoutWrite(() => campaign({ startDate }), 'invalid-argument')
  })
  it.each([['2026-02-30'], ['2026-04-31']])('refuses %s, a day the month does not have', async startDate => {
    await refusedWithoutWrite(() => campaign({ startDate }), 'invalid-argument')
  })
  it('refuses an end before the start', async () => {
    await refusedWithoutWrite(() => campaign({ startDate: '2026-12-02', endDate: '2026-12-01' }), 'invalid-argument')
  })
  it('links spend only to a campaign of the same channel', async () => {
    const { id } = await campaign({ channelId: 'website' })
    await refusedWithoutWrite(() => spend({ paise: 1, campaignId: id }), 'invalid-argument')
    await expect(spend({ paise: 1, campaignId: id, channelId: 'website' })).resolves.toBeDefined()
  })
})
