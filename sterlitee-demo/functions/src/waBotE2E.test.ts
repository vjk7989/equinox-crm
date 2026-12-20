import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGraphFake, signWebhook } from './graphFake'
import { LEGACY_WA_BOT as DEFAULT_WA_BOT } from './waBotLegacy.testutil'
import { DEFAULT_WHATSAPP } from './waSettings'
import { computeSlots, DEFAULT_WEBSITE } from './websiteLib'

type Data = Record<string, unknown>
type Ref = { path: string }

// In-memory Firestore: transactions run one at a time and commit their buffered writes when the callback resolves.
const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  let autoId = 0
  let chain: Promise<unknown> = Promise.resolve()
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
  const put = (path: string, data: Data, merge?: boolean) => docs.set(path, structuredClone(merge ? { ...(docs.get(path) ?? {}), ...data } : data))
  const make = (path: string, data: Data) => { if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 }); docs.set(path, structuredClone(data)) }
  const ref = (path: string) => ({
    path, id: path.split('/').pop(),
    get: async () => snapshot(path),
    set: async (data: Data, options?: { merge?: boolean }) => put(path, data, options?.merge),
    update: async (data: Data) => patch(path, data),
    create: async (data: Data) => make(path, data),
    delete: async () => void docs.delete(path),
  })
  type Filter = [string, string, unknown]
  const query = (name: string, filters: Filter[], max = Infinity, order = ''): Record<string, unknown> => ({
    where: (field: string, op: string, value: unknown) => query(name, [...filters, [field, op, value]], max, order),
    orderBy: (field: string) => query(name, filters, max, field),
    limit: (count: number) => query(name, filters, count, order),
    get: async () => {
      const found = [...docs.entries()].filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([field, op, value]) => (op === '<=' ? Number(at(data, field) ?? 0) <= Number(value) : at(data, field) === value)))
      if (order) found.sort((a, b) => Number(at(a[1], order) ?? 0) - Number(at(b[1], order) ?? 0))
      return { docs: found.slice(0, max).map(([path, data]) => ({ id: path.slice(name.length + 1), ref: ref(path), data: () => structuredClone(data) })) }
    },
  })
  const db = {
    doc: (path: string) => ref(path),
    collection: (name: string) => ({ doc: (id?: string) => ref(`${name}/${id ?? `auto-${++autoId}`}`), ...query(name, []) }),
    runTransaction: <TResult>(work: (tx: unknown) => Promise<TResult>): Promise<TResult> => {
      const run = chain.then(async () => {
        const pending: Array<() => void> = []
        const tx = {
          get: async (target: { get: () => Promise<unknown> }) => target.get(),
          set: (r: Ref, data: Data, options?: { merge?: boolean }) => pending.push(() => put(r.path, data, options?.merge)),
          create: (r: Ref, data: Data) => pending.push(() => make(r.path, data)),
          update: (r: Ref, data: Data) => pending.push(() => patch(r.path, data)),
          delete: (r: Ref) => pending.push(() => void docs.delete(r.path)),
        }
        const result = await work(tx)
        pending.forEach(apply => apply())
        return result
      })
      chain = run.catch(() => undefined)
      return run
    },
  }
  return { docs, db, reset: () => { docs.clear(); autoId = 0; chain = Promise.resolve() } }
})

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/v2/https', async importOriginal => ({ ...(await importOriginal<typeof import('firebase-functions/v2/https')>()), onRequest: (_options: unknown, handler: unknown) => handler, onCall: (handler: unknown) => handler }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => APP_SECRET }) }))

import type { Firestore } from 'firebase-admin/firestore'
import { handleBotInbound } from './waBot'
import { processOutbox, type WaEnv } from './waSend'
import { waWebhook } from './waWebhook'

const db = fake.db as unknown as Firestore
const graph = createGraphFake()
const APP_SECRET = 'app-secret-xyz'
const PHONE = '919740232626'
const KEY = '9740232626'
const MONDAY_1030_IST = 1766379600 // seconds
const NOW = MONDAY_1030_IST * 1000 + 30_000
const env: WaEnv = { token: 'tok', phoneNumberId: '555', now: NOW }
const slot = computeSlots(DEFAULT_WEBSITE.visitSlots, new Date(NOW))[0]

beforeAll(async () => { env.base = await graph.start() })
afterAll(() => graph.stop())

type Response = { statusCode: number; body: unknown }
const call = async (req: Data): Promise<Response> => {
  const response: Response = { statusCode: 0, body: undefined }
  const res = { status: (code: number) => { response.statusCode = code; return res }, json: (body: unknown) => { response.body = body }, send: (body: unknown) => { response.body = body }, type: () => res }
  await (waWebhook as unknown as (req: Data, res: unknown) => Promise<void>)(req, res)
  return response
}
const inboundBody = (id: string, message: Data, from = PHONE) => ({ object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field: 'messages', value: { messages: [{ from, timestamp: String(MONDAY_1030_IST), id, ...message }], contacts: [{ wa_id: from, profile: { name: 'Meera' } }] } }] }] })
const post = (body: unknown) => {
  const raw = Buffer.from(JSON.stringify(body))
  return call({ method: 'POST', body, rawBody: raw, query: {}, get: (name: string) => (name === 'x-hub-signature-256' ? signWebhook(raw, APP_SECRET) : undefined) })
}
const typed = (id: string, body: string, from = PHONE) => inboundBody(id, { type: 'text', text: { body } }, from)
const picked = (id: string, replyId: string, from = PHONE) => inboundBody(id, { type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: replyId, title: replyId } } }, from)

