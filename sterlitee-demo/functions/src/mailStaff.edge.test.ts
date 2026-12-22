// Mail with no lead: staff alerts and customer mail, through the real processMail, flushMail and render.
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './marketing/mktFirestore.testutil'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./marketing/mktFirestore.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/https', () => ({ HttpsError: class extends Error {}, onCall: (handler: unknown) => handler }))

const { alertStaff, quietSendAfter } = await import('./collectionAlerts')
const { emailKey, renderEmail } = await import('./mailLib')
const { flushMail, processMail } = await import('./mailSend')
const { buildMime } = await import('./gmailApi')
const { blankContext, buildMailOutbox } = await import('./waTriggerLib')

type Data = Record<string, unknown>
const NOW = Date.parse('2026-12-21T04:30:00Z') // 10:00 IST
const set = (path: string, data: Data) => void fake.docs.set(path, data)
// Adds what the shared fake lacks: create(), orderBy() and limit().
const chain = (query: any): any => ({ ...query, where: (...args: unknown[]) => chain(query.where(...args)), orderBy: () => chain(query), limit: () => chain(query) })
const db = {
  ...fake.db,
  collection: (name: string) => chain(fake.db.collection(name)),
  doc: (path: string) => ({
    ...fake.db.doc(path),
    create: async (data: Data) => {
      if (fake.docs.has(path)) throw Object.assign(new Error('exists'), { code: 6 })
      set(path, data)
    },
  }),
} as never
const send = vi.fn(async (..._args: unknown[]) => 'gm-1')
const process = (id = 'm1', now = NOW) => processMail(db, id, { now, send: send as never })
const mail = (data: Data) => set('mail_outbox/m1', { leadId: '', category: 'utility', subject: 'Alert', body: 'Body', context: {}, status: 'queued', sendAfter: 0, ...data })
const staff = (data: Data = {}) => mail({ staff: true, to: 'exe@x.com', ...data })
const stored = () => fake.docs.get('mail_outbox/m1')!
const mailSettings = (settings: Data = {}) => fake.settings({ mail: { enabled: true, ...settings } })

beforeEach(() => {
  fake.docs.clear()
  fake.hooks.beforeCommit = undefined
  send.mockClear()
  mailSettings()
})

describe('who may be mailed with no lead', () => {
  it.each([
    ['staff', { staff: true, to: 'exe@x.com' }, 'sent', ''],
    ['a customer', { customerId: 'c1', to: 'buyer@x.com' }, 'sent', ''],
    ['only an address', { to: 'any@x.com' }, 'failed', 'no_recipient'],
    ['a blank customer', { customerId: '', to: 'any@x.com' }, 'failed', 'no_recipient'],
    ['staff switched off', { staff: false, to: 'any@x.com' }, 'failed', 'no_recipient'],
    ['staff with no address', { staff: true }, 'failed', 'no_recipient'],
    ['staff with a blank address', { staff: true, to: '' }, 'failed', 'no_recipient'],
    ['staff with a spaces-only address', { staff: true, to: '  ' }, 'held', 'bad_email'],
  ])('%s', async (_name, data, status, reason) => {
    mail(data)
    expect(await process()).toBe(status)
    expect(stored().reason).toBe(reason)
    expect(send).toHaveBeenCalledTimes(status === 'sent' ? 1 : 0)
  })
})

