import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import type { Firestore } from 'firebase-admin/firestore'
import { makeDb } from './waFakeDb.testutil'

const actor = { current: { email: 'a@x.com', isAdmin: true, isHr: true, role: 'admin' } }
vi.mock('./hr/auth', () => ({ requireActor: async () => actor.current }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }))
vi.mock('firebase-functions/v2/https', async importOriginal => ({ ...(await importOriginal<typeof import('firebase-functions/v2/https')>()), onCall: (handler: unknown) => handler }))

import { sendManual } from './waManual'

const sha = (value: string) => createHash('sha1').update(value).digest('hex')
const NOW = Date.parse('2026-12-19T10:00:00Z')
const HOUR = 3600_000
const template = { id: 't1', name: 'Hello', channel: 'whatsapp', body: 'Hi {{name}}', api: { enabled: true, name: 'hello_tpl', language: 'en', category: 'utility' } }
let docs: Map<string, Record<string, unknown>>

// The fake db structuredClones docs, which cannot hold a Timestamp, so { __ts: ms } is revived on read.
const revive = (value: unknown): unknown => {
  if (value && typeof value === 'object' && '__ts' in value) {
    const ms = (value as { __ts: number }).__ts
    return { toMillis: () => ms, toDate: () => new Date(ms) }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, revive(v)]))
  return value
}
const dbOf = () => {
  const base = makeDb(docs).db as unknown as Record<string, unknown> & { doc: (path: string) => Record<string, unknown> & { get: () => Promise<{ data: () => unknown }> } }
  return {
    ...base,
    doc: (path: string) => {
      const ref = base.doc(path)
      return { ...ref, get: async () => { const snap = await ref.get(); return { ...snap, data: () => revive(snap.data()) } } }
    },
  } as unknown as Firestore
}
const call = (data: unknown, now = NOW) => sendManual(dbOf(), { data } as never, now)
const lead = () => docs.get('crm_leads/L1')!
const outbox = () => [...docs.entries()].filter(([path]) => path.startsWith('wa_outbox/'))
const asExec = (email = 'exec@x.com') => { actor.current = { email, isAdmin: false, isHr: false, role: 'executive' } }

beforeEach(() => {
  actor.current = { email: 'a@x.com', isAdmin: true, isHr: true, role: 'admin' }
  docs = new Map<string, Record<string, unknown>>([
    ['shared_documents/crm_settings', { doc: { whatsapp: { enabled: true } } }],
    ['shared_documents/templates', { doc: { templates: [
      template,
      { ...template, id: 'tOff', api: { enabled: false, name: 'x' } },
      { ...template, id: 'tSms', channel: 'sms' },
      { ...template, id: 'tNoName', api: { enabled: true, name: '' } },
      { ...template, id: 'tStrEnabled', api: { enabled: 'true', name: 'x' } },
    ] } }],
    ['crm_leads/L1', { name: 'Ravi Kumar', phone: '9876543210', execEmail: 'exec@x.com', waLastInboundAt: new Date(NOW - HOUR).toISOString() }],
    ['crm_leads/L2', { name: 'Sita', phone: '9876500000', execEmail: 'other@x.com', waLastInboundAt: new Date(NOW - HOUR).toISOString() }],
  ])
})
afterEach(() => vi.restoreAllMocks())

