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

describe('template quick replies', () => {
  const tap = (id: string, button: Data) => inbound({ id, type: 'button', button })
  it('stores the payload as replyId and the button text as replyTitle, and logs replyId on the activity', async () => {
    await post(tap('f1', { payload: 'n:visit', text: 'Book a private tour' }))
    expect(get('wa_messages/f1')).toMatchObject({ type: 'button', text: 'Book a private tour', replyId: 'n:visit', replyTitle: 'Book a private tour' })
    expect(list('lead_activities/')[0][1]).toMatchObject({ meta: { replyId: 'n:visit' } })
  })
  it('an empty payload, a slash or an overlong payload keeps the message without replyId', async () => {
    await post(tap('f2', { text: 'Call me back' }))
    await post(tap('f3', { payload: 'n:a/b', text: 'X' }))
    await post(tap('f4', { payload: 'n:' + 'x'.repeat(200), text: 'X' }))
    for (const id of ['f2', 'f3', 'f4']) {
      expect(get(`wa_messages/${id}`)).not.toHaveProperty('replyId')
      expect(get(`wa_messages/${id}`)).toMatchObject({ replyTitle: expect.any(String) })
    }
  })
  it('interactive replies log replyId too, text messages are unchanged, replay changes nothing', async () => {
    await post(inbound({ id: 'f5', type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'n:info', title: 'Explore' } } }))
    await post(text('f6', 'hello'))
    await post(tap('f1', { payload: 'n:visit', text: 'Tour' }))
    await post(tap('f1', { payload: 'n:other', text: 'Tour' }))
    expect(get('wa_messages/f5')).toMatchObject({ replyId: 'n:info' })
    expect(get('wa_messages/f6')).not.toHaveProperty('replyId')
    expect(get('wa_messages/f1')).toMatchObject({ replyId: 'n:visit' })
    const activities = list('lead_activities/').map(([, data]) => data.meta as Data)
    expect(activities.filter(meta => meta.replyId === 'n:info')).toHaveLength(1)
    expect(activities.some(meta => meta.wamid === 'f6' && 'replyId' in meta)).toBe(false)
  })
})
