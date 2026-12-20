import { inspect } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signWebhook } from './graphFake'
import { istDate } from './googleAdsLib'

type Data = Record<string, unknown>
type Ref = { path: string }

// Same in-memory Firestore as waWebhook.test.ts, plus a configurable failure message and an "after N transactions" switch.
const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  let autoId = 0
  let transactions = 0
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
      docs: [...docs.entries()].filter(([path, data]) => path.startsWith(`${name}/`) && path.split('/').length === name.split('/').length + 1 && filters.every(([field, value]) => at(data, field) === value))
        .map(([path, data]) => ({ id: path.slice(name.length + 1), ref: ref(path), data: () => structuredClone(data) })),
    }),
  })
  const db = {
    fail: false,
    failMessage: 'firestore down',
    failAfter: -1,
    doc: (path: string) => ref(path),
    collection: (name: string) => ({ doc: (id?: string) => ref(`${name}/${id ?? `auto-${++autoId}`}`), ...query(name, []) }),
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
      transactions++
      if (db.fail || (db.failAfter >= 0 && transactions > db.failAfter)) throw new Error(db.failMessage)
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
  return { docs, db, reset: () => { docs.clear(); autoId = 0; transactions = 0; db.fail = false; db.failMessage = 'firestore down'; db.failAfter = -1 } }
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
const postRaw = (body: unknown, raw: Buffer, header: unknown) =>
  call({ method: 'POST', body, rawBody: raw, query: {}, get: (name: string) => (name === 'x-hub-signature-256' ? header : undefined) })
const post = (body: unknown) => {
  const raw = Buffer.from(JSON.stringify(body))
  return postRaw(body, raw, signWebhook(raw, APP_SECRET))
}
const verify = (query: Data) => call({ method: 'GET', query })
const wrap = (value: Data, field = 'messages') => ({ object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field, value }] }] })
const msg = (id: string, extra: Data = {}, from = PHONE) => ({ id, from, timestamp: '1766000000', type: 'text', text: { body: 'hi' }, ...extra })
const inboundFrom = (from: string, message: Data, name: string | null = 'Meera') =>
  wrap({ messages: [{ ...msg(String(message.id), message, from) }], contacts: [{ wa_id: from, ...(name === null ? {} : { profile: { name } }) }] })
const inbound = (message: Data, name: string | null = 'Meera') => inboundFrom(PHONE, message, name)
const text = (id: string, body: string, from = PHONE) => inboundFrom(from, { id, type: 'text', text: { body } })
const status = (id: string, state: string, extra: Data = {}) => wrap({ statuses: [{ id, status: state, timestamp: '1766000100', ...extra }] })
const template = (value: Data) => wrap(value, 'message_template_status_update')
const get = (path: string) => fake.docs.get(path)
const list = (prefix: string) => [...fake.docs.entries()].filter(([path]) => path.startsWith(prefix))
const roundRobinOnly = (extra: Data = {}) => fake.docs.set('shared_documents/crm_settings', { doc: { assignment: { enabled: false }, ...extra } })

let logs: string[] = []
beforeEach(() => {
  fake.reset()
  fake.docs.set('integrations/whatsapp', { verifyToken: VERIFY })
  fake.docs.set('integrations/googleAds', { assignees: ['Asha', 'Ravi'] })
  logs = []
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logs.push(args.map(arg => (typeof arg === 'string' ? arg : inspect(arg, { depth: 6 }))).join(' ')) })
  }
})
afterEach(() => { vi.restoreAllMocks() })

const expectNoSecretsInLogs = () => {
  const all = logs.join('\n')
  for (const secret of [PHONE, KEY, APP_SECRET, VERIFY]) expect(all).not.toContain(secret)
}

