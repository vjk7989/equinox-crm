import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFake } from './mcubeFake'

const fake = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => (fake.current as { db: unknown }).db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/v2/https', async importOriginal => ({ ...(await importOriginal<typeof import('firebase-functions/v2/https')>()), onCall: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'tok-SECRET-999' }) }))

import { startCall } from './mcubeCall'
import { placeMcubeCall, scrubSecret, tenDigits } from './mcubeLib'

const state = makeFake()
fake.current = state
const TOKEN = 'tok-SECRET-999'
const EXEC = 'exec@example.com'
const MGR = 'mgr@example.com'
const ADMIN = 'admin@example.com'

const request = (auth: Record<string, unknown> | null, data: unknown) => ({ ...(auth ? { auth: { token: auth } } : {}), data }) as never
const as = (email: string, data: unknown = { leadId: 'L1' }) => request({ email, email_verified: true }, data)
const errorOf = async (promise: Promise<unknown>): Promise<{ code: string; message: string }> => {
  try { await promise } catch (error) { return { code: String((error as { code?: string }).code ?? ''), message: (error as Error).message } }
  return { code: 'resolved', message: '' }
}
const reply = (status: number, json: () => Promise<unknown>) => vi.fn(async () => ({ ok: status < 400, status, json }))
const okFetch = () => reply(200, async () => ({ status: 'succ', msg: 'ok', callid: 'CID-1' }))
const sent = (fetcher: { mock: { calls: unknown[][] } }, index = 0) => JSON.parse((fetcher.mock.calls[index] as [string, { body: string }])[1].body)
const calls = () => [...state.docs.entries()].filter(([path]) => path.startsWith('crm_calls/'))

beforeEach(() => {
  state.docs.set(`allowlist/${EXEC}`, { role: 'executive' })
  state.docs.set(`allowlist/${MGR}`, { role: 'manager' })
  state.docs.set(`allowlist/${ADMIN}`, { role: 'admin' })
  state.docs.set('allowlist/hr@example.com', { role: 'hr' })
  state.docs.set('shared_documents/crm_settings', { doc: { telephony: { enabled: true, agents: { [EXEC]: '9000000001', [MGR]: '9000000002', [ADMIN]: '9000000003', 'info@sterlitee.com': '9000000004' } } } })
  state.docs.set('integrations/mcube', { webhookKey: 'k&y=1/+ ?' })
  state.docs.set('crm_leads/L1', { name: 'Asha', phone: '9876543210', exec: 'Exec', execEmail: EXEC })
  state.docs.set('crm_leads/L2', { name: 'Bo', phone: '9111111111', exec: 'Other', execEmail: 'other@example.com' })
})
afterEach(() => { state.reset(); vi.restoreAllMocks() })

