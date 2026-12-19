import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { createGraphFake } from './graphFake'
import { DEFAULT_WHATSAPP } from './waSettings'
import { flushDue, processOutbox, quietUntil, type WaEnv } from './waSend'

// Same Firestore fake as waSend.test.ts, plus: limit(n) is honoured and Timestamp-like values (toMillis) survive reads.
type Data = Record<string, unknown>
const docs = new Map<string, Data>()
let autoId = 0
const copy = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(copy)
    : value && typeof value === 'object' ? ('toMillis' in value ? value : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v)])))
      : value
const snap = (path: string) => ({ id: path.split('/').pop(), exists: docs.has(path), data: () => (docs.has(path) ? copy(docs.get(path)) as Data : undefined) })
const write = (op: 'set' | 'update' | 'create', path: string, data: Data, options?: { merge?: boolean }) => {
  if (op === 'create' && docs.has(path)) throw new Error('ALREADY_EXISTS')
  if (op === 'update' && !docs.has(path)) throw new Error('NOT_FOUND')
  const merge = op === 'update' || options?.merge
  const prev = docs.get(path) ?? {}
  const next = merge ? { ...prev, ...Object.fromEntries(Object.entries(data).map(([k, v]) => [k, options?.merge && v && typeof v === 'object' && !Array.isArray(v) ? { ...(prev[k] as Data), ...(v as Data) } : v])) } : data
  docs.set(path, copy(next) as Data)
}
const ref = (path: string) => ({ path, get: async () => snap(path), update: async (data: Data) => write('update', path, data), set: async (data: Data) => write('set', path, data) })
let chain: Promise<unknown> = Promise.resolve()
const db = {
  doc: ref,
  collection: (name: string) => {
    type Filter = [string, string, unknown]
    const test = ([field, op, value]: Filter, data: Data | undefined) => {
      const actual = data?.[field] ?? (op === '==' ? undefined : 0) // an absent numeric field counts as 0, so enqueuers writing sendAfter: 0 and omitting it behave alike
      return op === '<=' ? (actual as number) <= (value as number) : actual === value
    }
    const query = (filters: Filter[], max = Infinity, order = ''): Record<string, unknown> => ({
      where: (field: string, op: string, value: unknown) => query([...filters, [field, op, value]], max, order),
      orderBy: (field: string) => query(filters, max, field),
      limit: (n: number) => query(filters, n, order),
      get: async () => {
        const found = [...docs.keys()].filter(path => path.startsWith(`${name}/`) && filters.every(f => test(f, docs.get(path))))
        if (order) found.sort((a, b) => Number(docs.get(a)?.[order] ?? 0) - Number(docs.get(b)?.[order] ?? 0))
        return { docs: found.slice(0, max).map(snap) }
      },
    })
    return { doc: (id?: string) => ref(`${name}/${id ?? `auto-${++autoId}`}`), ...(query([]) as object) }
  },
  runTransaction: <TResult>(work: (tx: unknown) => Promise<TResult>): Promise<TResult> => {
    const run = chain.then(async () => {
      const pending: Array<() => void> = []
      const tx = {
        get: async (r: { path: string }) => snap(r.path),
        set: (r: { path: string }, data: Data, o?: { merge?: boolean }) => pending.push(() => write('set', r.path, data, o)),
        update: (r: { path: string }, data: Data) => pending.push(() => write('update', r.path, data)),
      }
      const result = await work(tx)
      pending.forEach(apply => apply())
      return result
    })
    chain = run.catch(() => undefined)
    return run
  },
  batch: () => {
    const pending: Array<() => void> = []
    return {
      set: (r: { path: string }, data: Data, o?: { merge?: boolean }) => pending.push(() => write('set', r.path, data, o)),
      create: (r: { path: string }, data: Data) => pending.push(() => write('create', r.path, data)),
      update: (r: { path: string }, data: Data) => pending.push(() => write('update', r.path, data)),
      commit: async () => pending.forEach(apply => apply()),
    }
  },
} as unknown as Firestore