describe('GET verify (AC: integrations/whatsapp.verifyToken, single strings, else 403)', () => {
  const good = { 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': 'c-1' }

  it('echoes the challenge for the exact token', async () => {
    expect(await verify(good)).toEqual({ statusCode: 200, body: 'c-1' })
  })

  it('rejects array mode, array challenge and array token', async () => {
    expect((await verify({ ...good, 'hub.mode': ['subscribe'] })).statusCode).toBe(403)
    expect((await verify({ ...good, 'hub.challenge': ['c-1', 'c-2'] })).statusCode).toBe(403)
    expect((await verify({ ...good, 'hub.verify_token': [VERIFY, VERIFY] })).statusCode).toBe(403)
  })

  it('rejects any hub.mode other than subscribe', async () => {
    for (const mode of ['unsubscribe', 'SUBSCRIBE', ' subscribe', '']) expect((await verify({ ...good, 'hub.mode': mode })).statusCode).toBe(403)
  })

  it('rejects a token one character short, one longer, and a different case', async () => {
    for (const token of [VERIFY.slice(0, -1), VERIFY + '4', VERIFY.toUpperCase(), '']) expect((await verify({ ...good, 'hub.verify_token': token })).statusCode).toBe(403)
  })

  it('rejects everything when no verify token is configured, even an empty sent token', async () => {
    fake.docs.set('integrations/whatsapp', {})
    expect((await verify({ ...good, 'hub.verify_token': '' })).statusCode).toBe(403)
    fake.docs.set('integrations/whatsapp', { verifyToken: '' })
    expect((await verify({ ...good, 'hub.verify_token': '' })).statusCode).toBe(403)
    fake.docs.set('integrations/whatsapp', { verifyToken: 12345 })
    expect((await verify({ ...good, 'hub.verify_token': '12345' })).statusCode).toBe(403)
  })

  it('rejects a missing challenge and missing query', async () => {
    const { 'hub.challenge': _drop, ...noChallenge } = good
    expect((await verify(noChallenge)).statusCode).toBe(403)
    expect((await verify({})).statusCode).toBe(403)
  })
})

describe('POST signature (AC: valid x-hub-signature-256 else 401)', () => {
  const body = text('s1', 'hi')
  const raw = Buffer.from(JSON.stringify(body))
  const good = signWebhook(raw, APP_SECRET)

  it('accepts a correct signature', async () => {
    expect((await postRaw(body, raw, good)).statusCode).toBe(200)
  })

  it('rejects a missing header and writes nothing', async () => {
    expect((await postRaw(body, raw, undefined)).statusCode).toBe(401)
    expect((await postRaw(body, raw, '')).statusCode).toBe(401)
    expect(list('wa_messages/')).toHaveLength(0)
  })

  it('rejects a wrong algorithm prefix carrying the right digest', async () => {
    const hex = good.slice('sha256='.length)
    for (const header of ['sha1=' + hex, 'SHA256=' + hex, hex, 'sha256 =' + hex]) expect((await postRaw(body, raw, header)).statusCode).toBe(401)
  })

  it('rejects uppercase hex (exact-match comparison, fail closed)', async () => {
    expect((await postRaw(body, raw, 'sha256=' + good.slice(7).toUpperCase())).statusCode).toBe(401)
  })

  it('rejects a body changed after signing', async () => {
    const tampered = Buffer.from(JSON.stringify(text('s1', 'hi!')))
    expect((await postRaw(text('s1', 'hi!'), tampered, good)).statusCode).toBe(401)
    expect(list('wa_messages/')).toHaveLength(0)
  })

  it('rejects an array header, even one holding the right signature', async () => {
    expect((await postRaw(body, raw, [good])).statusCode).toBe(401)
    expect((await postRaw(body, raw, [good, good])).statusCode).toBe(401)
  })

  it('rejects a signature made with another secret and a missing raw body', async () => {
    expect((await postRaw(body, raw, signWebhook(raw, 'other-secret'))).statusCode).toBe(401)
    expect((await postRaw(body, undefined as unknown as Buffer, good)).statusCode).toBe(401)
  })
})

describe('body shape', () => {
  it('answers 200 and writes nothing for a malformed (unparsed string) body', async () => {
    const raw = Buffer.from('{not json')
    expect((await postRaw('{not json', raw, signWebhook(raw, APP_SECRET))).statusCode).toBe(200)
    expect(list('wa_messages/')).toHaveLength(0)
  })

  it('answers 200 for an empty entry array, a null body and a foreign object', async () => {
    const before = fake.docs.size
    expect((await post({ object: 'whatsapp_business_account', entry: [] })).statusCode).toBe(200)
    expect((await post(null)).statusCode).toBe(200)
    expect((await post({ object: 'page', entry: [{ changes: [{ field: 'messages', value: { messages: [msg('x1')] } }] }] })).statusCode).toBe(200)
    expect(fake.docs.size).toBe(before)
  })

  it('processes several entries, changes, statuses and messages in one POST', async () => {
    fake.docs.set('crm_leads/L1', { id: 'L1', phoneKey: KEY })
    fake.docs.set('lead_activities/out1', { lead_id: 'L1', meta: { wamid: 'out1', status: 'sent' } })
    const body = {
      object: 'whatsapp_business_account',
      entry: [
        { id: 'waba', changes: [
          { field: 'messages', value: { statuses: [{ id: 'out1', status: 'delivered', timestamp: '1766000100' }], messages: [msg('b1', { text: { body: 'one' } }), msg('b2', { text: { body: 'two' } })], contacts: [{ wa_id: PHONE, profile: { name: 'Meera' } }] } },
          { field: 'message_template_status_update', value: { event: 'APPROVED', message_template_name: 'promo', message_template_language: 'en', reason: 'NONE' } },
        ] },
        { id: 'waba', changes: [{ field: 'messages', value: { statuses: [{ id: 'out1', status: 'read', timestamp: '1766000200' }], messages: [msg('b3', { text: { body: 'three' } })] } }] },
      ],
    }
    expect((await post(body)).statusCode).toBe(200)
    expect(['b1', 'b2', 'b3'].map(id => get(`wa_messages/${id}`)?.leadId)).toEqual(['L1', 'L1', 'L1'])
    expect(list('lead_activities/').filter(([, data]) => (data.meta as Data).direction === 'in')).toHaveLength(3)
    expect(get('wa_messages/out1')?.status).toBe('read')
    expect((get('lead_activities/out1')?.meta as Data).status).toBe('read')
    expect(get('wa_templates/promo_en')).toMatchObject({ status: 'APPROVED', reason: '' })
  })

  it('skips messages with no id or no sender and still answers 200', async () => {
    const body = wrap({ messages: [{ from: PHONE, type: 'text', text: { body: 'x' } }, { id: 'nofrom', type: 'text', text: { body: 'x' } }, { id: 'letters', from: 'abc', type: 'text', text: { body: 'x' } }] })
    expect((await post(body)).statusCode).toBe(200)
    expect(list('wa_messages/')).toHaveLength(0)
    expect(list('crm_leads/')).toHaveLength(0)
  })
})

describe('statuses (AC: monotonic into wa_messages + activity meta; failed keeps code/title)', () => {
  beforeEach(() => { fake.docs.set('lead_activities/a1', { lead_id: 'L1', meta: { wamid: 'w1', status: 'sent' } }) })
  const meta = () => get('lead_activities/a1')?.meta as Data

  it('read before sent: read wins and the late sent/delivered change nothing', async () => {
    await post(status('w1', 'read'))
    await post(status('w1', 'sent'))
    await post(status('w1', 'delivered'))
    expect(get('wa_messages/w1')?.status).toBe('read')
    expect(meta().status).toBe('read')
  })

  it('failed after read is ignored in both places', async () => {
    await post(status('w1', 'read'))
    await post(status('w1', 'failed', { errors: [{ code: 131047, title: 'Re-engagement' }] }))
    expect(get('wa_messages/w1')?.status).toBe('read')
    expect(get('wa_messages/w1')?.error).toBeUndefined()
    expect(meta().status).toBe('read')
    expect(meta().error).toBeUndefined()
  })

  it('a duplicate delivery of the same status does not rewrite the activity', async () => {
    await post(status('w1', 'delivered'))
    fake.docs.set('lead_activities/a1', { ...get('lead_activities/a1'), meta: { ...meta(), touched: 'marker' } })
    const statusAt = get('wa_messages/w1')?.statusAt
    await post(status('w1', 'delivered', { timestamp: '1766009999' }))
    expect(get('wa_messages/w1')?.statusAt).toBe(statusAt)
    expect(meta()).toMatchObject({ status: 'delivered', touched: 'marker' })
  })

  it('failed keeps code/title on wa_messages and title on the activity; falls back to message', async () => {
    await post(status('w1', 'failed', { errors: [{ code: '131026', message: 'Message undeliverable' }] }))
    expect(get('wa_messages/w1')).toMatchObject({ status: 'failed', error: { code: 131026, title: 'Message undeliverable' } })
    expect(meta()).toMatchObject({ status: 'failed', error: 'Message undeliverable' })
  })

  it('failed with no errors array stores code 0 and an empty title', async () => {
    await post(status('w1', 'failed'))
    expect(get('wa_messages/w1')).toMatchObject({ status: 'failed', error: { code: 0, title: '' } })
  })

  it('a status with no id, a non-string status, or a garbage timestamp is safe', async () => {
    expect((await post(wrap({ statuses: [{ status: 'read' }, { id: 'w1', status: 7 }] }))).statusCode).toBe(200)
    expect(get('wa_messages/w1')).toBeUndefined()
    await post(status('w1', 'sent', { timestamp: 'nope' }))
    expect(typeof get('wa_messages/w1')?.statusAt).toBe('string')
    expect(Number.isNaN(Date.parse(String(get('wa_messages/w1')?.statusAt)))).toBe(false)
  })

  it('updates every activity that carries the wamid', async () => {
    fake.docs.set('lead_activities/a2', { lead_id: 'L2', meta: { wamid: 'w1', status: 'sent' } })
    await post(status('w1', 'delivered'))
    expect((get('lead_activities/a2')?.meta as Data).status).toBe('delivered')
    expect(meta().status).toBe('delivered')
  })
})

describe('inbound content (AC: text/button/interactive, media placeholder + caption)', () => {
  beforeEach(() => { fake.docs.set('crm_leads/L1', { id: 'L1', phoneKey: KEY }) })
  const body = (id: string) => get(`wa_messages/${id}`)?.text

  it('interactive button_reply and list_reply use the title', async () => {
    await post(inbound({ id: 'i1', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'b', title: 'Book visit' } } }))
    await post(inbound({ id: 'i2', type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'l', title: '3 BHK' } } }))
    expect([body('i1'), body('i2')]).toEqual(['Book visit', '3 BHK'])
    const activity = list('lead_activities/').find(([, data]) => (data.meta as Data).wamid === 'i1')?.[1]
    expect(activity).toMatchObject({ lead_id: 'L1', kind: 'whatsapp', body: 'Book visit', meta: { direction: 'in', status: 'received' } })
  })

  it('media with no caption, with a blank caption, and with a caption', async () => {
    await post(inbound({ id: 'm1', type: 'image', image: { id: 'media1' } }))
    await post(inbound({ id: 'm2', type: 'document', document: { caption: '   ' } }))
    await post(inbound({ id: 'm3', type: 'document', document: { caption: ' brochure ', filename: 'a.pdf' } }))
    expect([body('m1'), body('m2'), body('m3')]).toEqual(['[image]', '[document]', '[document] brochure'])
  })

  it('an unsupported type and a missing type still log a placeholder and stamp the lead', async () => {
    await post(inbound({ id: 'u1', type: 'unsupported', unsupported: {}, text: undefined }))
    await post(inbound({ id: 'u2', type: undefined, text: undefined }))
    expect(body('u1')).toBe('[unsupported]')
    expect(body('u2')).toBe('[unknown]')
    expect(get('crm_leads/L1')?.waLastInboundAt).toBeTruthy()
  })

  it('waLastInboundAt never moves backwards when an older message arrives late', async () => {
    await post(inbound({ id: 'n1', timestamp: '1766000500' }))
    const newer = get('crm_leads/L1')?.waLastInboundAt
    await post(inbound({ id: 'n0', timestamp: '1766000100' }))
    expect(get('crm_leads/L1')?.waLastInboundAt).toBe(newer)
  })
})