describe('consent', () => {
  it.each([['exe@x.com'], [' EXE@X.com ']])('an opt-out holds staff mail to %j', async to => {
    set(`mail_optouts/${emailKey('exe@x.com')}`, {})
    staff({ to })
    expect(await process()).toBe('held')
    expect(stored().reason).toBe('opted_out')
  })
  it('an address that is staff and customer is held once either opted out', async () => {
    set(`mail_optouts/${emailKey('exe@x.com')}`, { leadId: 'L1' })
    staff({ customerId: 'c1' })
    expect(await process()).toBe('held')
  })
  it('marketing mail is refused with the staff flag and no lead', async () => {
    staff({ category: 'marketing', customerId: 'c1' })
    expect(await process()).toBe('failed')
    expect(stored().reason).toBe('marketing_needs_lead')
  })
  it.each([
    ['opt-out', { emailOptOut: true }, 'opted_out'],
    ['weekly cap', { emailMarketingAt: [NOW - 1, NOW - 2, NOW - 3, NOW - 4, NOW - 5, NOW - 6, NOW - 7, NOW - 8, NOW - 9, NOW - 10] }, 'weekly_cap'],
    ['archive', { archived: true }, 'lead_archived'],
  ])('the staff flag does not skip the lead’s %s', async (_name, lead, reason) => {
    mailSettings({ perLeadMarketingPerWeek: 1 })
    set('crm_leads/L1', { email: 'exe@x.com', ...lead })
    staff({ leadId: 'L1', category: 'marketing' })
    expect(await process()).toBe('held')
    expect(stored().reason).toBe(reason)
  })
  it('the staff flag cannot reach the outbox from a browser or a template', () => {
    const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8')
    const blocks = rules.match(/match \/mail_outbox\/\{[^}]*\} \{[^}]*\}/g) ?? []
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toContain('allow write: if false')
    const template = { id: 't', name: 't', channel: 'email', category: 'marketing', subject: 's', body: 'b', staff: true }
    const item = buildMailOutbox({ dedupeKey: 'k', template, event: 'lead_status', leadId: 'L1', context: blankContext(), staff: true } as never, NOW)
    expect(item.data).not.toHaveProperty('staff')
  })
})

describe('context', () => {
  it.each([[undefined], [null], [{}], ['text'], [[]], [7], [{ unknown: { deep: 1 } }]])('%j renders', context => {
    expect(renderEmail({ subject: 'Hi {{name}}', body: 'Dear {{name}} {{value}}' }, context as never, '').html).toContain('Dear')
  })
  it.each([[{ name: null }], [{ name: 5 }], [{ phone: {} }], [{ unit: null }], [{ budget: 'x', value: 'x' }], [{ value: {} }]])('%j with odd values renders', context => {
    expect(renderEmail({ subject: 'Hi {{name}}', body: 'Dear {{name}} {{value}}' }, context as never, '').html).toContain('Dear')
  })
  it('a stored null name does not use up the retries', async () => {
    staff({ context: { name: null } })
    expect(await process()).toBe('sent')
  })
  it('a text amount cannot carry HTML', () => {
    expect(renderEmail({ subject: 's', body: 'Worth {{value}}' }, { value: '<img src=x>' } as never, '').html).not.toContain('<img')
  })
  it('a queued row with no context at all is sent', async () => {
    staff()
    delete stored().context
    expect(await process()).toBe('sent')
  })
})

describe('escaping and headers', () => {
  const NAME = `<img src=x onerror="a()">&'`
  it('escapes HTML in a name, in the body and in an alert title', async () => {
    const { html } = renderEmail({ subject: 's', body: 'Dear {{name}} of {{unit}}' }, blankContext({ name: NAME, unit: '<b>1' }), '')
    expect(html).not.toMatch(/<img|<b>/)
    expect(html).toContain('&lt;img src=x onerror=&quot;a()&quot;&gt;&amp;&#39;')
    await alertStaff(db, { id: 'a1', emails: ['exe@x.com'], title: `Overdue: ${NAME}`, body: `${NAME} is late`, kind: 'k', now: NOW, sendAfter: 0 })
    await process(String(fake.rowsOf('mail_outbox')[0].id))
    expect(send.mock.calls[0][3]).not.toContain('<img')
  })
  it('keeps line breaks in a name or title out of the headers', async () => {
    staff({ subject: 'Late: A\r\nBcc: evil@x.com\n\nbody', context: { name: 'x\r\nCc: e@x.com' } })
    await process()
    const subject = String(send.mock.calls[0][2])
    expect(subject).not.toMatch(/[\r\n]/)
    expect(renderEmail({ subject: 'Hi {{name}}', body: '' }, blankContext({ name: 'x\r\nBcc: e@x.com' }), '').subject).not.toMatch(/[\r\n]/)
    const headers = buildMime('info@sterlitee.com', 'exe@x.com', subject, '').split('\r\n\r\n')[0]
    expect(headers.split('\r\n').filter(line => /^(b?cc):/i.test(line))).toEqual([])
  })
  it.each(['a@x.com\r\nBcc: b@y.com', 'a@x.com,b@y.com', 'a@x.com;b@y.com', 'A <a@x.com>', 'a@x', 'a b@x.com'])('holds the address %j', async to => {
    staff({ to })
    expect(await process()).toBe('held')
    expect(stored().reason).toBe('bad_email')
    expect(send).not.toHaveBeenCalled()
  })
  it('caps a very long title', async () => {
    staff({ subject: 'x'.repeat(5000) })
    await process()
    expect(String(send.mock.calls[0][2])).toHaveLength(200)
  })
})