const fake = createGraphFake()
const NOW = Date.parse('2026-12-19T08:00:00Z') // 13:30 IST
const HOUR = 3600_000
const DAY = 24 * HOUR
const WEEK = 7 * DAY
const TOKEN = 'EAAB+secret/token=1'
let env: WaEnv
beforeAll(async () => { env = { token: TOKEN, phoneNumberId: '555', base: await fake.start(), now: NOW } })
afterAll(() => fake.stop())

const settings = (patch: Record<string, unknown> = {}) => docs.set('shared_documents/crm_settings', { doc: { whatsapp: { ...DEFAULT_WHATSAPP, enabled: true, ...patch } } })
const noQuiet = () => settings({ quietHours: { ...DEFAULT_WHATSAPP.quietHours, enabled: false } })
const lead = (id = 'L1', patch: Data = {}) => docs.set(`crm_leads/${id}`, { phone: '99999 00001', waOptIn: true, ...patch })
const outbox = (id: string, patch: Data = {}) => docs.set(`wa_outbox/${id}`, { leadId: 'L1', category: 'utility', template: { name: 'hello', language: 'en', params: ['Asha'] }, body: 'Hi Asha', status: 'queued', ...patch })
const textReply = (id: string, patch: Data = {}) => outbox(id, { category: 'service', template: undefined, text: 'Thanks', ...patch })
const get = (path: string) => docs.get(path) as Data
const sends = () => fake.requests.filter(r => r.path === '/555/messages')
const sentTo = () => sends().map(r => (r.body as { to: string }).to)
const fillStats = (date: string, count: number) =>
  docs.set(`wa_stats/${date}`, { recipients: Object.fromEntries(Array.from({ length: count }, (_, i) => [`9180000${String(i).padStart(5, '0')}`, true])) })
const recipientCount = (date: string) => Object.keys((get(`wa_stats/${date}`)?.recipients ?? {}) as Data).length

beforeEach(() => {
  docs.clear(); fake.reset(); chain = Promise.resolve(); env.now = NOW; env.phoneNumberId = '555'; env.token = TOKEN
  settings(); lead(); docs.set('wa_templates/hello_en', { status: 'APPROVED' })
})

describe('quietUntil boundaries (21:00-09:00 IST)', () => {
  const quiet = DEFAULT_WHATSAPP.quietHours
  it.each([
    ['20:59:59 IST is outside', '2026-12-19T15:29:59Z', null],
    ['21:00:00 IST is inside, ends next 09:00', '2026-12-19T15:30:00Z', '2026-12-20T03:30:00Z'],
    ['08:59:59 IST is inside, ends at 09:00:00', '2026-12-20T03:29:59Z', '2026-12-20T03:30:00Z'],
    ['08:59:59.999 IST lands exactly on 09:00:00.000', '2026-12-20T03:29:59.999Z', '2026-12-20T03:30:00Z'],
    ['09:00:00 IST is outside', '2026-12-20T03:30:00Z', null],
    ['23:30 IST on month end rolls to the 1st', '2026-01-31T18:00:00Z', '2026-02-01T03:30:00Z'],
    ['21:30 IST on Nov 30 rolls to Dec 1', '2026-11-30T16:00:00Z', '2026-12-01T03:30:00Z'],
    ['01:30 IST on Jan 1 (still Dec 31 in UTC) rolls to Jan 1 09:00', '2026-12-31T20:00:00Z', '2027-01-01T03:30:00Z'],
    ['21:00 IST on Dec 31 rolls into the new year', '2026-12-31T15:30:00Z', '2027-01-01T03:30:00Z'],
  ])('%s', (_label, at, expected) => {
    expect(quietUntil(Date.parse(at), quiet)).toBe(expected === null ? null : Date.parse(expected))
  })

  it('disabled or zero-length windows never hold', () => {
    expect(quietUntil(Date.parse('2026-12-19T16:00:00Z'), { ...quiet, enabled: false })).toBeNull()
    expect(quietUntil(Date.parse('2026-12-19T16:00:00Z'), { ...quiet, start: '21:00', end: '21:00' })).toBeNull()
  })
})