describe('unknown numbers (AC: new lead via round robin when createLeadsFromUnknown, else leadId null)', () => {
  it('a missing contacts profile name falls back to the phone number', async () => {
    await post(inbound({ id: 'p1' }, null))
    expect(list('crm_leads/')[0][1]).toMatchObject({ name: '+' + PHONE })
    await post(wrap({ messages: [msg('p2', {}, '919000000001')] }))
    expect(list('crm_leads/').find(([, data]) => data.phoneKey === '9000000001')?.[1]).toMatchObject({ name: '+919000000001' })
  })

  it('round-robin pointer wraps around the assignee list', async () => {
    roundRobinOnly()
    fake.docs.set('integrations/whatsapp', { verifyToken: VERIFY, nextIndex: 1 })
    await post(text('r1', 'hi', '919000000001'))
    await post(text('r2', 'hi', '919000000002'))
    await post(text('r3', 'hi', '919000000003'))
    const execOf = (key: string) => list('crm_leads/').find(([, data]) => data.phoneKey === key)?.[1].exec
    expect([execOf('9000000001'), execOf('9000000002'), execOf('9000000003')]).toEqual(['Ravi', 'Asha', 'Ravi'])
    expect(get('integrations/whatsapp')).toMatchObject({ verifyToken: VERIFY, nextIndex: 4 })
  })

  it('skips an away assignee, and still assigns someone when everyone is away', async () => {
    roundRobinOnly()
    const today = istDate(new Date())
    fake.docs.set('hr_employees/e1', { crmName: 'Asha' })
    fake.docs.set('hr_attendance/t1', { empId: 'e1', date: today, status: 'absent', source: 'hr' })
    await post(text('a1', 'hi', '919000000001'))
    expect(list('crm_leads/')[0][1].exec).toBe('Ravi')
    fake.docs.set('hr_employees/e2', { crmName: 'Ravi' })
    fake.docs.set('hr_attendance/t2', { empId: 'e2', date: today, status: 'leave', source: 'hr' })
    await post(text('a2', 'hi', '919000000002'))
    const second = list('crm_leads/').find(([, data]) => data.phoneKey === '9000000002')?.[1]
    expect(['Asha', 'Ravi']).toContain(second?.exec)
    expect(get('wa_messages/a2')?.leadId).toBeTruthy()
  })

  it('meta.assignees override the Google Ads list', async () => {
    roundRobinOnly({ meta: { assignees: ['Kiran'] } })
    await post(text('k1', 'hi', '919000000001'))
    expect(list('crm_leads/')[0][1].exec).toBe('Kiran')
  })

  it('no assignees at all still creates the lead, unassigned', async () => {
    roundRobinOnly()
    fake.docs.set('integrations/googleAds', { assignees: [] })
    expect((await post(text('e1', 'hi'))).statusCode).toBe(200)
    expect(list('crm_leads/')[0][1]).toMatchObject({ exec: '' })
  })

  it('two messages from the same unknown number at the same time make one lead, and a redelivery attaches', async () => {
    const results = await Promise.all([post(text('c1', 'first')), post(text('c2', 'second'))])
    expect(list('crm_leads/')).toHaveLength(1)
    // Real Firestore retries the losing transaction; the fake surfaces it as a 500, which Meta redelivers.
    for (const [index, result] of results.entries()) if (result.statusCode !== 200) await post(text(`c${index + 1}`, index ? 'second' : 'first'))
    const leadId = list('crm_leads/')[0][0].slice('crm_leads/'.length)
    expect([get('wa_messages/c1')?.leadId, get('wa_messages/c2')?.leadId]).toEqual([leadId, leadId])
    expect(list('lead_activities/')).toHaveLength(2)
  })

  it('with createLeadsFromUnknown off, logs leadId null and creates no activity, then attaches once a lead exists', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { whatsapp: { inbound: { createLeadsFromUnknown: false } } } })
    await post(text('o1', 'hello'))
    expect(get('wa_messages/o1')).toMatchObject({ leadId: null, phoneKey: KEY, direction: 'in' })
    expect(list('lead_activities/')).toHaveLength(0)
    expect(get('integrations/whatsapp')?.nextIndex).toBeUndefined()
    fake.docs.set('crm_leads/L9', { id: 'L9', phoneKey: KEY })
    await post(text('o2', 'again'))
    expect(get('wa_messages/o2')?.leadId).toBe('L9')
  })

  it('matches an existing lead on the last 10 digits regardless of country code', async () => {
    fake.docs.set('crm_leads/L1', { id: 'L1', phoneKey: KEY })
    await post(text('cc1', 'hi', '+91 91088-77007'))
    expect(list('crm_leads/')).toHaveLength(1)
    expect(get('wa_messages/cc1')?.leadId).toBe('L1')
  })
})

