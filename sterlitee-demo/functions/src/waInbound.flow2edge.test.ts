import { beforeEach, describe, expect, it, vi } from 'vitest'
import { signWebhook } from './graphFake'

type Data = Record<string, unknown>
type Ref = { path: string }

// In-memory Firestore: transactions buffer writes and commit when the callback resolves.
const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  let autoId = 0
  const at = (data: Data | undefined, field: string): unknown => field.split('.').reduce<unknown>((acc, key) => (acc as Data | undefined)?.[key], data)
  const snapshot = (path: string) => ({ exists: docs.has(path), id: path.split('/').pop(), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const patch = (path: string, data: Data) => {
    const next = structuredClone(docs.get(path) ?? {}) as Data
    for (const [key, value] of Object.entries(data)) {
      const parts = key.split('.')
      const last = parts.pop() as string
      const target = parts.reduce<Data>((acc, part) => (acc[part] = (acc[part] as Data) ?? {}) as Data, next)
      target[last] = value
    }
    docs.set(path, next)
  }
  const ref = (path: string) => ({
    path,
    get: async () => snapshot(path),
    set: async (data: Data, options?: { merge?: boolean }) => { docs.set(path, options?.merge ? { ...(docs.get(path) ?? {}), ...data } : data) },
    update: async (data: Data) => patch(path, data),
  })
  const query = (name: string, filters: [string, unknown][]): { where: (field: string, op: string, value: unknown) => unknown; get: () => Promise<unknown> } => ({
    where: (field: string, _op: string, value: unknown) => query(name, [...filters, [field, value]]),
    get: async () => ({
      docs: [...docs.entries()].filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([field, value]) => at(data, field) === value))
        .map(([path, data]) => ({ id: path.slice(name.length + 1), ref: ref(path), data: () => structuredClone(data) })),
    }),
  })
  const db = {
    fail: false,
    doc: (path: string) => ref(path),
    collection: (name: string) => ({ doc: (id?: string) => ref(`${name}/${id ?? `auto-${++autoId}`}`), ...query(name, []) }),
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
      if (db.fail) throw new Error('firestore down')
      const pending: Array<() => void> = []
      const tx = {
        get: async (target: { path?: string; get: () => Promise<unknown> }) => target.get(),
        set: (r: Ref, data: Data, options?: { merge?: boolean }) => pending.push(() => { docs.set(r.path, options?.merge ? { ...(docs.get(r.path) ?? {}), ...data } : data) }),
        create: (r: Ref, data: Data) => pending.push(() => { if (docs.has(r.path)) throw new Error('ALREADY_EXISTS'); docs.set(r.path, data) }),
        update: (r: Ref, data: Data) => pending.push(() => patch(r.path, data)),
        delete: (r: Ref) => pending.push(() => { docs.delete(r.path) }),
      }
      const result = await work(tx)
      pending.forEach(apply => apply())
      return result
    },
  }
  return { docs, db, reset: () => { docs.clear(); autoId = 0; db.fail = false } }
})

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/v2/https', () => ({ onRequest: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => APP_SECRET }) }))

import { waWebhook } from './waWebhook'

const APP_SECRET = 'app-secret-xyz'
const VERIFY = 'verify-token-0123'
const PHONE = '919108877007'
const KEY = '9108877007'

type Response = { statusCode: number; body: unknown }
const call = async (req: Data): Promise<Response> => {
  const response: Response = { statusCode: 0, body: undefined }
  const res = { status: (code: number) => { response.statusCode = code; return res }, json: (body: unknown) => { response.body = body }, send: (body: unknown) => { response.body = body }, type: () => res }
  await (waWebhook as unknown as (req: Data, res: unknown) => Promise<void>)(req, res)
  return response
}
const post = (body: unknown, signature?: string) => {
  const raw = Buffer.from(JSON.stringify(body))
  return call({ method: 'POST', body, rawBody: raw, query: {}, get: (name: string) => (name === 'x-hub-signature-256' ? (signature ?? signWebhook(raw, APP_SECRET)) : undefined) })
}
const wrap = (value: Data, field = 'messages') => ({ object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field, value }] }] })
const inbound = (message: Data) => wrap({ messages: [{ from: PHONE, timestamp: '1766000000', ...message }], contacts: [{ wa_id: PHONE, profile: { name: 'Meera' } }] })
const text = (id: string, body: string) => inbound({ id, type: 'text', text: { body } })
const status = (id: string, state: string, extra: Data = {}) => wrap({ statuses: [{ id, status: state, timestamp: '1766000100', ...extra }] })
const get = (path: string) => fake.docs.get(path)
const list = (prefix: string) => [...fake.docs.entries()].filter(([path]) => path.startsWith(prefix))