describe('sendManual permissions', () => {
  it('an executive matches their lead when execEmail differs in case and surrounding spaces', async () => {
    lead().execEmail = '  EXEC@X.Com  '
    asExec('exec@x.com') // requireActor already lower-cases and trims the caller
    await expect(call({ leadId: 'L1', text: 'hi' })).resolves.toHaveProperty('outboxId')
  })
  it('an executive is denied a lead with no execEmail', async () => {
    delete lead().execEmail
    asExec()
    await expect(call({ leadId: 'L1', text: 'hi' })).rejects.toMatchObject({ code: 'permission-denied' })
    lead().execEmail = ''
    await expect(call({ leadId: 'L1', text: 'hi' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('an executive is denied when execEmail is a non-string', async () => {
    lead().execEmail = ['exec@x.com']
    asExec()
    await expect(call({ leadId: 'L1', text: 'hi' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('admin and manager may act on a lead they are not assigned', async () => {
    await expect(call({ leadId: 'L2', text: 'hi' })).resolves.toHaveProperty('outboxId')
    actor.current = { email: 'm@x.com', isAdmin: false, isHr: false, role: 'manager' }
    await expect(call({ leadId: 'L2', text: 'hi' })).resolves.toHaveProperty('outboxId')
  })
  it.each(['hr', 'viewer', 'marketer', '', 'Admin', 'gre-desk'])('role %j is denied before any read', async role => {
    actor.current = { email: 'exec@x.com', isAdmin: false, isHr: false, role }
    await expect(call({ leadId: 'NOPE', text: 'hi' })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(outbox()).toHaveLength(0)
  })
  it('order used: role -> leadId -> lead exists -> ownership -> enabled', async () => {
    docs.set('shared_documents/crm_settings', { doc: { whatsapp: { enabled: false } } })
    asExec()
    // Ownership is checked before the switch, so a disabled WhatsApp does not reveal a foreign lead.
    await expect(call({ leadId: 'L2', text: 'hi' })).rejects.toMatchObject({ code: 'permission-denied' })
    // A missing lead looks the same as a foreign one to an executive, so lead ids cannot be probed.
    await expect(call({ leadId: 'GHOST', text: 'hi' })).rejects.toMatchObject({ code: 'permission-denied', message: 'This lead is not assigned to you' })
    actor.current = { email: 'a@x.com', isAdmin: true, isHr: true, role: 'admin' }
    await expect(call({ leadId: 'GHOST', text: 'hi' })).rejects.toMatchObject({ code: 'not-found' })
    asExec()
    await expect(call({ leadId: 'L1', text: 'hi' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

describe('sendManual leadId', () => {
  it.each([[''], ['   '], [123], [null], [undefined], [{ id: 'L1' }], [['L1']]])('leadId %j is invalid-argument', async leadId => {
    await expect(call({ leadId, text: 'hi' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('missing request data is invalid-argument', async () => {
    await expect(sendManual(dbOf(), { data: null } as never, NOW)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('a padded leadId is trimmed to the real lead', async () => {
    const { outboxId } = await call({ leadId: ' L1 ', text: 'hi' })
    expect(docs.get(`wa_outbox/${outboxId}`)).toMatchObject({ leadId: 'L1' })
  })

  it('a leadId containing a slash is rejected as invalid-argument', async () => {
    await expect(call({ leadId: 'a/b', text: 'hi' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('a leadId with a slash cannot reach a subcollection doc', async () => {
    docs.set('crm_leads/L1/notes/x', { execEmail: 'exec@x.com', waLastInboundAt: new Date(NOW).toISOString() })
    await expect(call({ leadId: 'L1/notes/x', text: 'hi' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('sendManual leadId limits', () => {
  it('an over-long leadId is invalid-argument', async () => {
    await expect(call({ leadId: 'x'.repeat(1501), text: 'hi' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('a future waLastInboundAt within 5 minutes still counts as open', async () => {
    lead().waLastInboundAt = new Date(NOW + 4 * 60_000).toISOString()
    await expect(call({ leadId: 'L1', text: 'hi' })).resolves.toHaveProperty('outboxId')
  })
})

describe('sendManual 24-hour window', () => {
  it('exactly 24h ago is open, 24h + 1ms is closed (ISO string)', async () => {
    lead().waLastInboundAt = new Date(NOW - 24 * HOUR).toISOString()
    await expect(call({ leadId: 'L1', text: 'hi' })).resolves.toHaveProperty('outboxId')
    lead().waLastInboundAt = new Date(NOW - 24 * HOUR - 1).toISOString()
    await expect(call({ leadId: 'L1', text: 'hi' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('accepts a number in millis on both sides of the edge', async () => {
    lead().waLastInboundAt = NOW - 24 * HOUR
    await expect(call({ leadId: 'L1', text: 'hi' })).resolves.toHaveProperty('outboxId')
    lead().waLastInboundAt = NOW - 24 * HOUR - 1
    await expect(call({ leadId: 'L1', text: 'hi' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('accepts a Timestamp on both sides of the edge', async () => {
    lead().waLastInboundAt = { __ts: NOW - 24 * HOUR }
    await expect(call({ leadId: 'L1', text: 'hi' })).resolves.toHaveProperty('outboxId')
    lead().waLastInboundAt = { __ts: NOW - 24 * HOUR - 1 }
    await expect(call({ leadId: 'L1', text: 'hi' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it.each([['garbage'], [''], [null], [true], [{}], [['2026-12-19']]])('waLastInboundAt %j closes the window', async value => {
    lead().waLastInboundAt = value
    await expect(call({ leadId: 'L1', text: 'hi' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it.each([[NaN], [Infinity]])('a numeric %j waLastInboundAt closes the window', async value => {
    lead().waLastInboundAt = value
    await expect(call({ leadId: 'L1', text: 'hi' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('missing waLastInboundAt closes the window', async () => {
    delete lead().waLastInboundAt
    await expect(call({ leadId: 'L1', text: 'hi' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('a far-future waLastInboundAt does not open the window', async () => {
    lead().waLastInboundAt = new Date(NOW + 365 * 24 * HOUR).toISOString()
    await expect(call({ leadId: 'L1', text: 'hi' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('a template ignores the window', async () => {
    lead().waLastInboundAt = 'garbage'
    await expect(call({ leadId: 'L1', templateId: 't1' })).resolves.toHaveProperty('outboxId')
  })
})

describe('sendManual text', () => {
  it.each([['   '], ['\n\n\t'], ['\r\n '], ['\u00a0\u2003'], ['\ufeff']])('whitespace-only text %j is invalid-argument', async text => {
    await expect(call({ leadId: 'L1', text })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it.each([[undefined], [null], [42], [['hi']]])('non-string text %j is invalid-argument', async text => {
    await expect(call({ leadId: 'L1', text })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('zero-width-only text is invalid-argument', async () => {
    await expect(call({ leadId: 'L1', text: '\u200b\u200c\u200d\u2060' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('exactly 4096 characters is kept whole', async () => {
    const { outboxId } = await call({ leadId: 'L1', text: 'b'.repeat(4096) })
    expect(docs.get(`wa_outbox/${outboxId}`)!.text).toBe('b'.repeat(4096))
  })
  it('4097 characters is cut to 4096, text and body agree', async () => {
    const { outboxId } = await call({ leadId: 'L1', text: 'b'.repeat(4097) })
    const doc = docs.get(`wa_outbox/${outboxId}`)!
    expect((doc.text as string).length).toBe(4096)
    expect(doc.body).toBe(doc.text)
  })
  it('surrounding whitespace does not count toward the cap', async () => {
    const { outboxId } = await call({ leadId: 'L1', text: `   ${'b'.repeat(4096)}\n\n` })
    expect(docs.get(`wa_outbox/${outboxId}`)!.text).toBe('b'.repeat(4096))
  })
  it('emoji inside the cap is preserved', async () => {
    const { outboxId } = await call({ leadId: 'L1', text: ' नमस्ते 😀👍🏽 ' })
    expect(docs.get(`wa_outbox/${outboxId}`)!.text).toBe('नमस्ते 😀👍🏽')
  })

  it('cutting at the cap does not split a surrogate pair', async () => {
    const { outboxId } = await call({ leadId: 'L1', text: `${'b'.repeat(4095)}😀` })
    const text = docs.get(`wa_outbox/${outboxId}`)!.text as string
    const last = text.charCodeAt(text.length - 1)
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false)
  })
  it('the service doc has every required field', async () => {
    const { outboxId } = await call({ leadId: 'L1', text: 'hi', nonce: 'n' })
    expect(docs.get(`wa_outbox/${outboxId}`)).toEqual({ leadId: 'L1', category: 'service', text: 'hi', body: 'hi', dedupeKey: `manual:L1:a@x.com:${sha('n')}`, human: true, status: 'queued', sendAfter: 0, createdAt: NOW })
  })
})

describe('sendManual template', () => {
  it.each(['tOff', 'tSms', 'tNoName', 'tStrEnabled', 'missing'])('template %s is failed-precondition', async templateId => {
    await expect(call({ leadId: 'L1', templateId })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(outbox()).toHaveLength(0)
  })
  it('templateId and text together: the template wins and the text is dropped', async () => {
    const { outboxId } = await call({ leadId: 'L1', templateId: 't1', text: 'ignored' })
    const doc = docs.get(`wa_outbox/${outboxId}`)!
    expect(doc).toMatchObject({ category: 'utility', human: true, template: { name: 'hello_tpl' } })
    expect(doc.text).toBeUndefined()
  })
  it('a non-string templateId falls back to text', async () => {
    const { outboxId } = await call({ leadId: 'L1', templateId: 7, text: 'hi' })
    expect(docs.get(`wa_outbox/${outboxId}`)).toMatchObject({ category: 'service', text: 'hi' })
  })
  it('the template doc has status queued, sendAfter 0 and createdAt', async () => {
    const { outboxId } = await call({ leadId: 'L1', templateId: 't1' })
    expect(docs.get(`wa_outbox/${outboxId}`)).toMatchObject({ leadId: 'L1', status: 'queued', sendAfter: 0, createdAt: NOW })
  })
})

describe('sendManual nonce', () => {
  it('the same nonce with different text returns the first id and writes nothing new', async () => {
    const first = await call({ leadId: 'L1', text: 'one', nonce: 'k' })
    const second = await call({ leadId: 'L1', text: 'two', nonce: 'k' })
    expect(second).toEqual(first)
    expect(outbox()).toHaveLength(1)
    expect(docs.get(`wa_outbox/${first.outboxId}`)!.text).toBe('one')
  })
  it('the same nonce from two callers is not shared', async () => {
    const first = await call({ leadId: 'L1', text: 'hi', nonce: 'k' })
    actor.current = { email: 'm@x.com', isAdmin: false, isHr: false, role: 'manager' }
    const second = await call({ leadId: 'L1', text: 'hi', nonce: 'k' })
    expect(second.outboxId).not.toBe(first.outboxId)
    expect(outbox()).toHaveLength(2)
  })
  it('the same nonce on two leads is not shared', async () => {
    const first = await call({ leadId: 'L1', text: 'hi', nonce: 'k' })
    const second = await call({ leadId: 'L2', text: 'hi', nonce: 'k' })
    expect(second.outboxId).not.toBe(first.outboxId)
  })
  it('a nonce with slashes is hashed into a flat outbox id', async () => {
    const { outboxId } = await call({ leadId: 'L1', text: 'hi', nonce: 'a/b/../c' })
    expect(outboxId).toMatch(/^[0-9a-f]{40}$/)
    expect(docs.has(`wa_outbox/${outboxId}`)).toBe(true)
  })
  it('a nonce is trimmed, so padded and bare forms match', async () => {
    const first = await call({ leadId: 'L1', text: 'hi', nonce: 'k' })
    const second = await call({ leadId: 'L1', text: 'hi', nonce: '  k  ' })
    expect(second).toEqual(first)
  })
  it('a very long nonce is accepted', async () => {
    const { outboxId } = await call({ leadId: 'L1', text: 'hi', nonce: 'x'.repeat(100_000) })
    expect(docs.get(`wa_outbox/${outboxId}`)!.dedupeKey).toBe(`manual:L1:a@x.com:${sha('x'.repeat(100_000))}`)
  })

  it('two long nonces that differ after 80 characters are distinct sends', async () => {
    const first = await call({ leadId: 'L1', text: 'one', nonce: `${'x'.repeat(80)}A` })
    const second = await call({ leadId: 'L1', text: 'two', nonce: `${'x'.repeat(80)}B` })
    expect(second.outboxId).not.toBe(first.outboxId)
  })
  it('an empty or non-string nonce gets a fresh random key', async () => {
    const first = await call({ leadId: 'L1', text: 'hi', nonce: '' }, NOW)
    const second = await call({ leadId: 'L1', text: 'hi', nonce: 42 }, NOW + 1)
    expect(second.outboxId).not.toBe(first.outboxId)
    expect(docs.get(`wa_outbox/${first.outboxId}`)!.dedupeKey).toMatch(/^manual:L1:a@x\.com:[0-9a-f-]{36}$/)
  })

  it('two different texts with no nonce in the same millisecond are both queued', async () => {
    await call({ leadId: 'L1', text: 'one' }, NOW)
    await call({ leadId: 'L1', text: 'two' }, NOW)
    expect(outbox()).toHaveLength(2)
  })
  it('a create error other than ALREADY_EXISTS is rethrown', async () => {
    const base = dbOf() as unknown as { doc: (path: string) => Record<string, unknown> }
    const db = { ...base, doc: (path: string) => (path.startsWith('wa_outbox/') ? { ...base.doc(path), create: async () => { throw Object.assign(new Error('boom'), { code: 14 }) } } : base.doc(path)) } as unknown as Firestore
    await expect(sendManual(db, { data: { leadId: 'L1', text: 'hi' } } as never, NOW)).rejects.toThrow('boom')
  })
})

describe('sendManual personal data', () => {
  it('no error message or log carries the lead name, phone or execEmail', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => undefined))
    const messages: string[] = []
    const attempt = async (data: unknown) => { try { await call(data) } catch (error) { messages.push(String((error as Error).message)) } }
    asExec('nobody@x.com')
    await attempt({ leadId: 'L1', text: 'hi' })
    actor.current = { email: 'a@x.com', isAdmin: true, isHr: true, role: 'admin' }
    lead().waLastInboundAt = 'garbage'
    await attempt({ leadId: 'L1', text: 'hi' })
    await attempt({ leadId: 'L1', templateId: 'tOff' })
    await attempt({ leadId: 'GHOST', text: 'hi' })
    expect(messages).toHaveLength(4)
    for (const message of messages) expect(message).not.toMatch(/Ravi|9876543210|exec@x\.com/)
    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
  })
})