describe('processOutbox quiet hours', () => {
  it('automated send at 21:00:00 IST is queued with sendAfter next morning and no Graph call', async () => {
    env.now = Date.parse('2026-12-19T15:30:00Z'); outbox('o1')
    expect(await processOutbox(db, 'o1', env)).toBe('queued')
    expect(get('wa_outbox/o1')).toMatchObject({ status: 'queued', reason: 'quiet_hours', sendAfter: Date.parse('2026-12-20T03:30:00Z') })
    expect(sends()).toHaveLength(0)
  })

  it('automated send at 20:59:59 IST goes out', async () => {
    env.now = Date.parse('2026-12-19T15:29:59Z'); outbox('o1')
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
  })

  it('automated send at 09:00:00 IST goes out, 08:59:59 is held to 09:00', async () => {
    env.now = Date.parse('2026-12-20T03:29:59Z'); outbox('o1')
    expect(await processOutbox(db, 'o1', env)).toBe('queued')
    env.now = get('wa_outbox/o1').sendAfter as number
    expect(env.now).toBe(Date.parse('2026-12-20T03:30:00Z'))
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
  })

  it.each([
    ['human template', { human: true }],
    ['ignoreOptOut (STOP confirmation)', { ignoreOptOut: true }],
  ])('%s bypasses quiet hours', async (_label, patch) => {
    env.now = Date.parse('2026-12-19T17:00:00Z'); outbox('o1', patch)
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
  })

  it('service text reply inside the 24 h window bypasses quiet hours', async () => {
    env.now = Date.parse('2026-12-19T17:00:00Z'); lead('L1', { waLastInboundAt: env.now - HOUR }); textReply('o1')
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
  })

  // Recorded behaviour: with appliesTo 'all' a human *template* is held; only human free text bypasses.
  it('appliesTo all: human template is held, human text still bypasses', async () => {
    settings({ quietHours: { ...DEFAULT_WHATSAPP.quietHours, appliesTo: 'all' } })
    env.now = Date.parse('2026-12-19T17:00:00Z'); lead('L1', { waLastInboundAt: env.now - HOUR })
    outbox('o1', { human: true }); textReply('o2', { human: true })
    expect(await processOutbox(db, 'o1', env)).toBe('queued')
    expect(await processOutbox(db, 'o2', env)).toBe('sent')
  })
})

describe('daily recipient cap (200 unique wa_id per IST date)', () => {
  it('199 existing recipients: the 200th new recipient is sent', async () => {
    fillStats('2026-12-19', 199); outbox('o1')
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
    expect(recipientCount('2026-12-19')).toBe(200)
  })

  it('200 existing recipients: the 201st is queued to the next IST midnight', async () => {
    fillStats('2026-12-19', 200); outbox('o1')
    expect(await processOutbox(db, 'o1', env)).toBe('queued')
    expect(get('wa_outbox/o1')).toMatchObject({ reason: 'daily_cap', sendAfter: Date.parse('2026-12-19T18:30:00Z') })
    expect(sends()).toHaveLength(0)
    expect(recipientCount('2026-12-19')).toBe(200)
  })

  it('a recipient already counted today still sends when the cap is full and counts once', async () => {
    fillStats('2026-12-19', 199); outbox('o1'); outbox('o2')
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
    expect(await processOutbox(db, 'o2', env)).toBe('sent')
    expect(recipientCount('2026-12-19')).toBe(200)
    expect(sends()).toHaveLength(2)
  })

  it('human sends bypass the cap and are not counted', async () => {
    fillStats('2026-12-19', 200); outbox('o1', { human: true })
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
    expect(recipientCount('2026-12-19')).toBe(200)
  })

  it('IST date rolls over at 18:30Z', async () => {
    noQuiet(); fillStats('2026-12-19', 200)
    env.now = Date.parse('2026-12-19T18:29:59.999Z'); outbox('o1')
    expect(await processOutbox(db, 'o1', env)).toBe('queued')
    expect(get('wa_outbox/o1').sendAfter).toBe(Date.parse('2026-12-19T18:30:00Z'))
    env.now = Date.parse('2026-12-19T18:30:00Z')
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
    expect(recipientCount('2026-12-20')).toBe(1)
    expect(recipientCount('2026-12-19')).toBe(200)
  })
})