// What the deployed triggers do: the bot answers each new inbound message, then the outbox sender delivers each queued reply.
const handled = new Set<string>()
async function settle(): Promise<void> {
  for (let round = 0; round < 5; round++) {
    const inbound = [...fake.docs.entries()].filter(([path, data]) => path.startsWith('wa_messages/') && data.direction === 'in' && !handled.has(path))
    for (const [path, data] of inbound) { handled.add(path); await handleBotInbound(db, path.slice('wa_messages/'.length), data, NOW) }
    const queued = [...fake.docs.entries()].filter(([path, data]) => path.startsWith('wa_outbox/') && data.status === 'queued')
    for (const [path] of queued) await processOutbox(db, path.slice('wa_outbox/'.length), env)
    if (!inbound.length && !queued.length) return
  }
}
const say = async (body: unknown) => { await post(body); await settle() }
const sends = () => graph.requests.filter(request => request.path === '/555/messages').map(request => request.body as Data)
const list = (prefix: string) => [...fake.docs.entries()].filter(([path]) => path.startsWith(prefix))
const lead = () => list('crm_leads/')[0]?.[1] as Data

beforeEach(() => {
  fake.reset(); graph.reset(); handled.clear()
  const masterplan = { ...DEFAULT_WA_BOT.nodes.masterplan, media: [{ type: 'image', url: 'https://cdn.test/masterplan.png', caption: 'Masterplan' }] }
  fake.docs.set('integrations/whatsapp', { verifyToken: 'v' })
  fake.docs.set('integrations/googleAds', { assignees: ['Asha', 'Ravi'] })
  fake.docs.set('shared_documents/access', { doc: { users: [{ name: 'Asha', email: 'asha@sterlitee.com', roleId: 'sales', status: 'Active' }, { name: 'Ravi', email: 'ravi@sterlitee.com', roleId: 'sales', status: 'Active' }] } })
  fake.docs.set('shared_documents/crm_settings', { doc: { whatsapp: { ...DEFAULT_WHATSAPP, enabled: true }, waBot: { ...DEFAULT_WA_BOT, enabled: true, nodes: { ...DEFAULT_WA_BOT.nodes, masterplan } } } })
})

describe('WhatsApp bot end to end', () => {
  it('"hi" from an unknown number creates a WhatsApp lead and gets the welcome list', async () => {
    await say(typed('m1', 'hi'))
    expect(lead()).toMatchObject({ source: 'WhatsApp', exec: 'Asha', phoneKey: KEY })
    expect(list('crm_leads/')).toHaveLength(1)
    expect(sends()).toHaveLength(1)
    expect(sends()[0]).toMatchObject({ to: PHONE, type: 'interactive', interactive: { type: 'list', action: { sections: [{ rows: [{ id: 'n:info' }, { id: 'n:call' }, { id: 'n:visit' }, { id: 'n:hierarchy' }] }] } } })
  })

  it('More info then Masterplan sends an image', async () => {
    await say(typed('m1', 'hi'))
    await say(picked('m2', 'n:info'))
    await say(picked('m3', 'n:masterplan'))
    expect(sends().some(body => body.type === 'image' && (body.image as Data).link === 'https://cdn.test/masterplan.png')).toBe(true)
  })

  it('visit, date, time, Confirm creates exactly one visit with an owner', async () => {
    await say(typed('m1', 'hi'))
    await say(picked('m2', 'n:visit'))
    await say(picked('m3', `d:${slot.date}`))
    await say(picked('m4', `t:${slot.date}|${slot.times[0]}`))
    await say(picked('m5', 'c:yes'))
    const visits = list('crm_visits/')
    expect(visits).toHaveLength(1)
    expect(visits[0][1]).toMatchObject({ exec: 'Asha', execEmail: 'asha@sterlitee.com', status: 'Scheduled' })
    expect(lead().status).toBe('sm-sv-scheduled')
    expect(sends().some(body => ((body.text as Data | undefined)?.body as string | undefined)?.includes('is booked for'))).toBe(true)
  })

  it('replaying the same signed webhook creates no duplicate', async () => {
    const body = typed('m1', 'hi')
    await say(body)
    const docsBefore = fake.docs.size
    const sentBefore = sends().length
    await say(body)
    expect(fake.docs.size).toBe(docsBefore)
    expect(sends()).toHaveLength(sentBefore)
    expect(await handleBotInbound(db, 'm1', fake.docs.get('wa_messages/m1') as Data, NOW)).toBe('duplicate')
  })

  it('"agent" pauses the bot and notifies, and the next "hi" gets no reply', async () => {
    await say(typed('m1', 'hi'))
    await say(typed('m2', 'agent'))
    expect(list('notifications/')).toMatchObject([[expect.any(String), { toEmail: 'asha@sterlitee.com', kind: 'wa_handover' }]])
    const sent = sends().length
    await say(typed('m3', 'hi'))
    expect(sends()).toHaveLength(sent)
  })

  it('STOP opts the customer out and the bot stays silent afterwards', async () => {
    await say(typed('m1', 'hi'))
    await say(typed('m2', 'STOP'))
    expect(fake.docs.has(`wa_optouts/${KEY}`)).toBe(true)
    expect(list('wa_outbox/').filter(([, data]) => data.source === 'bot' && data.createdAt !== undefined)).toHaveLength(1)
    const sent = sends().length
    await say(typed('m3', 'hi'))
    expect(sends()).toHaveLength(sent)
  })

  it('with testNumbers set, an unlisted number gets no reply', async () => {
    const stored = fake.docs.get('shared_documents/crm_settings') as { doc: { waBot: Data } }
    stored.doc.waBot.testNumbers = ['9000000001']
    await say(typed('m1', 'hi'))
    expect(lead()).toBeDefined()
    expect(sends()).toHaveLength(0)
    await say(typed('m2', 'hi', '919000000001'))
    expect(sends()).toHaveLength(1)
  })
})
