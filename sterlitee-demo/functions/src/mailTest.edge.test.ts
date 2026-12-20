import { describe, expect, it, vi } from 'vitest'
import type { CallableRequest } from 'firebase-functions/v2/https'
import { CalendarError } from './calendarApi'
import { DELEGATION_MESSAGE, runMailTest } from './mailTest'
import { DEFAULT_MAIL } from './mailSettings'
import { makeDb } from './waFakeDb.testutil'

// E5a edge cases for the mailTest callable: who may call it, where the mail goes, how failures read.
const NOW = Date.parse('2026-12-21T04:30:00Z')
type Token = { email?: unknown; email_verified?: unknown; firebase?: { sign_in_provider: string } }
const request = (token: Token | null, data: unknown) => ({ auth: token ? { uid: 'u1', token } : undefined, data }) as unknown as CallableRequest<unknown>
const asUser = (email: string, data: unknown) => request({ email, email_verified: true }, data)

const baseDocs = (): [string, Record<string, unknown>][] => [
  ['allowlist/admin@sterlitee.com', { role: 'admin' }],
  ['allowlist/exec@sterlitee.com', { role: 'executive' }],
  ['allowlist/manager@sterlitee.com', { role: 'manager' }],
  ['allowlist/mkt@sterlitee.com', { role: 'marketing' }],
  ['allowlist/hr@sterlitee.com', { role: 'hr' }],
  ['allowlist/desk@sterlitee.com', { role: 'gre-desk' }],
  ['shared_documents/crm_settings', { doc: { permissions: { marketingRoles: ['marketing', 'manager'] }, mail: { sender: 'sales@sterlitee.com', senderName: 'Sales', replyTo: 'reply@sterlitee.com', dailyCap: 50 } } }],
  ['mail_stats/2026-12-21', { count: 7 }],
]
const dbWith = (overrides: [string, Record<string, unknown> | undefined][] = []) => {
  const docs = new Map(baseDocs())
  for (const [path, value] of overrides) if (value === undefined) docs.delete(path); else docs.set(path, value)
  return makeDb(docs).db as never
}
const okSend = () => vi.fn().mockResolvedValue('msg-1')