describe('weekly marketing cap (2 per lead per 7 days)', () => {
  it('a marketing send exactly 7 days old no longer counts', async () => {
    lead('L1', { waMarketingAt: [NOW - WEEK, NOW - HOUR] }); outbox('o1', { category: 'marketing' })
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
    expect(get('crm_leads/L1').waMarketingAt).toEqual([NOW - HOUR, NOW])
  })

  it('a marketing send 7 days minus 1 ms old still counts', async () => {
    lead('L1', { waMarketingAt: [NOW - WEEK + 1, NOW - HOUR] }); outbox('o1', { category: 'marketing' })
    expect(await processOutbox(db, 'o1', env)).toBe('held')
    expect(get('wa_outbox/o1').reason).toBe('weekly_cap')
    expect(sends()).toHaveLength(0)
  })

  it('utility sends do not touch waMarketingAt', async () => {
    lead('L1', { waMarketingAt: [NOW - 1, NOW - 2] }); outbox('o1')
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
    expect(get('crm_leads/L1').waMarketingAt).toEqual([NOW - 1, NOW - 2])
  })
})

describe('consent', () => {
  it('waOptOut true + ignoreOptOut sends; a string "true" is treated as opted out', async () => {
    lead('L1', { waOptOut: true }); outbox('o1', { ignoreOptOut: true })
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
    lead('L2', { waOptOut: 'true' }); outbox('o2', { leadId: 'L2' })
    expect(await processOutbox(db, 'o2', env)).toBe('held')
    expect(get('wa_outbox/o2').reason).toBe('opted_out')
  })

  it('marketing: waOptIn must be strictly true; not required when the setting is off', async () => {
    lead('L1', { waOptIn: 'yes' }); outbox('o1', { category: 'marketing' })
    expect(await processOutbox(db, 'o1', env)).toBe('held')
    expect(get('wa_outbox/o1').reason).toBe('not_opted_in')
    settings({ optInRequiredForMarketing: false }); lead('L2', { waOptIn: undefined }); outbox('o2', { leadId: 'L2', category: 'marketing' })
    expect(await processOutbox(db, 'o2', env)).toBe('sent')
  })
})

describe('24 h session window for free text', () => {
  it.each([
    ['ISO string 1 h ago', () => new Date(NOW - HOUR).toISOString(), 'sent'],
    ['ms 1 h ago', () => NOW - HOUR, 'sent'],
    ['Timestamp-like 1 h ago', () => ({ toMillis: () => NOW - HOUR }), 'sent'],
    ['exactly 24 h ago', () => NOW - DAY, 'sent'],
    ['24 h + 1 ms ago', () => NOW - DAY - 1, 'failed'],
    ['invalid string', () => 'not a date', 'failed'],
    ['missing', () => undefined, 'failed'],
    ['null', () => null, 'failed'],
    // Recorded: a future timestamp (clock skew / bad data) opens the window.
    ['future time', () => NOW + HOUR, 'sent'],
  ])('waLastInboundAt %s -> %s', async (_label, value, expected) => {
    lead('L1', { waLastInboundAt: value() }); textReply('o1')
    expect(await processOutbox(db, 'o1', env)).toBe(expected)
    if (expected === 'failed') { expect(get('wa_outbox/o1').reason).toBe('session_closed'); expect(sends()).toHaveLength(0) }
  })

  it('templates ignore the window', async () => {
    lead('L1', { waLastInboundAt: NOW - 30 * DAY }); outbox('o1')
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
  })
})

