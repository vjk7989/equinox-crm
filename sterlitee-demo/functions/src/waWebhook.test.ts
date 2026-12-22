import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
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

describe('waWebhook auth', () => {
  it('answers the verify challenge only for the right single-string token', async () => {
    const ok = await call({ method: 'GET', query: { 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '42' } })
    expect(ok).toEqual({ statusCode: 200, body: '42' })
    for (const query of [{ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '1' }, { 'hub.mode': 'subscribe', 'hub.verify_token': [VERIFY], 'hub.challenge': '1' }, {}]) {
      expect((await call({ method: 'GET', query })).statusCode).toBe(403)
    }
  })

  it('rejects a missing or wrong signature and other methods', async () => {
    expect((await post(text('w1', 'hi'), 'sha256=bad')).statusCode).toBe(401)
    expect((await call({ method: 'POST', body: text('w1', 'hi'), rawBody: Buffer.from('{}'), query: {}, get: () => undefined })).statusCode).toBe(401)
    expect((await call({ method: 'PUT', query: {} })).statusCode).toBe(405)
    expect(list('wa_messages/')).toHaveLength(0)
  })

  it('returns 500 when Firestore fails so Meta retries', async () => {
    fake.db.fail = true
    expect((await post(text('w1', 'hi'))).statusCode).toBe(500)
  })
})

describe('statuses', () => {
  it('moves forward only and ignores replays', async () => {
    await post(status('w1', 'delivered'))
    await post(status('w1', 'sent'))
    expect(get('wa_messages/w1')?.status).toBe('delivered')
    await post(status('w1', 'read'))
    await post(status('w1', 'delivered'))
    await post(status('w1', 'failed', { errors: [{ code: 1, title: 'late' }] }))
    expect(get('wa_messages/w1')).toMatchObject({ status: 'read' })
    expect(get('wa_messages/w1')?.error).toBeUndefined()
  })

  it('keeps the error code and title on failure and updates the activity', async () => {
    fake.docs.set('lead_activities/a1', { lead_id: 'L1', meta: { wamid: 'w2', status: 'sent' } })
    await post(status('w2', 'failed', { errors: [{ code: 131026, title: 'Undeliverable' }] }))
    expect(get('wa_messages/w2')).toMatchObject({ status: 'failed', error: { code: 131026, title: 'Undeliverable' } })
    expect((get('lead_activities/a1')?.meta as Data).status).toBe('failed')
    await post(status('w2', 'delivered'))
    expect(get('wa_messages/w2')?.status).toBe('failed')
  })

  it('ignores unknown statuses and creates a record for an unknown wamid', async () => {
    expect((await post(status('w3', 'weird'))).statusCode).toBe(200)
    expect(get('wa_messages/w3')).toBeUndefined()
    await post(status('w4', 'sent'))
    expect(get('wa_messages/w4')?.status).toBe('sent')
  })
})

describe('inbound', () => {
  it('creates a lead for an unknown number once, with round robin and an activity', async () => {
    await post(text('w10', 'Hi, price?'))
    await post(text('w10', 'Hi, price?'))
    const leads = list('crm_leads/')
    expect(leads).toHaveLength(1)
    expect(leads[0][1]).toMatchObject({ phone: '+' + PHONE, phoneKey: KEY, name: 'Meera', source: 'WhatsApp', status: 'pre-fresh', exec: 'Asha' })
    expect(get('integrations/whatsapp')?.nextIndex).toBe(1)
    expect(list('lead_activities/')).toHaveLength(1)
    expect(list('lead_activities/')[0][1]).toMatchObject({ kind: 'whatsapp', body: 'Hi, price?', meta: { direction: 'in', wamid: 'w10' } })
    expect(get('wa_messages/w10')).toMatchObject({ direction: 'in', leadId: leads[0][0].slice('crm_leads/'.length) })
  })

  it('attaches to an existing lead and stamps waLastInboundAt', async () => {
    fake.docs.set('crm_leads/L1', { id: 'L1', phoneKey: KEY })
    await post(inbound({ id: 'w11', type: 'button', button: { text: 'Yes' } }))
    expect(list('crm_leads/')).toHaveLength(1)
    expect(get('crm_leads/L1')?.waLastInboundAt).toBeTruthy()
    expect(list('lead_activities/')[0][1]).toMatchObject({ lead_id: 'L1', body: 'Yes' })
  })

  it('stores media as a placeholder with its caption', async () => {
    await post(inbound({ id: 'w12', type: 'image', image: { caption: 'plot photo' } }))
    await post(inbound({ id: 'w13', type: 'document', document: {} }))
    expect(get('wa_messages/w12')?.text).toBe('[image] plot photo')
    expect(get('wa_messages/w13')?.text).toBe('[document]')
  })

  it('logs without a lead when createLeadsFromUnknown is off', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { whatsapp: { inbound: { createLeadsFromUnknown: false } } } })
    await post(text('w14', 'hello'))
    expect(list('crm_leads/')).toHaveLength(0)
    expect(get('wa_messages/w14')).toMatchObject({ leadId: null })
    expect(list('lead_activities/')).toHaveLength(0)
  })
})