describe('sending once', () => {
  it.each(['failed', 'held', 'sent', 'sending'])('a %s row is not sent again by the flush', async status => {
    staff({ status, claimedAt: NOW })
    expect(await flushMail(db, { now: NOW, send: send as never })).toBe(0)
    expect(stored().status).toBe(status)
    expect(send).not.toHaveBeenCalled()
  })
  it('a repeated alert neither requeues nor resends a failed row', async () => {
    const alert = { id: 'a1', emails: ['exe@x.com'], title: 't', body: 'b', kind: 'k', now: NOW, sendAfter: 0 }
    expect(await alertStaff(db, alert)).toBe(1)
    const [row] = fake.rowsOf('mail_outbox')
    set(`mail_outbox/${row.id}`, { ...row, status: 'failed', reason: 'no_recipient' })
    expect(await alertStaff(db, alert)).toBe(0)
    expect(await flushMail(db, { now: NOW, send: send as never })).toBe(0)
  })
  it('two runs at once send one mail', async () => {
    staff()
    const results = await Promise.all([process(), process()])
    expect(results.filter(result => result === 'sent')).toHaveLength(1)
    expect(send).toHaveBeenCalledOnce()
  })
})

describe('quiet hours and switches', () => {
  it('waits for sendAfter, to the millisecond', async () => {
    staff({ sendAfter: NOW })
    expect(await process('m1', NOW - 1)).toBeNull()
    expect(await process('m1', NOW)).toBe('sent')
  })
  it.each([
    ['2026-12-21T15:29:59Z', 0], // 20:59 IST
    ['2026-12-21T15:30:00Z', Date.parse('2026-12-22T03:30:00Z')], // 21:00 IST
    ['2026-12-22T03:29:59Z', Date.parse('2026-12-22T03:30:00Z')],
    ['2026-12-22T03:30:00Z', 0], // 09:00 IST
  ])('quiet hours at %s', (at, expected) => {
    expect(quietSendAfter(Date.parse(at), { enabled: true, start: '21:00', end: '09:00', appliesTo: 'automated' })).toBe(expected)
  })
  it('holds staff mail when email is off', async () => {
    mailSettings({ enabled: false })
    staff()
    expect(await process()).toBe('held')
    expect(stored().reason).toBe('email_disabled')
  })
  it('counts staff mail against the daily cap and waits for the next India day', async () => {
    mailSettings({ dailyCap: 1 })
    set('mail_stats/2026-12-21', { count: 1 })
    staff()
    expect(await process()).toBe('queued')
    expect(stored()).toMatchObject({ reason: 'daily_cap', sendAfter: Date.parse('2026-12-21T18:30:00Z') })
  })
})

describe('ordinary lead mail', () => {
  it('still goes to the lead with an unsubscribe link and an activity', async () => {
    set('crm_leads/L1', { email: 'Ravi@x.com' })
    mail({ leadId: 'L1', body: 'Dear {{name}}', context: blankContext({ name: 'Ravi' }) })
    expect(await process()).toBe('sent')
    const [, to, , html, , options] = send.mock.calls[0] as [string, string, string, string, unknown, { headers: Data }]
    expect(to).toBe('ravi@x.com')
    expect(html).toContain('Dear Ravi')
    expect(html).toContain('mailUnsubscribe?t=')
    expect(options.headers).toHaveProperty('List-Unsubscribe')
    expect(fake.docs.has('lead_activities/mail-m1')).toBe(true)
  })
  it('staff mail has no unsubscribe header and writes no activity', async () => {
    staff()
    await process()
    expect(send.mock.calls[0][5]).not.toHaveProperty('headers')
    expect(fake.rowsOf('lead_activities')).toEqual([])
  })
  it('fails when the lead is gone, even with the staff flag', async () => {
    staff({ leadId: 'gone' })
    expect(await process()).toBe('failed')
    expect(stored().reason).toBe('lead_not_found')
  })
})
