// Marketing alerts through the real loadReportInput and buildReport.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './mktFirestore.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./mktFirestore.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_: unknown, handler: unknown) => handler }))

const { runMarketingAlerts } = await import('./alerts')
const { processMail } = await import('../mailSend')

type Data = Record<string, unknown>
const NOW = new Date('2026-12-15T01:30:00Z') // 07:00 IST
const set = (path: string, data: Data) => void fake.docs.set(path, data)
// The shared fake has no create(); failOn breaks one write once, as a network error would.
let failOn = ''
const db = {
  ...fake.db,
  doc: (path: string) => ({
    ...fake.db.doc(path),
    create: async (data: Data) => {
      if (failOn && path.startsWith(failOn)) { failOn = ''; throw Object.assign(new Error('unavailable'), { code: 14 }) }
      if (fake.docs.has(path)) throw Object.assign(new Error('exists'), { code: 6 })
      set(path, data)
    },
  }),
}
const run = (now = NOW) => runMarketingAlerts(db as never, now)
const notes = () => fake.rowsOf('notifications')
const mails = () => fake.rowsOf('mail_outbox')
const alertIds = () => [...new Set(notes().map(note => String(note.id).slice(0, -13)))].sort()
const recipients = () => [...new Set(notes().map(note => note.toEmail))].sort()
const settings = (alerts: unknown, more: Data = {}) => fake.settings({ marketing: { alerts }, permissions: { marketingRoles: ['mkt'] }, ...more })
const spend = (paise: number, month = '2026-12', channelId = 'google') => set(`mkt_spend/${month}-${channelId}`, { month, channelId, projectId: '', agencyId: '', paise })
const budget = (paise: unknown, month = '2026-12', channelId = 'google') => set(`mkt_budgets/${month}_${channelId}`, { month, channelId, paise })
const lead = (id: string, created = '2026-12-05T06:00:00Z') => set(`crm_leads/${id}`, { created, source: 'Google Ads' })
const access = (users: Data[], more: Data = {}) => set('shared_documents/access', { doc: { users, ...more } })
const user = (email: string, roleId: string, status = 'Active') => ({ email, roleId, status })

beforeEach(() => {
  fake.docs.clear()
  failOn = ''
  access([user('adm@x.com', 'admin')])
  settings({})
  budget(100_000)
})

describe('threshold', () => {
  it.each([
    [89_999, []],
    [90_000, ['mkt-budget-2026-12-google-90']],
    [90_001, ['mkt-budget-2026-12-google-90']],
    [99_999, ['mkt-budget-2026-12-google-90']],
    [100_000, ['mkt-budget-2026-12-google-100', 'mkt-budget-2026-12-google-90']],
  ])('spend of %d paise', async (paise, expected) => {
    spend(paise)
    await run()
    expect(alertIds()).toEqual(expected)
  })
  it.each([[undefined], [0], [-5], ['junk'], [null]])('no alert for a budget of %j', async paise => {
    if (paise === undefined) fake.docs.delete('mkt_budgets/2026-12_google')
    else budget(paise)
    spend(500_000)
    expect(await run()).toBe(0)
  })
  it('ignores archived spend and cancelled bills', async () => {
    set('mkt_spend/a', { month: '2026-12', channelId: 'google', paise: 100_000, archived: true })
    set('mkt_spend/b', { month: '2026-12', channelId: 'google', paise: 100_000, billId: 'b1' })
    set('crm_bills/b1', { status: 'cancelled' })
    expect(await run()).toBe(0)
  })
  it('alerts each channel on its own', async () => {
    budget(100, '2026-12', 'offline')
    spend(95, '2026-12', 'offline')
    spend(100)
    await run()
    expect(alertIds()).toEqual(['mkt-budget-2026-12-offline-90'])
  })
})

describe('once', () => {
  it('is not repeated when spend is lowered and rises again', async () => {
    spend(95_000)
    expect(await run()).toBe(1)
    spend(10)
    expect(await run()).toBe(0)
    spend(95_000)
    expect(await run()).toBe(0)
  })
  it('is not repeated when the budget changes, but a newly reached threshold is told', async () => {
    spend(95_000)
    await run()
    budget(1_000_000)
    expect(await run()).toBe(0)
    budget(95_000)
    expect(await run()).toBe(1)
    expect(alertIds()).toEqual(['mkt-budget-2026-12-google-100', 'mkt-budget-2026-12-google-90'])
  })
  it('is written once by two overlapping runs', async () => {
    settings({ email: true })
    spend(100_000)
    const counts = await Promise.all([run(), run()])
    expect(counts[0] + counts[1]).toBe(4)
    expect([notes().length, mails().length]).toEqual([2, 2])
  })
  it.each(['notifications/', 'mail_outbox/'])('is completed by the next run after %s fails halfway', async prefix => {
    access([user('adm@x.com', 'admin'), user('m@x.com', 'mkt')])
    settings({ email: true })
    spend(100_000)
    failOn = prefix
    await expect(run()).rejects.toThrow('unavailable')
    await run()
    expect([notes().length, mails().length]).toEqual([4, 4])
    expect(await run()).toBe(0)
  })
  it('is told again in a new month', async () => {
    spend(95_000)
    await run()
    budget(100_000, '2027-01')
    spend(95_000, '2027-01')
    expect(await run(new Date('2027-01-10T01:30:00Z'))).toBe(1)
  })
})