describe('opt-out (AC: STOP → waOptOut + wa_optouts + exactly one reply; START clears both)', () => {
  beforeEach(() => { fake.docs.set('crm_leads/L1', { id: 'L1', phoneKey: KEY }) })

  it('lowercase and padded " stop " opts out', async () => {
    await post(text('s1', '  stop  '))
    expect(get('crm_leads/L1')?.waOptOut).toBe(true)
    expect(get(`wa_optouts/${KEY}`)).toMatchObject({ phoneKey: KEY, leadId: 'L1' })
    expect(list('wa_outbox/')).toHaveLength(1)
  })

  it('STOP inside a sentence does not opt out', async () => {
    for (const [id, words] of [['s2', 'please stop calling me'], ['s4', 'don\'t stop']]) await post(text(id, words))
    expect(get('crm_leads/L1')?.waOptOut).toBeUndefined()
    expect(get(`wa_optouts/${KEY}`)).toBeUndefined()
    expect(list('wa_outbox/')).toHaveLength(0)
  })

  it('punctuated STOP and START still count, the whole message rule stays', async () => {
    await post(text('p1', 'Stop.'))
    expect(get('crm_leads/L1')?.waOptOut).toBe(true)
    await post(text('p2', 'START!'))
    expect(get('crm_leads/L1')?.waOptOut).toBe(false)
    await post(text('p3', 'STOP!'))
    expect(get(`wa_optouts/${KEY}`)).toBeDefined()
  })

  it('a STOP button reply opts out too', async () => {
    await post(inbound({ id: 's5', type: 'button', button: { text: 'Stop', payload: 'STOP' } }))
    expect(get('crm_leads/L1')?.waOptOut).toBe(true)
  })

  it('STOP sent twice as two separate messages queues exactly one reply', async () => {
    await post(text('s6', 'STOP'))
    await post(text('s7', 'STOP'))
    expect(get('crm_leads/L1')?.waOptOut).toBe(true)
    expect(list('wa_outbox/').filter(([, data]) => String(data.dedupeKey).startsWith('optout:'))).toHaveLength(1)
  })

  it('START with no prior opt-out queues nothing and leaves no opt-out record', async () => {
    expect((await post(text('s8', 'start'))).statusCode).toBe(200)
    expect(get('crm_leads/L1')?.waOptOut).not.toBe(true)
    expect(get(`wa_optouts/${KEY}`)).toBeUndefined()
    expect(list('wa_outbox/')).toHaveLength(0)
  })

  it('STOP → START → STOP ends opted out with the record restored', async () => {
    await post(text('s9', 'STOP'))
    await post(text('s10', 'START'))
    expect(get(`wa_optouts/${KEY}`)).toBeUndefined()
    await post(text('s11', 'STOP'))
    expect(get('crm_leads/L1')?.waOptOut).toBe(true)
    expect(get(`wa_optouts/${KEY}`)).toBeTruthy()
  })

  it('STOP from an unknown number with lead creation off still records the opt-out and one reply', async () => {
    fake.docs.delete('crm_leads/L1')
    fake.docs.set('shared_documents/crm_settings', { doc: { whatsapp: { inbound: { createLeadsFromUnknown: false } } } })
    await post(text('s12', 'stop'))
    expect(get(`wa_optouts/${KEY}`)).toMatchObject({ phoneKey: KEY, leadId: null })
    expect(list('wa_outbox/')).toHaveLength(1)
    expect(list('crm_leads/')).toHaveLength(0)
  })

  it('admin-configured keywords apply (BAND KARO default, custom list)', async () => {
    await post(text('s13', 'band karo'))
    expect(get('crm_leads/L1')?.waOptOut).toBe(true)
    fake.docs.set('shared_documents/crm_settings', { doc: { whatsapp: { optOutKeywords: ['RUKO'], optInKeywords: ['CHALU'] } } })
    await post(text('s14', 'chalu'))
    expect(get('crm_leads/L1')?.waOptOut).toBe(false)
    await post(text('s15', 'STOP'))
    expect(get('crm_leads/L1')?.waOptOut).toBe(false)
  })
})