beforeEach(() => {
  fake.reset()
  fake.docs.set('integrations/whatsapp', { verifyToken: VERIFY })
  fake.docs.set('integrations/googleAds', { assignees: ['Asha', 'Ravi'] })
})

const tap = (id: string, button: unknown) => inbound({ id, type: 'button', button })
const pick = (id: string, interactive: unknown) => inbound({ id, type: 'interactive', interactive })
const activityOf = (wamid: string) => list('lead_activities/').map(([, data]) => data).find(data => (data.meta as Data).wamid === wamid)

describe('A1 edge: template quick-reply payloads', () => {
  it('a payload of exactly 200 characters is kept, 201 is dropped (both messages stored)', async () => {
    const at200 = 'n:' + 'a'.repeat(198)
    const at201 = 'n:' + 'a'.repeat(199)
    expect((await post(tap('b200', { payload: at200, text: 'T' }))).statusCode).toBe(200)
    expect((await post(tap('b201', { payload: at201, text: 'T' }))).statusCode).toBe(200)
    expect(get('wa_messages/b200')).toMatchObject({ replyId: at200 })
    expect(get('wa_messages/b201')).not.toHaveProperty('replyId')
    expect(activityOf('b200')?.meta).toMatchObject({ replyId: at200 })
    expect(activityOf('b201')?.meta).not.toHaveProperty('replyId')
  })

  it('an empty-string or whitespace payload adds no replyId to the message or the activity', async () => {
    await post(tap('be1', { payload: '', text: 'Call me back' }))
    await post(tap('be2', { payload: '   ', text: 'Call me back' }))
    for (const id of ['be1', 'be2']) {
      expect(get(`wa_messages/${id}`)).toMatchObject({ type: 'button', text: 'Call me back', replyTitle: 'Call me back' })
      expect(get(`wa_messages/${id}`)).not.toHaveProperty('replyId')
      expect(activityOf(id)?.meta).not.toHaveProperty('replyId')
    }
  })

  it('a payload with a slash anywhere is dropped but the message and activity remain', async () => {
    await post(tap('bs1', { payload: '/', text: 'X' }))
    await post(tap('bs2', { payload: 'n:visit/', text: 'X' }))
    for (const id of ['bs1', 'bs2']) {
      expect(get(`wa_messages/${id}`)).toBeDefined()
      expect(get(`wa_messages/${id}`)).not.toHaveProperty('replyId')
      expect(activityOf(id)).toBeDefined()
    }
  })

  it('surrounding whitespace is trimmed from the payload', async () => {
    await post(tap('bt', { payload: '  n:visit  ', text: ' Tour ' }))
    expect(get('wa_messages/bt')).toMatchObject({ replyId: 'n:visit', replyTitle: 'Tour', text: 'Tour' })
  })

  it('a unicode payload and title survive unchanged', async () => {
    await post(tap('bu', { payload: 'n:विज़िट-🏡', text: 'टूर बुक करें 🏡' }))
    expect(get('wa_messages/bu')).toMatchObject({ replyId: 'n:विज़िट-🏡', replyTitle: 'टूर बुक करें 🏡', text: 'टूर बुक करें 🏡' })
    expect(activityOf('bu')?.meta).toMatchObject({ replyId: 'n:विज़िट-🏡' })
  })

  it('a unicode payload over 200 UTF-16 units is dropped, the message kept', async () => {
    await post(tap('bu2', { payload: '🏡'.repeat(101), text: 'X' }))
    expect(get('wa_messages/bu2')).not.toHaveProperty('replyId')
    expect(get('wa_messages/bu2')).toMatchObject({ replyTitle: 'X' })
  })

  it('a missing button text stores an empty text and replyTitle, still keeps replyId and the activity', async () => {
    expect((await post(tap('bn', { payload: 'n:call' }))).statusCode).toBe(200)
    expect(get('wa_messages/bn')).toMatchObject({ type: 'button', text: '', replyId: 'n:call', replyTitle: '' })
    expect(activityOf('bn')).toMatchObject({ body: '', meta: { replyId: 'n:call' } })
  })

  it('a missing or malformed button object stores the message without replyId', async () => {
    await post(inbound({ id: 'bm1', type: 'button' }))
    await post(tap('bm2', 'not-an-object'))
    await post(tap('bm3', { payload: { nested: 'n:visit' }, text: 'X' }))
    await post(tap('bm4', null))
    for (const id of ['bm1', 'bm2', 'bm3', 'bm4']) {
      expect(get(`wa_messages/${id}`)).toMatchObject({ type: 'button', status: 'received' })
      expect(get(`wa_messages/${id}`)).not.toHaveProperty('replyId')
      expect(activityOf(id)).toBeDefined()
    }
  })

  it('a numeric payload is stringified', async () => {
    await post(tap('bnum', { payload: 42, text: 'X' }))
    expect(get('wa_messages/bnum')).toMatchObject({ replyId: '42' })
  })

  it('a replayed tap creates no second activity', async () => {
    await post(tap('br', { payload: 'n:visit', text: 'Tour' }))
    await post(tap('br', { payload: 'n:visit', text: 'Tour' }))
    expect(list('lead_activities/').filter(([, data]) => (data.meta as Data).wamid === 'br')).toHaveLength(1)
  })
})