describe('mailTest access: admin only (AC: "calls mailTest (admin only)")', () => {
  it.each(['exec@sterlitee.com', 'manager@sterlitee.com', 'mkt@sterlitee.com', 'hr@sterlitee.com'])('denies %s, a non-admin (marketing roles included), without sending', async email => {
    const send = okSend()
    await expect(runMailTest(dbWith(), asUser(email, { action: 'send' }), send, NOW)).rejects.toMatchObject({ code: 'permission-denied' })
    expect(send).not.toHaveBeenCalled()
  })

  it('denies non-admins the status action too', async () => {
    await expect(runMailTest(dbWith(), asUser('mkt@sterlitee.com', { action: 'status' }), okSend(), NOW)).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('denies a GRE desk account', async () => {
    const send = okSend()
    await expect(runMailTest(dbWith(), request({ email: 'desk@sterlitee.com', email_verified: true, firebase: { sign_in_provider: 'custom' } }, { action: 'send' }), send, NOW)).rejects.toMatchObject({ code: 'permission-denied' })
    expect(send).not.toHaveBeenCalled()
  })

  it('rejects an admin whose email is not verified', async () => {
    const send = okSend()
    await expect(runMailTest(dbWith(), request({ email: 'admin@sterlitee.com', email_verified: false }, { action: 'send' }), send, NOW)).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(runMailTest(dbWith(), request({ email: 'admin@sterlitee.com', email_verified: 'true' }, { action: 'send' }), send, NOW)).rejects.toMatchObject({ code: 'unauthenticated' })
    expect(send).not.toHaveBeenCalled()
  })

  it('rejects a call with no auth or no email', async () => {
    await expect(runMailTest(dbWith(), request(null, { action: 'send' }), okSend(), NOW)).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(runMailTest(dbWith(), request({ email_verified: true }, { action: 'send' }), okSend(), NOW)).rejects.toMatchObject({ code: 'unauthenticated' })
  })

  it('rejects a verified user who is not on the invite list', async () => {
    await expect(runMailTest(dbWith(), asUser('stranger@sterlitee.com', { action: 'send' }), okSend(), NOW)).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('an allowlist entry with a non-string role is not admin', async () => {
    const send = okSend()
    await expect(runMailTest(dbWith([['allowlist/odd@sterlitee.com', { role: ['admin'] }]]), asUser('odd@sterlitee.com', { action: 'send' }), send, NOW)).rejects.toMatchObject({ code: 'permission-denied' })
    expect(send).not.toHaveBeenCalled()
  })
})

describe('mailTest send: only to the caller (AC: "sends to the caller")', () => {
  it('ignores to, cc, bcc and email fields in the request', async () => {
    const send = okSend()
    const result = await runMailTest(dbWith(), asUser('admin@sterlitee.com', { action: 'send', to: 'victim@else.com', cc: ['x@else.com'], bcc: 'y@else.com', email: 'z@else.com' }), send, NOW)
    expect(result).toEqual({ sentTo: 'admin@sterlitee.com' })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][1]).toBe('admin@sterlitee.com')
    expect(JSON.stringify(send.mock.calls[0])).not.toMatch(/else\.com/)
  })

  it('normalises the caller email (case and spaces) before sending', async () => {
    const send = okSend()
    const result = await runMailTest(dbWith(), asUser('  ADMIN@Sterlitee.com ', { action: 'send' }), send, NOW)
    expect(result).toEqual({ sentTo: 'admin@sterlitee.com' })
    expect(send.mock.calls[0][1]).toBe('admin@sterlitee.com')
  })

  it('sends from the saved sender with its name and reply-to', async () => {
    const send = okSend()
    await runMailTest(dbWith(), asUser('admin@sterlitee.com', { action: 'send' }), send, NOW)
    expect(send.mock.calls[0][0]).toBe('sales@sterlitee.com')
    expect(send.mock.calls[0][5]).toEqual({ fromName: 'Sales', replyTo: 'reply@sterlitee.com' })
    expect(send.mock.calls[0][4]).toEqual([])
  })

  it('a stored non-company sender is replaced by the default sender (typed gmail sender never sends)', async () => {
    const send = okSend()
    await runMailTest(dbWith([['shared_documents/crm_settings', { doc: { mail: { sender: 'boss@gmail.com', senderName: 'Boss' } } }]]), asUser('admin@sterlitee.com', { action: 'send' }), send, NOW)
    expect(send.mock.calls[0][0]).toBe(DEFAULT_MAIL.sender)
    expect(send.mock.calls[0][0]).toBe('info@sterlitee.com')
  })

  it('a look-alike domain is not accepted as the sender', async () => {
    const send = okSend()
    await runMailTest(dbWith([['shared_documents/crm_settings', { doc: { mail: { sender: 'info@sterlitee.com.evil.io' } } }]]), asUser('admin@sterlitee.com', { action: 'send' }), send, NOW)
    expect(send.mock.calls[0][0]).toBe('info@sterlitee.com')
  })

  it('no reply-to option is passed when none is saved', async () => {
    const send = okSend()
    await runMailTest(dbWith([['shared_documents/crm_settings', { doc: { mail: { sender: 'sales@sterlitee.com', senderName: 'Sales' } } }]]), asUser('admin@sterlitee.com', { action: 'send' }), send, NOW)
    expect(send.mock.calls[0][5]).toEqual({ fromName: 'Sales' })
  })

  it('works when the settings document does not exist yet (defaults)', async () => {
    const send = okSend()
    await runMailTest(dbWith([['shared_documents/crm_settings', undefined]]), asUser('admin@sterlitee.com', { action: 'send' }), send, NOW)
    expect(send.mock.calls[0][0]).toBe('info@sterlitee.com')
  })
})

describe('mailTest errors (AC: 401/403 -> delegation message; others generic)', () => {
  const failWith = async (error: unknown) => {
    const send = vi.fn().mockRejectedValue(error)
    return runMailTest(dbWith(), asUser('admin@sterlitee.com', { action: 'send' }), send, NOW).then(() => { throw new Error('expected a rejection') }, (failure: { code: string; message: string }) => failure)
  }

  it.each([401, 403])('a CalendarError with status %i gives the delegation message', async status => {
    const failure = await failWith(new CalendarError('Calendar access denied for sales@sterlitee.com: unauthorized_client', true, status))
    expect(failure).toMatchObject({ code: 'failed-precondition', message: DELEGATION_MESSAGE })
  })

  it('a numeric-string status "403" is treated like 403', async () => {
    expect(await failWith(Object.assign(new Error('x'), { status: '403' }))).toMatchObject({ message: DELEGATION_MESSAGE })
  })

  it.each([400, 404, 429, 500, 503, 0])('status %i is generic and does not leak the error text', async status => {
    const failure = await failWith(new CalendarError('Sending the email: secret-token-123 sales@sterlitee.com', status < 500 && status !== 429, status))
    expect(failure.code).toBe('internal')
    expect(failure.message).not.toMatch(/secret-token-123/)
    expect(failure.message).not.toBe(DELEGATION_MESSAGE)
  })

  it('a thrown string or an error with no status is generic', async () => {
    expect((await failWith('boom secret')).message).not.toMatch(/secret/)
    expect((await failWith({ message: 'leaky detail' })).message).not.toMatch(/leaky/)
  })

  // Documents the AC as written: any 403 reads as delegation, so a Gmail rate-limit 403 does too.
  it('a 403 rate-limit error also reads as the delegation message (AC wording, may mislead)', async () => {
    expect(await failWith(new CalendarError('Sending the email: userRateLimitExceeded', false, 403))).toMatchObject({ message: DELEGATION_MESSAGE })
  })
})

describe('mailTest status (AC: "today\'s sent count against the cap")', () => {
  it('returns 0 sent when there is no stats document for today', async () => {
    const send = okSend()
    expect(await runMailTest(dbWith([['mail_stats/2026-12-21', undefined]]), asUser('admin@sterlitee.com', { action: 'status' }), send, NOW)).toEqual({ sentToday: 0, dailyCap: 50 })
    expect(send).not.toHaveBeenCalled()
  })

  it('returns 0 when the stats document has no count', async () => {
    expect(await runMailTest(dbWith([['mail_stats/2026-12-21', {}]]), asUser('admin@sterlitee.com', { action: 'status' }), okSend(), NOW)).toEqual({ sentToday: 0, dailyCap: 50 })
  })

  it('uses the default cap when mail settings are missing', async () => {
    const result = await runMailTest(dbWith([['shared_documents/crm_settings', undefined]]), asUser('admin@sterlitee.com', { action: 'status' }), okSend(), NOW)
    expect(result.dailyCap).toBe(DEFAULT_MAIL.dailyCap)
  })

  it('picks the stats document by the India date (before and after IST midnight)', async () => {
    const db = dbWith([['mail_stats/2026-12-20', { count: 3 }], ['mail_stats/2026-12-21', { count: 9 }]])
    const before = Date.parse('2026-12-20T18:29:59Z')
    const after = Date.parse('2026-12-20T18:30:00Z')
    expect(await runMailTest(db, asUser('admin@sterlitee.com', { action: 'status' }), okSend(), before)).toMatchObject({ sentToday: 3 })
    expect(await runMailTest(db, asUser('admin@sterlitee.com', { action: 'status' }), okSend(), after)).toMatchObject({ sentToday: 9 })
  })

  it('a numeric-string count is read as a number', async () => {
    expect(await runMailTest(dbWith([['mail_stats/2026-12-21', { count: '12' }]]), asUser('admin@sterlitee.com', { action: 'status' }), okSend(), NOW)).toMatchObject({ sentToday: 12 })
  })

  // BUG (low): mailTest.ts:21 Number(stats?.count ?? 0) turns a malformed count into NaN, shown as "Sent today: NaN of 50".
  it('a malformed count still gives a finite number', async () => {
    const result = await runMailTest(dbWith([['mail_stats/2026-12-21', { count: 'lots' }]]), asUser('admin@sterlitee.com', { action: 'status' }), okSend(), NOW)
    expect(Number.isFinite(result.sentToday)).toBe(true)
  })
})

describe('mailTest actions', () => {
  it.each([undefined, null, {}, { action: '' }, { action: 'SEND' }, { action: 'Status' }, { action: 'delete' }])('rejects %j as an unknown action without sending', async data => {
    const send = okSend()
    await expect(runMailTest(dbWith(), asUser('admin@sterlitee.com', data), send, NOW)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(send).not.toHaveBeenCalled()
  })
})