describe('inbound reply ids', () => {
  const pick = (id: string, replyId: string, kind = 'list_reply') => inbound({ id, type: 'interactive', interactive: { type: kind, [kind]: { id: replyId, title: 'Masterplan' } } })
  it('stores replyId and replyTitle for interactive replies only, and replay changes nothing', async () => {
    await post(pick('r1', 'n:masterplan'))
    await post(pick('r1', 'n:other'))
    await post(pick('r2', 'c:yes', 'button_reply'))
    await post(text('r3', 'hello'))
    expect(get('wa_messages/r1')).toMatchObject({ replyId: 'n:masterplan', replyTitle: 'Masterplan', text: 'Masterplan' })
    expect(get('wa_messages/r2')).toMatchObject({ replyId: 'c:yes' })
    expect(get('wa_messages/r3')).not.toHaveProperty('replyId')
    expect(list('wa_messages/')).toHaveLength(3)
  })
  it('drops a reply id with a slash or over 200 characters but keeps the message', async () => {
    await post(pick('r4', 'n:a/b'))
    await post(pick('r5', 'n:' + 'x'.repeat(200)))
    expect(get('wa_messages/r4')).toMatchObject({ replyTitle: 'Masterplan' })
    expect(get('wa_messages/r4')).not.toHaveProperty('replyId')
    expect(get('wa_messages/r5')).not.toHaveProperty('replyId')
  })
})

describe('opt-out', () => {
  it('STOP opts out once with one reply, START clears it', async () => {
    fake.docs.set('crm_leads/L1', { id: 'L1', phoneKey: KEY })
    await post(text('w20', ' stop '))
    await post(text('w20', ' stop '))
    expect(get('crm_leads/L1')?.waOptOut).toBe(true)
    expect(get(`wa_optouts/${KEY}`)).toMatchObject({ phoneKey: KEY, leadId: 'L1' })
    const outbox = list('wa_outbox/')
    expect(outbox).toHaveLength(1)
    expect(outbox[0][1]).toMatchObject({ leadId: 'L1', category: 'service', to: '+' + PHONE, ignoreOptOut: true, dedupeKey: 'optout:w20', status: 'queued', text: expect.stringContaining('unsubscribed') })
    await post(text('w21', 'START'))
    expect(get('crm_leads/L1')?.waOptOut).toBe(false)
    expect(get(`wa_optouts/${KEY}`)).toBeUndefined()
    expect(list('wa_outbox/')).toHaveLength(1)
  })

  it('STOP from an unknown number still records the opt-out', async () => {
    await post(text('w22', 'STOP'))
    expect(get(`wa_optouts/${KEY}`)).toBeTruthy()
    expect([...list('crm_leads/')][0][1]).toMatchObject({ waOptOut: true })
  })
})

describe('template status', () => {
  it('stores status and reason, clearing NONE', async () => {
    const event = (name: string, state: string, reason: string) => wrap({ event: state, message_template_name: name, message_template_language: 'en', reason }, 'message_template_status_update')
    await post(event('welcome', 'REJECTED', 'INVALID_FORMAT'))
    expect(get('wa_templates/welcome_en')).toMatchObject({ status: 'REJECTED', reason: 'INVALID_FORMAT' })
    await post(event('welcome', 'APPROVED', 'NONE'))
    expect(get('wa_templates/welcome_en')).toMatchObject({ status: 'APPROVED', reason: '' })
  })
})