describe('A1 edge: interactive replies', () => {
  it('button_reply ids reach the activity meta', async () => {
    await post(pick('ib', { type: 'button_reply', button_reply: { id: 'n:advisor', title: 'Residential advisor' } }))
    expect(get('wa_messages/ib')).toMatchObject({ replyId: 'n:advisor', replyTitle: 'Residential advisor', text: 'Residential advisor' })
    expect(activityOf('ib')?.meta).toMatchObject({ replyId: 'n:advisor', direction: 'in', wamid: 'ib', status: 'received' })
  })

  it('a list reply with a slash or overlong id keeps the message, without replyId', async () => {
    await post(pick('il1', { type: 'list_reply', list_reply: { id: 'n:a/b', title: 'A' } }))
    await post(pick('il2', { type: 'list_reply', list_reply: { id: 'x'.repeat(201), title: 'A' } }))
    for (const id of ['il1', 'il2']) {
      expect(get(`wa_messages/${id}`)).toMatchObject({ replyTitle: 'A' })
      expect(get(`wa_messages/${id}`)).not.toHaveProperty('replyId')
      expect(activityOf(id)?.meta).not.toHaveProperty('replyId')
    }
  })

  it('an interactive message with no button or list reply (e.g. a flow reply) is kept without replyId', async () => {
    await post(pick('inf', { type: 'nfm_reply', nfm_reply: { response_json: '{}' } }))
    expect(get('wa_messages/inf')).toMatchObject({ type: 'interactive', text: '', replyTitle: '' })
    expect(get('wa_messages/inf')).not.toHaveProperty('replyId')
  })
})

describe('A1 edge: text messages unchanged and nothing is lost', () => {
  it('a text message carries no replyId or replyTitle on the message or the activity', async () => {
    await post(text('t1', 'n:visit'))
    expect(get('wa_messages/t1')).toEqual({ direction: 'in', leadId: expect.any(String), phoneKey: KEY, type: 'text', text: 'n:visit', at: expect.any(String), status: 'received' })
    expect(activityOf('t1')?.meta).toEqual({ direction: 'in', wamid: 't1', via: 'WhatsApp Cloud', status: 'received' })
  })

  it('a tap from an unknown number with lead creation off is still stored (leadId null), with no activity', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { whatsapp: { inbound: { createLeadsFromUnknown: false } } } })
    expect((await post(tap('nolead', { payload: 'n:visit', text: 'Tour' }))).statusCode).toBe(200)
    expect(get('wa_messages/nolead')).toMatchObject({ leadId: null, replyId: 'n:visit' })
    expect(list('lead_activities/')).toHaveLength(0)
  })

  it('a Firestore fault answers 500 so Meta redelivers, and the redelivery is stored', async () => {
    fake.db.fail = true
    expect((await post(tap('ff', { payload: 'n:visit', text: 'Tour' }))).statusCode).toBe(500)
    fake.db.fail = false
    expect((await post(tap('ff', { payload: 'n:visit', text: 'Tour' }))).statusCode).toBe(200)
    expect(get('wa_messages/ff')).toMatchObject({ replyId: 'n:visit' })
  })

  it('one bad tap in a batch does not block the next message', async () => {
    const body = wrap({ messages: [
      { id: 'mb1', from: PHONE, timestamp: '1766000000', type: 'button', button: { payload: 'a/'.repeat(150), text: 'X' } },
      { id: 'mb2', from: PHONE, timestamp: '1766000001', type: 'button', button: { payload: 'n:visit', text: 'Tour' } },
    ], contacts: [{ wa_id: PHONE, profile: { name: 'Meera' } }] })
    expect((await post(body)).statusCode).toBe(200)
    expect(get('wa_messages/mb1')).toBeDefined()
    expect(get('wa_messages/mb2')).toMatchObject({ replyId: 'n:visit' })
  })
})