describe('mcubeCall: who may call', () => {
  it('rejects a request with no auth, an auth token without email, or an unverified email', async () => {
    expect((await errorOf(startCall(state.db as never, request(null, { leadId: 'L1' }), TOKEN, okFetch()))).code).toBe('unauthenticated')
    expect((await errorOf(startCall(state.db as never, request({ email_verified: true }, { leadId: 'L1' }), TOKEN, okFetch()))).code).toBe('unauthenticated')
    expect((await errorOf(startCall(state.db as never, request({ email: '   ', email_verified: true }, { leadId: 'L1' }), TOKEN, okFetch()))).code).toBe('unauthenticated')
    expect((await errorOf(startCall(state.db as never, request({ email: EXEC, email_verified: 'true' }, { leadId: 'L1' }), TOKEN, okFetch()))).code).toBe('unauthenticated')
  })

  it('a deactivated user (allowlist entry removed) cannot call even with a mapped number', async () => {
    state.docs.delete(`allowlist/${EXEC}`)
    const fetcher = okFetch()
    expect((await errorOf(startCall(state.db as never, as(EXEC), TOKEN, fetcher))).code).toBe('permission-denied')
    expect(fetcher).not.toHaveBeenCalled()
    expect(calls()).toHaveLength(0)
  })

  it('an hr user is refused; the owner counts as admin without an allowlist entry', async () => {
    expect((await errorOf(startCall(state.db as never, as('hr@example.com'), TOKEN, okFetch()))).code).toBe('permission-denied')
    const fetcher = okFetch()
    await startCall(state.db as never, as('INFO@Sterlitee.com', { leadId: 'L2' }), TOKEN, fetcher)
    expect(sent(fetcher).exenumber).toBe('9000000004')
  })

  it('an executive cannot call a lead owned by someone else, nor a lead with no owner', async () => {
    state.docs.set('crm_leads/L3', { name: 'Nobody', phone: '9222222222' })
    const fetcher = okFetch()
    expect((await errorOf(startCall(state.db as never, as(EXEC, { leadId: 'L2' }), TOKEN, fetcher))).code).toBe('permission-denied')
    expect((await errorOf(startCall(state.db as never, as(EXEC, { leadId: 'L3' }), TOKEN, fetcher))).code).toBe('permission-denied')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('email case and spaces in the token or on the lead do not block the owner', async () => {
    state.docs.set('crm_leads/L1', { name: 'Asha', phone: '9876543210', execEmail: '  Exec@Example.COM ' })
    const fetcher = okFetch()
    const result = await startCall(state.db as never, as(' EXEC@example.com '), TOKEN, fetcher)
    expect(result.ok).toBe(true)
    expect(sent(fetcher).exenumber).toBe('9000000001')
    expect(state.docs.get(`crm_calls/${result.callId}`)!.execEmail).toBe(EXEC)
  })

  it('admin and manager call any lead with their own agent number and the call is filed under them', async () => {
    const fetcher = okFetch()
    const result = await startCall(state.db as never, as(ADMIN, { leadId: 'L2' }), TOKEN, fetcher)
    expect(sent(fetcher).exenumber).toBe('9000000003')
    expect(state.docs.get(`crm_calls/${result.callId}`)).toMatchObject({ execEmail: ADMIN, exec: 'Other', leadId: 'L2' })
  })
})

describe('mcubeCall: input and preconditions', () => {
  it('rejects missing, blank, non-string and null lead ids', async () => {
    for (const data of [null, {}, { leadId: '' }, { leadId: '   ' }, { leadId: 42 }, { leadId: ['L1'] }, 'L1']) {
      expect((await errorOf(startCall(state.db as never, as(EXEC, data), TOKEN, okFetch()))).code).toBe('invalid-argument')
    }
  })

  it('trims the lead id', async () => {
    const result = await startCall(state.db as never, as(EXEC, { leadId: ' L1 ' }), TOKEN, okFetch())
    expect(state.docs.get(`crm_calls/${result.callId}`)!.leadId).toBe('L1')
  })

  it('telephony disabled, missing or damaged settings: nothing is written and MCube is not called', async () => {
    const fetcher = okFetch()
    for (const telephony of [{ enabled: false, agents: { [EXEC]: '9000000001' } }, { enabled: 'true', agents: { [EXEC]: '9000000001' } }, undefined, 'garbage']) {
      state.docs.set('shared_documents/crm_settings', { doc: { telephony } })
      const failure = await errorOf(startCall(state.db as never, as(EXEC), TOKEN, fetcher))
      expect(failure.code).toBe('failed-precondition')
      expect(failure.message).toMatch(/not switched on/)
    }
    state.docs.delete('shared_documents/crm_settings')
    expect((await errorOf(startCall(state.db as never, as(EXEC), TOKEN, fetcher))).code).toBe('failed-precondition')
    expect(fetcher).not.toHaveBeenCalled()
    expect(calls()).toHaveLength(0)
  })

  it('an agent with no number, or an invalid one, gets a friendly failed-precondition', async () => {
    for (const number of [undefined, '', '12345', '900000000', '90000000012', 'abcdefghij']) {
      state.docs.set('shared_documents/crm_settings', { doc: { telephony: { enabled: true, agents: number === undefined ? {} : { [EXEC]: number } } } })
      const failure = await errorOf(startCall(state.db as never, as(EXEC), TOKEN, okFetch()))
      expect(failure.code).toBe('failed-precondition')
      expect(failure.message).toMatch(/No MCube phone number/)
    }
  })

  it.each([
    ['+91 98765 43210', '9876543210'],
    ['+91-98765-43210', '9876543210'],
    ['09876543210', '9876543210'],
    ['0091 98765 43210', '9876543210'],
    ['919876543210', '9876543210'],
    ['98765 43210', '9876543210'],
    [' 9876543210 ', '9876543210'],
    ['(040) 2345-6789', '4023456789'],
    ['040 2345 6789', '4023456789'],
  ])('lead phone %j is sent to MCube as %s', async (phone, expected) => {
    state.docs.set('crm_leads/L1', { name: 'Asha', phone, execEmail: EXEC })
    const fetcher = okFetch()
    await startCall(state.db as never, as(EXEC), TOKEN, fetcher)
    expect(sent(fetcher).custnumber).toBe(expected)
  })

  it.each([['98765432101'], ['987654321'], [''], ['+1 415 555 0100 22'], ['91987654321'], ['not a phone']])('lead phone %j is refused before anything is written', async phone => {
    state.docs.set('crm_leads/L1', { name: 'Asha', phone, execEmail: EXEC })
    const fetcher = okFetch()
    const failure = await errorOf(startCall(state.db as never, as(EXEC), TOKEN, fetcher))
    expect(failure.code).toBe('failed-precondition')
    expect(failure.message).toMatch(/10-digit/)
    expect(fetcher).not.toHaveBeenCalled()
    expect(calls()).toHaveLength(0)
  })

  it('a lead whose phone is stored as a number is coerced to a string', async () => {
    state.docs.set('crm_leads/L1', { name: 'Asha', phone: 9876543210, execEmail: EXEC })
    expect(tenDigits(9876543210)).toBe('9876543210')
    const fetcher = okFetch()
    await startCall(state.db as never, as(EXEC), TOKEN, fetcher)
    expect(sent(fetcher).custnumber).toBe('9876543210')
  })
})

describe('mcubeCall: the MCube request', () => {
  it('HTTP_AUTHORIZATION carries the token byte for byte, including quotes, slashes and unicode', async () => {
    const odd = 'a"b\\c/d+e=f&g ñ✓'
    const fetcher = okFetch()
    await startCall(state.db as never, as(EXEC), odd, fetcher)
    const body = sent(fetcher)
    expect(body.HTTP_AUTHORIZATION).toBe(odd)
    expect(Object.keys(body).sort()).toEqual(['HTTP_AUTHORIZATION', 'custnumber', 'exenumber', 'refid', 'refurl'])
    expect((fetcher.mock.calls[0] as unknown as [string, { headers: Record<string, string> }])[1].headers['Content-Type']).toBe('application/json')
  })

  it('refurl carries the webhook key URL-encoded so it decodes back exactly', async () => {
    const fetcher = okFetch()
    await startCall(state.db as never, as(EXEC), TOKEN, fetcher)
    const refurl = new URL(sent(fetcher).refurl)
    expect(refurl.origin + refurl.pathname).toBe('https://asia-south1-regal-park-crm.cloudfunctions.net/mcubeEvent')
    expect(sent(fetcher).refurl).toBe('https://asia-south1-regal-park-crm.cloudfunctions.net/mcubeEvent?key=k%26y%3D1%2F%2B%20%3F')
    expect(refurl.searchParams.get('key')).toBe('k&y=1/+ ?')
    expect([...refurl.searchParams.keys()]).toEqual(['key'])
  })

  it('without a webhook key (missing, empty or non-string) refurl falls back to the documented default "1"', async () => {
    for (const value of [undefined, '', 123]) {
      state.docs.set('integrations/mcube', value === undefined ? {} : { webhookKey: value })
      state.docs.delete('crm_call_locks/exec%40example.com__L1')
      const fetcher = okFetch()
      await startCall(state.db as never, as(EXEC), TOKEN, fetcher)
      expect(sent(fetcher).refurl).toBe('1')
    }
  })

  it('refid is the id of the initiated crm_calls doc, which exists before MCube is asked', async () => {
    let seenAtFetch: unknown
    const fetcher = vi.fn(async (_url: string, init: { body: string }) => {
      seenAtFetch = state.docs.get(`crm_calls/${JSON.parse(init.body).refid}`)
      return { ok: true, status: 200, json: async () => ({ status: 'succ', callid: 'CID-9' }) }
    })
    const result = await startCall(state.db as never, as(EXEC), TOKEN, fetcher as never)
    expect(sent(fetcher as never).refid).toBe(result.callId)
    expect(seenAtFetch).toMatchObject({ status: 'initiated', direction: 'outbound', leadId: 'L1', customerNumber: '9876543210', agentNumber: '9000000001' })
    expect(state.docs.get(`crm_calls/${result.callId}`)!.mcubeCallId).toBe('CID-9')
  })

  it('pins double-click: two calls within seconds place two MCube calls and two initiated docs (no server-side dedupe)', async () => {
    const fetcher = okFetch()
    const [first, second] = await Promise.all([startCall(state.db as never, as(EXEC), TOKEN, fetcher), startCall(state.db as never, as(EXEC), TOKEN, fetcher)])
    expect(first.callId).not.toBe(second.callId)
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(calls()).toHaveLength(2)
  })

  it('a succ reply without callid still resolves ok and stores an empty mcubeCallId', async () => {
    const result = await startCall(state.db as never, as(EXEC), TOKEN, reply(200, async () => ({ status: 'succ' })) as never)
    expect(result.ok).toBe(true)
    expect(state.docs.get(`crm_calls/${result.callId}`)!.mcubeCallId).toBe('')
  })

  it('a numeric callid is stored as a string', async () => {
    const result = await startCall(state.db as never, as(EXEC), TOKEN, reply(200, async () => ({ status: 'succ', callid: 12345 })) as never)
    expect(state.docs.get(`crm_calls/${result.callId}`)!.mcubeCallId).toBe('12345')
  })
})

describe('mcubeCall: MCube failures', () => {
  const failingCases: Array<[string, ReturnType<typeof reply>, RegExp]> = [
    ['status fail with a message', reply(200, async () => ({ status: 'fail', msg: 'Executive number not registered' })), /Executive number not registered/],
    ['status fail without a message', reply(200, async () => ({ status: 'fail' })), /MCube error \(HTTP 200\)/],
    ['status "SUCC" in another case', reply(200, async () => ({ status: 'SUCC', callid: 'x' })), /MCube error/],
    ['a non-JSON reply', reply(200, async () => { throw new SyntaxError('Unexpected token < in JSON') }), /MCube error \(HTTP 200\)/],
    ['HTTP 500 with an HTML body', reply(500, async () => { throw new SyntaxError('bad json') }), /MCube error \(HTTP 500\)/],
    ['a JSON array reply', reply(200, async () => ['succ']), /MCube error/],
  ]

  it.each(failingCases)('%s marks the doc failed and throws unavailable', async (_label, fetcher, pattern) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const failure = await errorOf(startCall(state.db as never, as(EXEC), TOKEN, fetcher as never))
    expect(failure.code).toBe('unavailable')
    expect(failure.message).toMatch(pattern)
    expect(failure.message).toMatch(/^MCube could not start the call: /)
    const [[, doc]] = calls()
    expect(doc.status).toBe('failed')
    expect(String(doc.error)).toMatch(pattern)
  })

  it('a null reply body does not crash with a TypeError', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const failure = await errorOf(startCall(state.db as never, as(EXEC), TOKEN, reply(200, async () => null) as never))
    expect(failure.message).not.toMatch(/Cannot read properties/)
  })

  it('a timeout (AbortSignal fired) becomes a failed doc and an unavailable error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fetcher = vi.fn(async (_url: string, init: { signal: AbortSignal }) => {
      expect(init.signal.aborted).toBe(false)
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    })
    const failure = await errorOf(startCall(state.db as never, as(EXEC), TOKEN, fetcher as never))
    expect(failure.code).toBe('unavailable')
    expect(failure.message).toMatch(/timeout/)
    expect(calls()[0][1].status).toBe('failed')
  })

  it('a non-Error throw is still reported', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const failure = await errorOf(startCall(state.db as never, as(EXEC), TOKEN, vi.fn(async () => { throw 'raw string failure' }) as never))
    expect(failure.message).toContain('raw string failure')
  })

  it('a very long MCube message is capped at 300 chars in the stored error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await errorOf(startCall(state.db as never, as(EXEC), TOKEN, reply(200, async () => ({ status: 'fail', msg: 'x'.repeat(5000) })) as never))
    expect(String(calls()[0][1].error).length).toBeLessThanOrEqual(300)
  })

  it('the token never reaches logs, stored errors or the client message, raw or URL-encoded', async () => {
    const token = 'tok/with+special=chars&1'
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const messages = [`bad token ${token}`, `bad token ${encodeURIComponent(token)}`, `{"HTTP_AUTHORIZATION":"${token}"}`]
    for (const msg of messages) {
      const failure = await errorOf(startCall(state.db as never, as(EXEC), token, reply(200, async () => ({ status: 'fail', msg })) as never))
      expect(failure.message).not.toContain(token)
      expect(failure.message).not.toContain(encodeURIComponent(token))
    }
    const thrown = await errorOf(startCall(state.db as never, as(EXEC), token, vi.fn(async () => { throw new Error(`connect failed for ${token}`) }) as never))
    expect(thrown.message).toContain('***')
    const everything = JSON.stringify([[...state.docs.values()], log.mock.calls, warn.mock.calls, info.mock.calls])
    expect(everything).not.toContain(token)
    expect(everything).not.toContain(encodeURIComponent(token))
  })

  it('scrubSecret ignores an empty token instead of mangling the text', () => {
    expect(scrubSecret('hello', '')).toBe('hello')
    expect(scrubSecret('a tok b tok', 'tok')).toBe('a *** b ***')
  })

  it.each(['not-set', '', '  '])('the placeholder token %j is refused locally without calling MCube', async token => {
    const fetcher = okFetch()
    const failure = await errorOf(startCall(state.db as never, as(EXEC), token, fetcher))
    expect(fetcher).not.toHaveBeenCalled()
    expect(failure).toMatchObject({ code: 'failed-precondition' })
    expect(failure.message).toContain('not connected yet')
    expect(calls()).toHaveLength(0)
  })

  it('if storing mcubeCallId fails after MCube accepted, the call still succeeds', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const original = state.db.collection
    let failNext = true
    state.db.collection = ((name: string) => {
      const real = original(name)
      return {
        ...real,
        doc: (id?: string) => {
          const ref = real.doc(id)
          return { ...ref, update: async (data: Record<string, unknown>) => { if ('mcubeCallId' in data && failNext) { failNext = false; throw new Error('DEADLINE_EXCEEDED') } return ref.update(data) } }
        },
      }
    }) as never
    const fetcher = okFetch()
    const result = await startCall(state.db as never, as(EXEC), TOKEN, fetcher)
    state.db.collection = original
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(result.ok).toBe(true)
    expect(calls()[0][1].status).toBe('initiated')
  })
})

