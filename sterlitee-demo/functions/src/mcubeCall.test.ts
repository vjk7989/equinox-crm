import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFake } from './mcubeFake'

const fake = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => (fake.current as { db: unknown }).db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/v2/https', async importOriginal => ({ ...(await importOriginal<typeof import('firebase-functions/v2/https')>()), onCall: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'tok-SECRET-999' }) }))

import { startCall } from './mcubeCall'
import { placeMcubeCall } from './mcubeLib'

const state = makeFake()
fake.current = state
const TOKEN = 'tok-SECRET-999'
const EXEC = 'exec@example.com'
const MGR = 'mgr@example.com'

const request = (email: string | null, data: unknown, verified = true) => ({ ...(email ? { auth: { token: { email, email_verified: verified } } } : {}), data }) as never
const codeOf = async (promise: Promise<unknown>) => {
  try { await promise } catch (error) { return String((error as { code?: string }).code ?? (error as Error).message) }
  return 'resolved'
}
const okFetch = () => vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ status: 'succ', msg: 'ok', callid: 'CID-1' }) }))
const bodyOf = (fetcher: ReturnType<typeof okFetch>) => JSON.parse((fetcher.mock.calls[0] as unknown as [string, { body: string }])[1].body)

beforeEach(() => {
  state.docs.set('allowlist/exec@example.com', { role: 'executive' })
  state.docs.set('allowlist/mgr@example.com', { role: 'manager' })
  state.docs.set('allowlist/acc@example.com', { role: 'accounts' })
  state.docs.set('shared_documents/crm_settings', { doc: { telephony: { enabled: true, agents: { [EXEC]: '9000000001', [MGR]: '+91 90000-00002' } } } })
  state.docs.set('integrations/mcube', { webhookKey: 'key 1' })
  state.docs.set('crm_leads/L1', { name: 'Asha', phone: '+91 98765-43210', exec: 'Exec', execEmail: EXEC })
})
afterEach(() => { state.reset(); vi.restoreAllMocks() })

describe('startCall', () => {
  it('rejects signed-out, unverified and wrongly-roled callers', async () => {
    expect(await codeOf(startCall(state.db as never, request(null, { leadId: 'L1' }), TOKEN, okFetch()))).toBe('unauthenticated')
    expect(await codeOf(startCall(state.db as never, request(EXEC, { leadId: 'L1' }, false), TOKEN, okFetch()))).toBe('unauthenticated')
    expect(await codeOf(startCall(state.db as never, request('acc@example.com', { leadId: 'L1' }), TOKEN, okFetch()))).toBe('permission-denied')
  })

  it('needs a lead and refuses a lead owned by someone else for an executive', async () => {
    expect(await codeOf(startCall(state.db as never, request(EXEC, {}), TOKEN, okFetch()))).toBe('invalid-argument')
    expect(await codeOf(startCall(state.db as never, request(EXEC, { leadId: 'nope' }), TOKEN, okFetch()))).toBe('not-found')
    state.docs.set('crm_leads/L2', { name: 'Bo', phone: '9111111111', execEmail: 'x@example.com' })
    expect(await codeOf(startCall(state.db as never, request(EXEC, { leadId: 'L2' }), TOKEN, okFetch()))).toBe('permission-denied')
  })

  it('lets a manager call any lead using their own agent number', async () => {
    const fetcher = okFetch()
    await startCall(state.db as never, request(MGR, { leadId: 'L1' }), TOKEN, fetcher)
    expect(bodyOf(fetcher).exenumber).toBe('9000000002')
  })

  it('fails when telephony is off, the agent has no number, or the lead phone is bad', async () => {
    state.docs.set('allowlist/new@example.com', { role: 'executive' })
    state.docs.set('crm_leads/L3', { name: 'N', phone: '12345', execEmail: EXEC })
    state.docs.set('crm_leads/L4', { name: 'N', phone: '9111111111', execEmail: 'new@example.com' })
    const fetcher = okFetch()
    expect(await codeOf(startCall(state.db as never, request(EXEC, { leadId: 'L3' }), TOKEN, fetcher))).toBe('failed-precondition')
    expect(await codeOf(startCall(state.db as never, request('new@example.com', { leadId: 'L4' }), TOKEN, fetcher))).toBe('failed-precondition')
    state.docs.set('shared_documents/crm_settings', { doc: { telephony: { enabled: false, agents: { [EXEC]: '9000000001' } } } })
    expect(await codeOf(startCall(state.db as never, request(EXEC, { leadId: 'L1' }), TOKEN, fetcher))).toBe('failed-precondition')
    expect(fetcher).not.toHaveBeenCalled()
    expect([...state.docs.keys()].some(path => path.startsWith('crm_calls/'))).toBe(false)
  })

  it('stores the failure and surfaces the MCube message without the token', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ status: 'fail', msg: `Invalid token ${TOKEN}` }) }))
    const message = String(await startCall(state.db as never, request(EXEC, { leadId: 'L1' }), TOKEN, fetcher as never).catch(error => (error as Error).message))
    expect(message).toContain('Invalid token ***')
    expect(message).not.toContain(TOKEN)
    const call = [...state.docs.entries()].find(([path]) => path.startsWith('crm_calls/'))![1]
    expect(call.status).toBe('failed')
    expect(JSON.stringify([...state.docs.values()])).not.toContain(TOKEN)
    expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN)
  })

  it('treats a network error as a failure too, with a 10 second timeout signal', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fetcher = vi.fn(async () => { throw new Error(`socket hang up ${TOKEN}`) })
    await expect(placeMcubeCall(TOKEN, { exenumber: '1', custnumber: '2', refurl: '1', refid: 'r' }, fetcher as never)).rejects.toThrow('socket hang up ***')
    expect(((fetcher.mock.calls[0] as unknown as [string, { signal: AbortSignal }])[1]).signal).toBeInstanceOf(AbortSignal)
  })

  it('success posts the documented body and stores mcubeCallId', async () => {
    const fetcher = okFetch()
    const result = await startCall(state.db as never, request(EXEC, { leadId: 'L1' }), TOKEN, fetcher)
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, { method: string }]
    expect(url).toBe('https://api.mcube.com/Restmcube-api/outbound-calls')
    expect(init.method).toBe('POST')
    expect(bodyOf(fetcher)).toEqual({
      HTTP_AUTHORIZATION: TOKEN, exenumber: '9000000001', custnumber: '9876543210', refid: result.callId,
      refurl: 'https://asia-south1-regal-park-crm.cloudfunctions.net/mcubeEvent?key=key%201',
    })
    const call = state.docs.get(`crm_calls/${result.callId}`)!
    expect(call).toMatchObject({ leadId: 'L1', lead: 'Asha', exec: 'Exec', execEmail: EXEC, direction: 'outbound', status: 'initiated', mcubeCallId: 'CID-1' })
    expect(result.ok).toBe(true)
  })
})