describe('template status (AC: wa_templates/{name}_{lang})', () => {
  it('lowercase event is upper-cased and reason NONE is cleared', async () => {
    await post(template({ event: 'approved', message_template_name: 'site_visit', message_template_language: 'en_US', reason: 'NONE' }))
    expect(get('wa_templates/site_visit_en_US')).toMatchObject({ status: 'APPROVED', reason: '' })
  })

  it('keeps a real reason and merges over the existing doc', async () => {
    fake.docs.set('wa_templates/site_visit_en', { body: 'keep me', status: 'APPROVED' })
    await post(template({ event: 'PAUSED', message_template_name: 'site_visit', message_template_language: 'en', reason: 'LOW_QUALITY' }))
    expect(get('wa_templates/site_visit_en')).toMatchObject({ body: 'keep me', status: 'PAUSED', reason: 'LOW_QUALITY' })
  })

  it('ignores an event with no template name', async () => {
    expect((await post(template({ event: 'APPROVED', message_template_language: 'en' }))).statusCode).toBe(200)
    expect(list('wa_templates/')).toHaveLength(0)
  })
})

describe('idempotency and failures (AC: idempotent by wamid; Firestore error → 500; no phones/tokens in logs)', () => {
  it('a redelivered batch after a mid-batch failure finishes without duplicates', async () => {
    fake.docs.set('crm_leads/L1', { id: 'L1', phoneKey: KEY })
    const batch = wrap({ messages: [msg('f1', { text: { body: 'one' } }), msg('f2', { text: { body: 'STOP' } })], contacts: [{ wa_id: PHONE, profile: { name: 'Meera' } }] })
    fake.db.failAfter = 1
    expect((await post(batch)).statusCode).toBe(500)
    expect(get('wa_messages/f1')).toBeTruthy()
    expect(get('wa_messages/f2')).toBeUndefined()
    fake.db.failAfter = -1
    expect((await post(batch)).statusCode).toBe(200)
    expect((await post(batch)).statusCode).toBe(200)
    expect(list('lead_activities/')).toHaveLength(2)
    expect(list('wa_outbox/')).toHaveLength(1)
  })

  it('a Firestore error returns 500 and the log carries no phone, key or token', async () => {
    fake.db.fail = true
    expect((await post(text('x1', 'hi'))).statusCode).toBe(500)
    expect((await post(status('x2', 'read'))).statusCode).toBe(500)
    expect(logs.length).toBeGreaterThan(0)
    expectNoSecretsInLogs()
  })

  it('a Firestore error whose message names a phone-keyed document path is not logged verbatim', async () => {
    fake.db.fail = true
    fake.db.failMessage = `5 NOT_FOUND: no entity to update: documents/wa_optouts/${KEY}`
    expect((await post(text('x3', 'STOP'))).statusCode).toBe(500)
    expectNoSecretsInLogs()
  })

  it('the happy paths log no phone, key or token', async () => {
    await call({ method: 'GET', query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '1' } })
    await post(text('h1', 'hi'))
    await post(text('h2', 'STOP'))
    await post(status('h1', 'read'))
    const raw = Buffer.from('{}')
    await postRaw({}, raw, 'sha256=bad')
    expectNoSecretsInLogs()
  })
})
