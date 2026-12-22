import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_: unknown, handler: unknown) => handler }))
// The fake database has no range queries, so the report input is given here and built by the real buildReport.
const input = vi.hoisted(() => ({ spendPaise: 0, month: '2026-12' }))
vi.mock('./store', async original => ({
  ...(await original<typeof import('./store')>()),
  loadReportInput: async (_db: unknown, _doc: unknown, settings: unknown, from: string, to: string) => ({
    from, to, projectId: '', settings, qualify: { bands: [], visitDone: false }, doneStates: [], visits: [], bookings: [], cancelledDealIds: new Set(), synced: {},
    leads: [{ id: '1', created: '2026-12-02T00:00:00Z', source: 'Google Ads' }],
    spend: [{ month: input.month, channelId: 'google', projectId: '', agencyId: '', paise: input.spendPaise }],
  }),
}))

const { runMarketingAlerts } = await import('./alerts')
const { processMail } = await import('../mailSend')
const NOW = new Date('2026-12-15T06:00:00Z')
const run = () => runMarketingAlerts(fake.db as never, NOW)
const written = (prefix: string) => [...fake.docs.keys()].filter(path => path.startsWith(prefix))
const settings = (alerts: object) => fake.docs.set('shared_documents/crm_settings', { doc: { marketing: { alerts }, permissions: { marketingRoles: ['mkt'] } } })

beforeEach(() => {
  fake.reset()
  input.month = '2026-12'
  fake.docs.set('shared_documents/access', { doc: { users: [{ email: 'adm@x.com', roleId: 'admin', status: 'Active' }, { email: 'm@x.com', roleId: 'mkt', status: 'Active' }, { email: 'e@x.com', roleId: 'executive', status: 'Active' }] } })
  fake.docs.set('mkt_budgets/2026-12_google', { month: '2026-12', channelId: 'google', paise: 1000 })
  settings({})
})

describe('runMarketingAlerts', () => {
  it('checks last month too, and cost per lead against the limit', async () => {
    fake.docs.set('mkt_budgets/2026-11_google', { month: '2026-11', channelId: 'google', paise: 100 })
    input.spendPaise = 500
    input.month = '2026-11'
    settings({ cplPaise: 400 })
    await run()
    expect(written('notifications/').map(path => path.split('/')[1].slice(0, -13)).sort()).toEqual(['mkt-budget-2026-11-google-100', 'mkt-budget-2026-11-google-100', 'mkt-budget-2026-11-google-90', 'mkt-budget-2026-11-google-90'])
  })
  it('sends nothing without a budget or a limit', async () => {
    fake.docs.delete('mkt_budgets/2026-12_google')
    input.spendPaise = 900
    expect(await run()).toBe(0)
  })
  it('queues mail that the outbox actually sends', async () => {
    input.spendPaise = 900
    fake.docs.set('shared_documents/crm_settings', { doc: { marketing: { alerts: { inApp: false, email: true } }, mail: { enabled: true, sender: 'crm@x.com' }, whatsapp: { quietHours: { enabled: false } } } })
    await run()
    const send = vi.fn(async () => 'm1')
    const id = written('mail_outbox/')[0].split('/')[1]
    await processMail(fake.db as never, id, { now: NOW.getTime(), send })
    expect(fake.docs.get(`mail_outbox/${id}`)).toMatchObject({ status: 'sent' })
    expect(send).toHaveBeenCalledOnce()
  })
  it('tells admins and marketing roles once per threshold, in-app only by default', async () => {
    input.spendPaise = 900
    expect(await run()).toBe(2)
    expect(await run()).toBe(0)
    input.spendPaise = 100
    await run()
    input.spendPaise = 1000
    expect(await run()).toBe(2)
    expect(written('notifications/')).toHaveLength(4)
    expect(written('mail_outbox/')).toHaveLength(0)
  })
  it('queues mail the outbox accepts when email is on, and nothing when both are off', async () => {
    input.spendPaise = 900
    settings({ inApp: false })
    expect(await run()).toBe(0)
    settings({ inApp: false, email: true, cplPaise: 100 })
    expect(await run()).toBe(4)
    expect(fake.docs.get(written('mail_outbox/')[0])).toMatchObject({ to: 'adm@x.com', status: 'queued' })
  })
})
