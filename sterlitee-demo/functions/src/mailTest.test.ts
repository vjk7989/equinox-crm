import { describe, expect, it, vi } from 'vitest'
import type { CallableRequest } from 'firebase-functions/v2/https'
import { DELEGATION_MESSAGE, runMailTest } from './mailTest'
import { makeDb } from './waFakeDb.testutil'

const NOW = Date.parse('2026-12-21T04:30:00Z')
const request = (email: string, data: unknown) => ({ auth: { token: { email, email_verified: true } }, data }) as unknown as CallableRequest<unknown>
const db = () => makeDb(new Map<string, Record<string, unknown>>([
  ['allowlist/admin@sterlitee.com', { role: 'admin' }],
  ['allowlist/exec@sterlitee.com', { role: 'executive' }],
  ['shared_documents/crm_settings', { doc: { mail: { sender: 'sales@sterlitee.com', senderName: 'Sales', dailyCap: 50 } } }],
  ['mail_stats/2026-12-21', { count: 7 }],
])).db as never

describe('runMailTest', () => {
  it('sends only to the caller from the configured sender', async () => {
    const send = vi.fn().mockResolvedValue('id')
    const result = await runMailTest(db(), request('admin@sterlitee.com', { action: 'send', to: 'someone@else.com' }), send, NOW)
    expect(result).toEqual({ sentTo: 'admin@sterlitee.com' })
    expect(send.mock.calls[0][0]).toBe('sales@sterlitee.com')
    expect(send.mock.calls[0][1]).toBe('admin@sterlitee.com')
  })
  it('denies everyone but admins', async () => {
    const send = vi.fn()
    await expect(runMailTest(db(), request('exec@sterlitee.com', { action: 'send' }), send, NOW)).rejects.toMatchObject({ code: 'permission-denied' })
    expect(send).not.toHaveBeenCalled()
  })
  it('reports delegation problems for 401 and 403', async () => {
    for (const status of [401, 403]) {
      const send = vi.fn().mockRejectedValue(Object.assign(new Error('x'), { status }))
      await expect(runMailTest(db(), request('admin@sterlitee.com', { action: 'send' }), send, NOW)).rejects.toMatchObject({ message: DELEGATION_MESSAGE })
    }
  })
  it('does not leak other errors', async () => {
    const send = vi.fn().mockRejectedValue(new Error('token abc123 secret'))
    await expect(runMailTest(db(), request('admin@sterlitee.com', { action: 'send' }), send, NOW)).rejects.toSatisfy((error: Error) => !error.message.includes('abc123'))
  })
  it('returns today\'s count against the cap', async () => {
    expect(await runMailTest(db(), request('admin@sterlitee.com', { action: 'status' }), vi.fn(), NOW)).toEqual({ sentToday: 7, dailyCap: 50 })
  })
})