describe('template edge cases', () => {
  it('an empty template name fails template_not_approved without a Graph call', async () => {
    outbox('o1', { template: { name: '', language: 'en', params: [] } })
    expect(await processOutbox(db, 'o1', env)).toBe('failed')
    expect(get('wa_outbox/o1').reason).toBe('template_not_approved')
    expect(sends()).toHaveLength(0)
  })

  it('an unknown language fails template_not_approved', async () => {
    outbox('o1', { template: { name: 'hello', language: 'xx', params: [] } })
    expect(await processOutbox(db, 'o1', env)).toBe('failed')
    expect(get('wa_outbox/o1').reason).toBe('template_not_approved')
  })

  it('empty params send no components', async () => {
    outbox('o1', { template: { name: 'hello', language: 'en', params: [] } })
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
    expect((sends()[0].body as { template: Data }).template.components).toBeUndefined()
  })

  it('null/undefined params are sent as empty text', async () => {
    outbox('o1', { template: { name: 'hello', language: 'en', params: ['Asha', null, undefined] } })
    await processOutbox(db, 'o1', env)
    const parameters = (sends()[0].body as { template: { components: { parameters: Data[] }[] } }).template.components[0].parameters
    expect(parameters).toEqual([{ type: 'text', text: 'Asha' }, { type: 'text', text: '' }, { type: 'text', text: '' }])
  })

  it('a missing params array is treated as no params', async () => {
    outbox('o1', { template: { name: 'hello', language: 'en' } })
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
    expect((sends()[0].body as { template: Data }).template.components).toBeUndefined()
  })
})

describe('Graph errors and retries', () => {
  it('a non-retryable 400 fails at once with one call and no attempts', async () => {
    outbox('o1'); fake.inject('messages', { status: 400, code: 100 })
    expect(await processOutbox(db, 'o1', env)).toBe('failed')
    expect(get('wa_outbox/o1')).toMatchObject({ reason: 'graph_100' })
    expect(get('wa_outbox/o1').attempts).toBeUndefined()
    expect(sends()).toHaveLength(1)
  })

  it('a retry does not double-count the daily cap or the weekly marketing cap', async () => {
    outbox('o1', { category: 'marketing' }); fake.inject('messages', { status: 503, times: 1 })
    expect(await processOutbox(db, 'o1', env)).toBe('queued')
    expect(get('wa_outbox/o1')).toMatchObject({ reason: 'retry', attempts: 1, reserved: true, sendAfter: NOW + 30_000 })
    env.now = NOW + 30_000
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
    expect(recipientCount('2026-12-19')).toBe(1)
    expect(get('crm_leads/L1').waMarketingAt).toEqual([NOW])
  })

  it.each([
    [0, 30], [1, 120], [2, 600], [3, 3600], [4, 21600],
  ])('re-run with attempts=%s requeues after %ss', async (attempts, seconds) => {
    outbox('o1', { attempts, reserved: true }); fake.inject('messages', { status: 500 })
    expect(await processOutbox(db, 'o1', env)).toBe('queued')
    expect(get('wa_outbox/o1')).toMatchObject({ attempts: attempts + 1, sendAfter: NOW + seconds * 1000 })
  })

  it('re-run with attempts=5 fails retries_exhausted', async () => {
    outbox('o1', { attempts: 5, reserved: true }); fake.inject('messages', { status: 500 })
    expect(await processOutbox(db, 'o1', env)).toBe('failed')
    expect(get('wa_outbox/o1')).toMatchObject({ reason: 'retries_exhausted', attempts: 6 })
  })

  it('a Graph success with no messages[0].id fails no_wamid and writes no message/activity', async () => {
    outbox('o1'); fake.set('messages', { messaging_product: 'whatsapp', messages: [] })
    expect(await processOutbox(db, 'o1', env)).toBe('failed')
    expect(get('wa_outbox/o1').reason).toBe('no_wamid')
    expect([...docs.keys()].some(p => p.startsWith('wa_messages/') || p.startsWith('lead_activities/'))).toBe(false)
  })
})