describe('months in India time', () => {
  beforeEach(() => {
    budget(100_000, '2026-11')
    spend(95_000, '2026-11')
  })
  it('still checks November at 23:59 IST on 31 December and not at midnight', async () => {
    expect(await run(new Date('2026-12-31T18:29:59Z'))).toBe(1)
    fake.docs.delete(`notifications/${notes()[0].id}`)
    expect(await run(new Date('2026-12-31T18:30:00Z'))).toBe(0)
  })
  it('checks December on 1 January IST', async () => {
    spend(100_000)
    await run(new Date('2026-12-31T18:30:00Z'))
    expect(alertIds()).toEqual(['mkt-budget-2026-12-google-100', 'mkt-budget-2026-12-google-90'])
  })
})

describe('cost per lead', () => {
  beforeEach(() => fake.docs.delete('mkt_budgets/2026-12_google'))
  it('is silent with no leads, however much was spent', async () => {
    settings({ cplPaise: 1 })
    spend(999_999)
    expect(await run()).toBe(0)
  })
  it.each([[799, 0], [800, 0], [802, 1]])('two leads and %d paise against a limit of 400', async (paise, count) => {
    settings({ cplPaise: 400 })
    lead('1')
    lead('2')
    spend(paise)
    expect(await run()).toBe(count)
  })
  it('is off at zero, and a lead counts in its India month', async () => {
    lead('1', '2026-11-30T18:30:00Z') // 1 December IST
    spend(500)
    expect(await run()).toBe(0)
    settings({ cplPaise: 400 })
    await run()
    expect(alertIds()).toEqual(['mkt-cpl-2026-12-google-400'])
  })
})

describe('recipients', () => {
  beforeEach(() => spend(95_000))
  it('are active admins and marketing roles, each once', async () => {
    access([
      user('Adm@X.com', 'admin'), user('adm@x.com', 'admin'), user('m@x.com', 'mkt'), user('exe@x.com', 'executive'),
      user('off@x.com', 'admin', 'Inactive'), user('gone@x.com', 'mkt'), user('paused@x.com', 'mkt'), user('moved@x.com', 'mkt'), user('up@x.com', 'executive'),
    ], { removed: ['Gone@x.com'], overrides: { 'paused@x.com': { status: 'Inactive' }, 'moved@x.com': { roleId: 'executive' }, 'up@x.com': { roleId: 'mkt' } } })
    settings({}, { permissions: { marketingRoles: ['mkt', 'admin', 'mkt'] } })
    expect(await run()).toBe(3)
    expect(recipients()).toEqual(['adm@x.com', 'm@x.com', 'up@x.com'])
  })
  it.each([['mkt'], [null], [[null, 5, {}]], [{ 0: 'mkt' }]])('are admins only when marketingRoles is %j', async marketingRoles => {
    access([user('adm@x.com', 'admin'), user('m@x.com', 'mkt')])
    settings({}, { permissions: { marketingRoles } })
    await run()
    expect(recipients()).toEqual(['adm@x.com'])
  })
  // mayRunAdSync refuses a blank role for the same setting.
  it('never include a person with no role because the list holds a blank', async () => {
    access([user('adm@x.com', 'admin'), user('none@x.com', '')])
    settings({}, { permissions: { marketingRoles: [''] } })
    await run()
    expect(recipients()).toEqual(['adm@x.com'])
  })
  it('can be nobody', async () => {
    fake.docs.delete('shared_documents/access')
    expect(await run()).toBe(0)
  })
})

describe('switches', () => {
  beforeEach(() => spend(95_000))
  it('sends in-app only with no settings document', async () => {
    fake.docs.delete('shared_documents/crm_settings')
    expect(await run()).toBe(1)
    expect(mails()).toHaveLength(0)
    expect(notes()[0]).toMatchObject({ toEmail: 'adm@x.com', kind: 'marketing_alert', read: false })
  })
  it.each([['true'], [1], [null], [{}]])('keeps email off for %j', async email => {
    settings({ email })
    await run()
    expect(mails()).toHaveLength(0)
  })
  it('writes nothing with both off', async () => {
    settings({ inApp: false, email: false })
    expect(await run()).toBe(0)
  })
  it('holds email until default quiet hours end at 09:00 IST', async () => {
    settings({ email: true }, { mail: { enabled: true } })
    await run()
    const [mail] = mails()
    const send = vi.fn(async () => 'm1')
    const at = Date.parse('2026-12-15T03:30:00Z')
    expect(mail).toMatchObject({ staff: true, category: 'utility', sendAfter: at })
    expect(await processMail(db as never, String(mail.id), { now: at - 1, send })).toBeNull()
    expect(await processMail(db as never, String(mail.id), { now: at, send })).toBe('sent')
    expect(send).toHaveBeenCalledOnce()
  })
})

describe('junk settings', () => {
  beforeEach(() => spend(95_000))
  it.each([[null], ['x'], [[]], [{ budgetPercents: 'x', cplPaise: -1, inApp: 'no' }], [{ budgetPercents: null, cplPaise: 1.5 }]])('%j falls back to the defaults', async alerts => {
    settings(alerts)
    await run()
    expect(alertIds()).toEqual(['mkt-budget-2026-12-google-90'])
  })
  it('drops bad thresholds and repeats', async () => {
    settings({ budgetPercents: [50, 50, '60', -1, 0, 70.5, 1001, null] })
    await run()
    expect(alertIds()).toEqual(['mkt-budget-2026-12-google-50'])
  })
  it('an empty list switches budget alerts off', async () => {
    settings({ budgetPercents: [] })
    expect(await run()).toBe(0)
  })
  it('survives a junk settings document', async () => {
    fake.settings({ marketing: 'x', permissions: 'x', whatsapp: 5, lists: 7, waBot: null })
    expect(await run()).toBe(1)
  })
})
