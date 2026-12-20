import { describe, expect, it, vi } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { CalendarError } from './calendarApi'
import { emailKey, signUnsubscribe, verifyUnsubscribe } from './mailLib'
import { BACKOFF_SECONDS, flushMail, processMail, scrubMail, type MailItem } from './mailSend'
import { blankContext } from './waTriggerLib'
import { makeDb } from './waFakeDb.testutil'

vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => ({ file: () => ({ download: async () => [Buffer.from('pdf')] }) }) }) }))

type Data = Record<string, unknown>
// 2026-12-21 10:00 IST
const NOW = Date.parse('2026-12-21T04:30:00Z')
const MIDNIGHT = Date.parse('2026-12-21T18:30:00Z')
const TODAY = '2026-12-21'

function setup(opts: { mail?: Data | null; lead?: Data | null; item?: Partial<MailItem>; extra?: Record<string, Data> } = {}) {
  const docs = new Map<string, Data>()
  if (opts.mail !== null) docs.set('shared_documents/crm_settings', { doc: { mail: { enabled: true, ...opts.mail } } })
  if (opts.lead !== null) docs.set('crm_leads/L1', { name: 'Ravi', email: 'ravi@example.com', ...opts.lead })
  docs.set('mail_outbox/m1', { leadId: 'L1', category: 'utility', subject: 'Hi {{name}}', body: 'Dear {{name}}', context: blankContext({ name: 'Ravi' }), status: 'queued', sendAfter: 0, ...opts.item })
  for (const [path, data] of Object.entries(opts.extra ?? {})) docs.set(path, data)
  const { db: base } = makeDb(docs)
  // The shared fake has no queries: add the where / orderBy / limit chain the flush uses.
  const query = (name: string, filters: [string, string, number | string][]) => ({
    where: (field: string, op: string, value: number | string) => query(name, [...filters, [field, op, value]]),
    orderBy: () => query(name, filters),
    limit: (max: number) => ({
      get: async () => ({
        docs: [...docs.entries()]
          .filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([field, op, value]) => (op === '==' ? data[field] === value : Number(data[field]) <= Number(value))))
          .slice(0, max)
          .map(([path]) => ({ id: path.split('/').pop() as string })),
      }),
    }),
  })
  const db = Object.assign(Object.create(base), { collection: (name: string) => query(name, []) }) as Firestore
  const send = vi.fn(async (..._args: unknown[]) => 'gm-1')
  return { docs, db, send }
}
const item = (docs: Map<string, Data>) => docs.get('mail_outbox/m1') as Data