describe('a number staff changed on the lead made from it', () => {
  const hash = createHash('sha1').update(KEY).digest('hex').slice(0, 10)
  const [FIRST, NEXT] = [`L-WA-${hash}`, `L-WA-${hash}-2`]
  const moved = (extra: Data = {}) => ({ id: FIRST, name: 'Asha', phone: '+919000000000', phoneKey: '9000000000', exec: 'Ravi', execEmail: 'ravi@x.com', ...extra })
  const staff = (status = 'Active') => fake.docs.set('shared_documents/access', { doc: { users: [{ email: 'ravi@x.com', name: 'Ravi', status }] } })
  const notes = () => list('lead_activities/').map(([, row]) => row as Data).filter(row => row.kind === 'note')

  it('makes one new lead with the same salesperson and a note, however often it arrives', async () => {
    staff()
    fake.docs.set(`crm_leads/${FIRST}`, moved())
    await post(text('n1', 'hello'))
    await post(text('n1', 'hello'))
    await post(text('n2', 'again'))
    expect(get(`crm_leads/${NEXT}`)).toMatchObject({ phoneKey: KEY, exec: 'Ravi', execEmail: 'ravi@x.com' })
    expect(list('crm_leads/')).toHaveLength(2)
    expect(get(`crm_leads/${FIRST}`)).toEqual(moved())
    expect(notes()).toMatchObject([{ lead_id: NEXT, body: `Possibly the same customer as lead ${FIRST}: staff changed that lead's number.` }])
    expect(get('wa_messages/n2')).toMatchObject({ leadId: NEXT })
  })

  it('uses the normal assignment, still with the note, when the salesperson has left', async () => {
    staff('Inactive')
    fake.docs.set(`crm_leads/${FIRST}`, moved())
    await post(text('n3', 'hello'))
    expect((get(`crm_leads/${NEXT}`) as Data).execEmail).not.toBe('ravi@x.com')
    expect(notes()).toHaveLength(1)
  })

  it('follows several merges and names the lead that is left', async () => {
    staff()
    fake.docs.set(`crm_leads/${FIRST}`, moved({ archived: true, mergedInto: 'b', execEmail: 'gone@x.com' }))
    fake.docs.set('crm_leads/b', { archived: true, mergedInto: 'c' })
    fake.docs.set('crm_leads/c', { phoneKey: '9000000001', exec: 'Ravi', execEmail: 'ravi@x.com' })
    await post(text('n4', 'hello'))
    expect(get(`crm_leads/${NEXT}`)).toMatchObject({ exec: 'Ravi' })
    expect(notes()).toMatchObject([{ body: "Possibly the same customer as lead c: staff changed that lead's number." }])
  })

  it.each([
    ['it was erased', { [FIRST]: moved({ erasedAt: 'x' }) }],
    ['it was archived', { [FIRST]: moved({ archived: true }) }],
    ['it was merged into a lead that was erased', { [FIRST]: moved({ mergedInto: 'b' }), b: { erasedAt: 'x', execEmail: 'ravi@x.com' } }],
    ['it was merged into a lead that is archived', { [FIRST]: moved({ mergedInto: 'b' }), b: { archived: true, execEmail: 'ravi@x.com' } }],
    ['the merges loop', { [FIRST]: moved({ mergedInto: 'b' }), b: { mergedInto: FIRST } }],
    ['a merge points at a missing lead', { [FIRST]: moved({ mergedInto: 'nowhere' }) }],
    ['there are too many merges', { [FIRST]: moved({ mergedInto: 'm0' }), ...Object.fromEntries(Array.from({ length: 12 }, (_, at) => [`m${at}`, { mergedInto: `m${at + 1}` }])), m12: moved() }],
  ])('stores the message on a new lead with the normal assignment and no note when %s', async (_why, leads) => {
    staff()
    for (const [id, row] of Object.entries(leads)) fake.docs.set(`crm_leads/${id}`, row as Data)
    await post(text('n5', 'hello'))
    expect(get('wa_messages/n5')).toMatchObject({ leadId: NEXT })
    expect((get(`crm_leads/${NEXT}`) as Data).execEmail).not.toBe('ravi@x.com')
    expect(notes()).toEqual([])
    for (const [id, row] of Object.entries(leads)) expect(get(`crm_leads/${id}`)).toEqual(row)
  })

  it('a live lead already holding the old number wins', async () => {
    fake.docs.set(`crm_leads/${FIRST}`, moved())
    fake.docs.set('crm_leads/other', { phoneKey: KEY })
    await post(text('n6', 'hello'))
    expect(get('wa_messages/n6')).toMatchObject({ leadId: 'other' })
    expect(get(`crm_leads/${NEXT}`)).toBeUndefined()
  })

  it('a number that opted out before stays opted out on the new lead', async () => {
    fake.docs.set(`crm_leads/${FIRST}`, moved())
    fake.docs.set(`wa_optouts/${KEY}`, { phoneKey: KEY })
    await post(text('n7', 'hello'))
    expect(get(`crm_leads/${NEXT}`)).toMatchObject({ waOptOut: true })
  })
})