describe('claim, dedupe and concurrency', () => {
  it('two triggers for the same doc at once make one Graph call', async () => {
    outbox('o1')
    const results = await Promise.all([processOutbox(db, 'o1', env), processOutbox(db, 'o1', env)])
    expect(results.sort()).toEqual([null, 'sent'].sort())
    expect(sends()).toHaveLength(1)
  })

  it('trigger and flushDue racing on the same doc make one Graph call', async () => {
    outbox('o1')
    await Promise.all([processOutbox(db, 'o1', env), flushDue(db, env)])
    expect(sends()).toHaveLength(1)
  })

  it('a dedupeKey reused by another outbox id is released when the first one failed', async () => {
    outbox('o1', { dedupeKey: 'k1' }); fake.inject('messages', { status: 400, code: 100, times: 1 })
    expect(await processOutbox(db, 'o1', env)).toBe('failed')
    outbox('o2', { dedupeKey: 'k1' })
    expect(await processOutbox(db, 'o2', env)).toBe('sent')
    expect(sends()).toHaveLength(2)
  })

  it('the same id re-claiming its own dedupeKey after a retry is not a duplicate', async () => {
    outbox('o1', { dedupeKey: 'k1' }); fake.inject('messages', { status: 500, times: 1 })
    expect(await processOutbox(db, 'o1', env)).toBe('queued')
    env.now = NOW + 30_000
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
  })

  it.each(['sent', 'failed', 'held', 'sending'])('an item already %s is not claimed again', async status => {
    outbox('o1', { status })
    expect(await processOutbox(db, 'o1', env)).toBeNull()
    expect(sends()).toHaveLength(0)
  })

  it('an item whose sendAfter is in the future is not claimed', async () => {
    outbox('o1', { sendAfter: NOW + 1 })
    expect(await processOutbox(db, 'o1', env)).toBeNull()
    expect(get('wa_outbox/o1').status).toBe('queued')
  })

  it('an item stuck in sending (crash) is requeued as a retry after 10 minutes', async () => {
    outbox('o1', { status: 'sending', claimedAt: NOW })
    env.now = NOW + 9 * 60_000
    expect(await flushDue(db, env)).toBe(0)
    expect(get('wa_outbox/o1').status).toBe('sending')
    env.now = NOW + 10 * 60_000
    expect(await flushDue(db, env)).toBe(0)
    expect(get('wa_outbox/o1')).toMatchObject({ status: 'queued', attempts: 1, reason: 'retry', sendAfter: env.now + 30_000 })
    env.now += 30_000
    expect(await flushDue(db, env)).toBe(1)
    expect(sends()).toHaveLength(1)
  })
})

describe('flushDue', () => {
  it('picks up only due items', async () => {
    outbox('due', { sendAfter: NOW }); outbox('nosendafter'); outbox('later', { sendAfter: NOW + 1 }); outbox('held', { status: 'held' })
    expect(await flushDue(db, env)).toBe(2)
    expect(get('wa_outbox/later').status).toBe('queued')
    expect(get('wa_outbox/held').status).toBe('held')
  })

  it('processes due items in sendAfter order', async () => {
    noQuiet()
    for (const [id, phone, after] of [['c', '9000000003', NOW - 1_000], ['a', '9000000001', NOW - 3_000], ['b', '9000000002', NOW - 2_000]] as const) {
      lead(`L${id}`, { phone }); outbox(id, { leadId: `L${id}`, sendAfter: after })
    }
    await flushDue(db, env)
    expect(sentTo()).toEqual(['919000000001', '919000000002', '919000000003'])
  })

  it('is capped at 100 per run', async () => {
    for (let i = 0; i < 105; i++) outbox(`o${String(i).padStart(3, '0')}`)
    expect(await flushDue(db, env)).toBe(100)
    expect([...docs.entries()].filter(([p, d]) => p.startsWith('wa_outbox/') && d.status === 'queued')).toHaveLength(5)
  }, 30_000)

  it('a due item is not starved by 500 earlier queued items that are not yet due', async () => {
    for (let i = 0; i < 500; i++) outbox(`f${String(i).padStart(3, '0')}`, { sendAfter: NOW + DAY })
    outbox('zdue')
    expect(await flushDue(db, env)).toBe(1)
    expect(get('wa_outbox/zdue').status).toBe('sent')
  }, 30_000)
})