describe('placeMcubeCall direct', () => {
  it('posts to the documented URL with POST and a timeout signal', async () => {
    const fetcher = okFetch()
    await placeMcubeCall(TOKEN, { exenumber: '9000000001', custnumber: '9876543210', refurl: '1', refid: 'r1' }, fetcher)
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, { method: string; signal: AbortSignal }]
    expect(url).toBe('https://api.mcube.com/Restmcube-api/outbound-calls')
    expect(init.method).toBe('POST')
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })
})

describe('mcubeCall: double click and linking', () => {
  it('a second call by the same caller for the same lead within 30s is refused; another lead or caller is not', async () => {
    const fetcher = okFetch()
    await startCall(state.db as never, as(EXEC), TOKEN, fetcher)
    const again = await errorOf(startCall(state.db as never, as(EXEC), TOKEN, fetcher))
    expect(again.message).toBe('A call is already being placed')
    expect(fetcher).toHaveBeenCalledTimes(1)
    await startCall(state.db as never, as(MGR), TOKEN, fetcher)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('a failed MCube request releases the lock so the user can retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await errorOf(startCall(state.db as never, as(EXEC), TOKEN, reply(200, async () => ({ status: 'fail', msg: 'x' })) as never))
    await startCall(state.db as never, as(EXEC), TOKEN, okFetch())
  })

  it('a JSON null reply is a failure with the HTTP status', async () => {
    await expect(placeMcubeCall(TOKEN, { exenumber: '1', custnumber: '2', refurl: '1', refid: 'r' }, reply(200, async () => null) as never)).rejects.toThrow('MCube error (HTTP 200)')
  })

  it('merges into an MC- doc that arrived before mcubeCallId was stored', async () => {
    state.docs.set('crm_calls/MC-CID-1', { callId: 'CID-1', status: 'completed', leadId: '', activityWritten: true })
    const result = await startCall(state.db as never, as(EXEC), TOKEN, okFetch())
    expect(state.docs.get('crm_calls/MC-CID-1')).toMatchObject({ initiatedId: result.callId, leadId: 'L1', execEmail: EXEC })
    expect(state.docs.get(`crm_calls/${result.callId}`)).toMatchObject({ mcubeCallId: 'CID-1', mergedInto: 'MC-CID-1', status: 'completed' })
  })
})