describe('processMail', () => {
  it('sends once: claim, activity, counter, unsubscribe headers, sender', async () => {
    const { docs, db, send } = setup()
    expect(await processMail(db, 'm1', { now: NOW, send })).toBe('sent')
    expect(await processMail(db, 'm1', { now: NOW, send })).toBeNull()
    expect(send).toHaveBeenCalledTimes(1)
    const [from, to, subject, html, , options] = send.mock.calls[0] as [string, string, string, string, unknown, { fromName: string; headers: Record<string, string> }]
    expect([from, to, subject]).toEqual(['info@sterlitee.com', 'ravi@example.com', 'Hi Ravi'])
    expect(html).toContain('Dear Ravi')
    expect(options.fromName).toBe('Sterlitee Regal Park')
    expect(options.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')
    const url = /<(https:[^>]+)>/.exec(options.headers['List-Unsubscribe'])?.[1] as string
    const key = (docs.get('integrations/mail') as Data).unsubscribeKey as string
    expect(verifyUnsubscribe(key, new URL(url).searchParams.get('t'))).toEqual({ emailKey: emailKey('ravi@example.com'), leadId: 'L1' })
    expect(item(docs)).toMatchObject({ status: 'sent', messageId: 'gm-1' })
    expect(docs.get(`mail_stats/${TODAY}`)).toEqual({ count: 1 })
    const activity = docs.get('lead_activities/mail-m1') as Data
    expect(activity).toMatchObject({ kind: 'email', lead_id: 'L1', body: 'Hi {{name}}' })
    expect(JSON.stringify(activity)).not.toContain('ravi@example.com')
  })
  it('creates the unsubscribe key once and reuses it', async () => {
    const { docs, db, send } = setup({ extra: { 'mail_outbox/m2': { leadId: 'L1', category: 'utility', subject: 's', body: 'b', context: blankContext(), status: 'queued', sendAfter: 0 } } })
    await processMail(db, 'm1', { now: NOW, send })
    const key = (docs.get('integrations/mail') as Data).unsubscribeKey
    await processMail(db, 'm2', { now: NOW, send })
    expect((docs.get('integrations/mail') as Data).unsubscribeKey).toBe(key)
  })
  it.each([
    ['email disabled', { mail: { enabled: false } }, 'email_disabled'],
    ['no settings doc', { mail: null }, 'email_disabled'],
    ['archived lead', { lead: { archived: true } }, 'lead_archived'],
    ['bad email', { lead: { email: 'not-an-email' } }, 'bad_email'],
    ['missing email', { lead: { email: '' } }, 'bad_email'],
    ['lead opted out', { lead: { emailOptOut: true } }, 'opted_out'],
    ['address in mail_optouts', { extra: { [`mail_optouts/${emailKey('ravi@example.com')}`]: { at: 1 } } }, 'opted_out'],
  ] as const)('holds: %s', async (_name, opts, reason) => {
    const { docs, db, send } = setup(opts as Parameters<typeof setup>[0])
    expect(await processMail(db, 'm1', { now: NOW, send })).toBe('held')
    expect(item(docs).reason).toBe(reason)
    expect(send).not.toHaveBeenCalled()
    expect(docs.get(`mail_stats/${TODAY}`)).toBeUndefined()
  })
  it('fails when the lead is missing', async () => {
    const { docs, db, send } = setup({ lead: null })
    expect(await processMail(db, 'm1', { now: NOW, send })).toBe('failed')
    expect(item(docs).reason).toBe('lead_not_found')
  })
  it('opt-out check is case-insensitive on the address', async () => {
    const { db, send } = setup({ lead: { email: 'RAVI@Example.com' }, extra: { [`mail_optouts/${emailKey('ravi@example.com')}`]: {} } })
    expect(await processMail(db, 'm1', { now: NOW, send })).toBe('held')
  })

  describe('daily cap', () => {
    it('sends the last allowed email and defers the next to IST midnight', async () => {
      const { docs, db, send } = setup({ mail: { dailyCap: 5 }, extra: { [`mail_stats/${TODAY}`]: { count: 4 } } })
      expect(await processMail(db, 'm1', { now: NOW, send })).toBe('sent')
      expect(docs.get(`mail_stats/${TODAY}`)).toEqual({ count: 5 })
      docs.set('mail_outbox/m2', { ...item(docs), status: 'queued', reserved: false })
      expect(await processMail(db, 'm2', { now: NOW, send })).toBe('queued')
      expect(docs.get('mail_outbox/m2')).toMatchObject({ reason: 'daily_cap', sendAfter: MIDNIGHT })
      expect(send).toHaveBeenCalledTimes(1)
      expect(docs.get(`mail_stats/${TODAY}`)).toEqual({ count: 5 })
    })
    it('a deferred item sends the next day', async () => {
      const { docs, db, send } = setup({ mail: { dailyCap: 1 }, extra: { [`mail_stats/${TODAY}`]: { count: 1 } } })
      await processMail(db, 'm1', { now: NOW, send })
      expect(await processMail(db, 'm1', { now: NOW, send })).toBeNull()
      expect(await processMail(db, 'm1', { now: MIDNIGHT, send })).toBe('sent')
      expect(docs.get('mail_stats/2026-12-22')).toEqual({ count: 1 })
    })
  })

  describe('weekly marketing cap', () => {
    const marketing = { category: 'marketing' as const }
    it('holds marketing at the cap but not utility, and ignores old sends', async () => {
      const recent = [NOW - 1000, NOW - 2000]
      const { docs, db, send } = setup({ item: marketing, lead: { emailMarketingAt: recent } })
      expect(await processMail(db, 'm1', { now: NOW, send })).toBe('held')
      expect(item(docs).reason).toBe('weekly_cap')
      docs.set('mail_outbox/u', { ...item(docs), category: 'utility', status: 'queued', reason: '' })
      expect(await processMail(db, 'u', { now: NOW, send })).toBe('sent')
      docs.set('mail_outbox/old', { ...item(docs), category: 'marketing', status: 'queued' })
      docs.set('crm_leads/L1', { ...(docs.get('crm_leads/L1') as Data), emailMarketingAt: [NOW - 8 * 86_400_000, NOW - 9 * 86_400_000] })
      expect(await processMail(db, 'old', { now: NOW, send })).toBe('sent')
      expect((docs.get('crm_leads/L1') as Data).emailMarketingAt).toEqual([NOW])
    })
    it('records the marketing send', async () => {
      const { docs, db, send } = setup({ item: marketing })
      await processMail(db, 'm1', { now: NOW, send })
      expect((docs.get('crm_leads/L1') as Data).emailMarketingAt).toEqual([NOW])
    })
  })

  describe('errors', () => {
    it('a permanent error fails the item and scrubs the address and token', async () => {
      const { docs, db } = setup()
      const send = vi.fn(async () => {
        throw new CalendarError('Bearer abc.def rejected ravi@example.com', true, 403)
      })
      expect(await processMail(db, 'm1', { now: NOW, send })).toBe('failed')
      expect(item(docs)).toMatchObject({ reason: 'gmail_403' })
      expect(JSON.stringify(item(docs))).not.toMatch(/ravi@example\.com|abc\.def/)
      expect(docs.get('lead_activities/mail-m1')).toBeUndefined()
    })
    it('a transient error requeues with backoff, then counts the day only once', async () => {
      const { docs, db } = setup()
      const send = vi.fn()
      send.mockRejectedValueOnce(new CalendarError('busy', false, 503)).mockResolvedValue('gm-2')
      expect(await processMail(db, 'm1', { now: NOW, send })).toBe('queued')
      expect(item(docs)).toMatchObject({ reason: 'retry', attempts: 1, sendAfter: NOW + BACKOFF_SECONDS[0] * 1000, reserved: true })
      expect(await processMail(db, 'm1', { now: NOW + 1000, send })).toBeNull()
      expect(await processMail(db, 'm1', { now: NOW + 61_000, send })).toBe('sent')
      expect(docs.get(`mail_stats/${TODAY}`)).toEqual({ count: 1 })
    })
    it('an unknown error is retried, and gives up after the last backoff', async () => {
      const { docs, db } = setup({ item: { attempts: BACKOFF_SECONDS.length } })
      const send = vi.fn(async () => {
        throw new Error('socket hang up')
      })
      expect(await processMail(db, 'm1', { now: NOW, send })).toBe('failed')
      expect(item(docs).reason).toBe('retries_exhausted')
    })
  })
})

describe('processMail without a lead', () => {
  const customerMail = { leadId: undefined, customerId: 'C1', to: 'Buyer@Example.com', attachment: { path: 'crm-documents/B1/demand-x.pdf', filename: 'demand.pdf' } }
  it('sends to the customer with the PDF attached, from the company sender, with no unsubscribe header or lead activity', async () => {
    const { docs, db, send } = setup({ lead: null, item: customerMail })
    expect(await processMail(db, 'm1', { now: NOW, send })).toBe('sent')
    const [from, to, , , attachments, options] = send.mock.calls[0] as [string, string, string, string, { filename: string; contentType: string }[], { headers?: unknown }]
    expect([from, to]).toEqual(['info@sterlitee.com', 'buyer@example.com'])
    expect(attachments).toMatchObject([{ filename: 'demand.pdf', contentType: 'application/pdf' }])
    expect(options.headers).toBeUndefined()
    expect(item(docs).status).toBe('sent')
    expect([...docs.keys()].some(path => path.startsWith('lead_activities/'))).toBe(false)
  })
  it('fails without a customer and an address', async () => {
    const { docs, db, send } = setup({ lead: null, item: { ...customerMail, to: undefined } })
    expect(await processMail(db, 'm1', { now: NOW, send })).toBe('failed')
    expect(item(docs).reason).toBe('no_recipient')
    expect(send).not.toHaveBeenCalled()
  })
})

describe('flushMail', () => {
  it('sends due items, skips future ones and recovers stuck ones', async () => {
    const { docs, db, send } = setup({
      extra: {
        'mail_outbox/future': { leadId: 'L1', category: 'utility', subject: 's', body: 'b', context: blankContext(), status: 'queued', sendAfter: NOW + 99_999 },
        'mail_outbox/stuck': { leadId: 'L1', category: 'utility', subject: 's', body: 'b', context: blankContext(), status: 'sending', claimedAt: NOW - 11 * 60_000 },
      },
    })
    expect(await flushMail(db, { now: NOW, send })).toBe(1)
    expect(docs.get('mail_outbox/future')).toMatchObject({ status: 'queued' })
    // recovered stuck items go back to the queue with a backoff, not straight out
    expect(docs.get('mail_outbox/stuck')).toMatchObject({ status: 'queued', reason: 'retry', sendAfter: NOW + BACKOFF_SECONDS[0] * 1000 })
    expect(await flushMail(db, { now: NOW + 61_000, send })).toBe(1)
    expect(docs.get('mail_outbox/stuck')).toMatchObject({ status: 'sent' })
    expect(item(docs).status).toBe('sent')
  })
})

describe('scrubMail', () => {
  it('removes addresses and bearer tokens and caps length', () => {
    expect(scrubMail('Bearer x.y.z to a@b.co failed')).toBe('Bearer [token] to [address] failed')
    expect(scrubMail('x'.repeat(1000))).toHaveLength(300)
  })
  it('signUnsubscribe tokens never contain a plain address', () => {
    expect(signUnsubscribe('k', { email: 'ravi@example.com', leadId: 'L1' })).not.toContain('@')
  })
})