describe('lead and phone edge cases', () => {
  it('archived lead (archived: 1) fails lead_archived', async () => {
    lead('L1', { archived: 1 }); outbox('o1')
    expect(await processOutbox(db, 'o1', env)).toBe('failed')
    expect(get('wa_outbox/o1').reason).toBe('lead_archived')
  })

  it.each([undefined, '', '12345', 'n/a'])('phone %j fails no_phone', async phone => {
    lead('L1', { phone }); outbox('o1')
    expect(await processOutbox(db, 'o1', env)).toBe('failed')
    expect(get('wa_outbox/o1').reason).toBe('no_phone')
    expect(sends()).toHaveLength(0)
  })

  it.each([
    ['spaces, no +', '99999 00001', '919999900001'],
    ['+91 with spaces and dash', '+91 99999-00001', '919999900001'],
    ['91 without +', '919999900001', '919999900001'],
    ['leading trunk 0', '099999 00001', '919999900001'],
  ])('phone with %s normalises to the wa_id', async (_label, phone, expected) => {
    lead('L1', { phone }); outbox('o1')
    await processOutbox(db, 'o1', env)
    expect(sentTo()).toEqual([expected])
  })

  it('a `to` override wins over the lead phone', async () => {
    outbox('o1', { to: '+44 7700 900123' })
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
    expect(sentTo()).toEqual(['447700900123'])
    expect(get('wa_messages/wamid.FAKE').to).toBe('447700900123')
  })

  it('an unusable `to` override fails no_phone even if the lead has a phone', async () => {
    outbox('o1', { to: 'abc' })
    expect(await processOutbox(db, 'o1', env)).toBe('failed')
    expect(get('wa_outbox/o1').reason).toBe('no_phone')
  })
})

describe('records, configuration and token hygiene', () => {
  it('wa_messages is merged and the activity is kind whatsapp via WhatsApp Cloud', async () => {
    docs.set('wa_messages/wamid.FAKE', { webhookField: 'kept' }); outbox('o1')
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
    expect(get('wa_messages/wamid.FAKE')).toMatchObject({ webhookField: 'kept', status: 'sent', leadId: 'L1', outboxId: 'o1' })
    const activity = [...docs.entries()].find(([path]) => path.startsWith('lead_activities/'))?.[1] as Data
    expect(activity).toMatchObject({ kind: 'whatsapp', lead_id: 'L1', meta: { via: 'WhatsApp Cloud', wamid: 'wamid.FAKE', outboxId: 'o1' } })
  })

  it.each([
    ['token not-set', { token: 'not-set' }],
    ['token empty', { token: '' }],
    ['phone id not-set', { phoneNumberId: 'not-set' }],
    ['phone id empty', { phoneNumberId: '' }],
  ])('%s -> failed not_configured, no Graph call', async (_label, patch) => {
    Object.assign(env, patch); outbox('o1')
    expect(await processOutbox(db, 'o1', env)).toBe('failed')
    expect(get('wa_outbox/o1').reason).toBe('not_configured')
    expect(fake.requests).toHaveLength(0)
  })

  it('the token never appears in any doc or console output across retry, exhaustion and permanent errors', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => undefined))
    try {
      outbox('o1'); fake.inject('messages', { status: 500 })
      await processOutbox(db, 'o1', env)
      outbox('o2', { attempts: 5, reserved: true }); await processOutbox(db, 'o2', env)
      fake.inject('messages', { status: 400, code: 131026 }); outbox('o3'); await processOutbox(db, 'o3', env)
      expect(get('wa_outbox/o1').error).toBeTruthy()
      expect(JSON.stringify([...docs.entries()])).not.toContain(TOKEN)
      for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(TOKEN)
    } finally {
      spies.forEach(spy => spy.mockRestore())
    }
  })
})
