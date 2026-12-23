import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { createGraphFake } from './graphFake'
import { DEFAULT_WHATSAPP } from './waSettings'
import { flushDue, processOutbox, quietUntil, type WaEnv } from './waSend'

type Data = Record<string, unknown>
const docs = new Map<string, Data>()
let autoId = 0
const snap = (path: string) => ({ id: path.split('/').pop(), exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
const write = (op: 'set' | 'update' | 'create', path: string, data: Data, options?: { merge?: boolean }) => {
  if (op === 'create' && docs.has(path)) throw new Error('ALREADY_EXISTS')
  if (op === 'update' && !docs.has(path)) throw new Error('NOT_FOUND')
  const merge = op === 'update' || options?.merge
  const prev = docs.get(path) ?? {}
  // set+merge merges one level deep, enough for wa_stats.recipients
  const next = merge ? { ...prev, ...Object.fromEntries(Object.entries(data).map(([k, v]) => [k, options?.merge && v && typeof v === 'object' && !Array.isArray(v) ? { ...(prev[k] as Data), ...(v as Data) } : v])) } : data
  docs.set(path, structuredClone(next))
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
      set: (r: { path: string }, data: Data) => pending.push(() => write('set', r.path, data)),
      create: (r: { path: string }, data: Data) => pending.push(() => write('create', r.path, data)),
      update: (r: { path: string }, data: Data) => pending.push(() => write('update', r.path, data)),
      commit: async () => pending.forEach(apply => apply()),
    }
  },
} as unknown as Firestore

const fake = createGraphFake()
const NOW = Date.parse('2026-12-19T08:00:00Z') // 13:30 IST
const TOKEN = 'EAAB+secret/token=1'
let env: WaEnv
beforeAll(async () => { env = { token: TOKEN, phoneNumberId: '555', base: await fake.start(), now: NOW } })
afterAll(() => fake.stop())

const settings = (patch: Record<string, unknown> = {}) => docs.set('shared_documents/crm_settings', { doc: { whatsapp: { ...DEFAULT_WHATSAPP, enabled: true, ...patch } } })
const lead = (id = 'L1', patch: Data = {}) => docs.set(`crm_leads/${id}`, { phone: '99999 00001', waOptIn: true, ...patch })
const outbox = (id: string, patch: Data = {}) => docs.set(`wa_outbox/${id}`, { leadId: 'L1', category: 'utility', template: { name: 'hello', language: 'en', params: ['Asha'] }, body: 'Hi Asha', status: 'queued', ...patch })
const get = (path: string) => docs.get(path) as Data
const sends = () => fake.requests.filter(r => r.path === '/555/messages')

beforeEach(() => {
  docs.clear(); fake.reset(); chain = Promise.resolve(); env.now = NOW; env.phoneNumberId = '555'; env.token = TOKEN
  settings(); lead(); docs.set('wa_templates/hello_en', { status: 'APPROVED' })
})

describe('processOutbox', () => {
  it('sends a template once and records message, activity and status', async () => {
    outbox('o1')
    expect(await processOutbox(db, 'o1', env)).toBe('sent')
    expect(sends()).toHaveLength(1)
    expect(sends()[0].body).toMatchObject({ to: '919999900001', type: 'template', template: { name: 'hello', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Asha' }] }] } })
    expect(get('wa_outbox/o1')).toMatchObject({ status: 'sent', wamid: 'wamid.FAKE' })
    expect(get('wa_messages/wamid.FAKE')).toMatchObject({ leadId: 'L1', status: 'sent', direction: 'out' })
    const activity = [...docs.entries()].find(([path]) => path.startsWith('lead_activities/'))?.[1] as Data
    expect(activity).toMatchObject({ lead_id: 'L1', kind: 'whatsapp', meta: { status: 'sent', direction: 'out', wamid: 'wamid.FAKE' } })
    expect(await processOutbox(db, 'o1', env)).toBeNull()
    expect(sends()).toHaveLength(1)
  })

  it('concurrent runs of one doc send once', async () => {
    outbox('o1')
    await Promise.all([processOutbox(db, 'o1', env), processOutbox(db, 'o1', env)])
    expect(sends()).toHaveLength(1)
  })

  it('same dedupeKey twice sends once', async () => {
    outbox('o1', { dedupeKey: 'new_lead:L1:t' }); outbox('o2', { dedupeKey: 'new_lead:L1:t' })
    await processOutbox(db, 'o1', env); await processOutbox(db, 'o2', env)
    expect(sends()).toHaveLength(1)
    expect(get('wa_outbox/o2')).toMatchObject({ status: 'held', reason: 'duplicate' })
  })

  it('fails not_configured without calling Graph', async () => {
    outbox('o1'); env.phoneNumberId = 'not-set'
    await processOutbox(db, 'o1', env)
    expect(get('wa_outbox/o1')).toMatchObject({ status: 'failed', reason: 'not_configured' })
    expect(fake.requests).toHaveLength(0)
  })

  it('holds opted-out leads and non-opted-in marketing, but sends utility to unknown consent', async () => {
    lead('L1', { waOptOut: true }); outbox('o1')
    await processOutbox(db, 'o1', env)
    expect(get('wa_outbox/o1')).toMatchObject({ status: 'held', reason: 'opted_out' })
    lead('L1', {}); docs.set('crm_leads/L1', { phone: '9999900001' }); outbox('o2', { category: 'marketing' }); outbox('o3')
    await processOutbox(db, 'o2', env); await processOutbox(db, 'o3', env)
    expect(get('wa_outbox/o2')).toMatchObject({ status: 'held', reason: 'not_opted_in' })
    expect(get('wa_outbox/o3').status).toBe('sent')
  })

  it('STOP reply ignores opt-out, quiet hours and caps', async () => {
    env.now = Date.parse('2026-12-19T17:00:00Z')
    settings({ limits: { ...DEFAULT_WHATSAPP.limits, dailyRecipientCap: 1 } })
    lead('L1', { waOptOut: true, waLastInboundAt: new Date(env.now).toISOString() })
    docs.set('wa_stats/2026-12-19', { recipients: { '910000000000': true } })
    outbox('optout-w1', { template: undefined, text: 'bye', to: '+919999900001', ignoreOptOut: true, category: 'service', dedupeKey: 'optout:w1' })
    expect(await processOutbox(db, 'optout-w1', env)).toBe('sent')
    expect(sends()[0].body).toMatchObject({ to: '919999900001', type: 'text' })
  })

  it('fails templates that are not approved', async () => {
    docs.set('wa_templates/hello_en', { status: 'PENDING' }); outbox('o1')
    await processOutbox(db, 'o1', env)
    expect(get('wa_outbox/o1')).toMatchObject({ status: 'failed', reason: 'template_not_approved' })
    expect(fake.requests).toHaveLength(0)
  })

  it('fails archived and missing leads', async () => {
    lead('L1', { archived: true }); outbox('o1'); outbox('o2', { leadId: 'nope' })
    await processOutbox(db, 'o1', env); await processOutbox(db, 'o2', env)
    expect(get('wa_outbox/o1').reason).toBe('lead_archived')
    expect(get('wa_outbox/o2').reason).toBe('lead_not_found')
  })

  it('text needs an open 24 h window', async () => {
    outbox('o1', { template: undefined, text: 'hi', category: 'service', human: true })
    await processOutbox(db, 'o1', env)
    expect(get('wa_outbox/o1')).toMatchObject({ status: 'failed', reason: 'session_closed' })
    lead('L1', { waLastInboundAt: new Date(NOW - 3600_000).toISOString() }); outbox('o2', { template: undefined, text: 'hi', category: 'service', human: true })
    await processOutbox(db, 'o2', env)
    expect(get('wa_outbox/o2').status).toBe('sent')
    expect(sends()[0].body).toMatchObject({ type: 'text', text: { body: 'hi' } })
  })

  it('sends interactive list, buttons and media with Meta payload shapes', async () => {
    lead('L1', { waLastInboundAt: NOW - 3600_000 })
    const base = { template: undefined, category: 'service', body: undefined }
    outbox('l', { ...base, interactive: { type: 'list', header: 'H', body: 'Pick', footer: 'F', button: 'Open', rows: [{ id: 'n:a', title: 'A', description: 'd' }, { id: 'n:b', title: 'B' }] } })
    outbox('b', { ...base, interactive: { type: 'button', body: 'Sure?', buttons: [{ id: 'c:yes', title: 'Yes' }] } })
    outbox('m', { ...base, media: { type: 'document', link: 'https://x.test/a.pdf', filename: 'a.pdf', caption: 'Brochure' } })
    outbox('i', { ...base, media: { type: 'image', link: 'https://x.test/a.png' } })
    for (const id of ['l', 'b', 'm', 'i']) expect(await processOutbox(db, id, env)).toBe('sent')
    const [list, button, doc, image] = sends().map(r => r.body)
    expect(list).toMatchObject({ type: 'interactive', interactive: { type: 'list', header: { type: 'text', text: 'H' }, body: { text: 'Pick' }, footer: { text: 'F' }, action: { button: 'Open', sections: [{ rows: [{ id: 'n:a', title: 'A', description: 'd' }, { id: 'n:b', title: 'B' }] }] } } })
    expect(button).toMatchObject({ interactive: { type: 'button', action: { buttons: [{ type: 'reply', reply: { id: 'c:yes', title: 'Yes' } }] } } })
    expect(doc).toMatchObject({ type: 'document', document: { link: 'https://x.test/a.pdf', filename: 'a.pdf', caption: 'Brochure' } })
    expect(image).toMatchObject({ type: 'image', image: { link: 'https://x.test/a.png' } })
  })

  it('timeline body lists row titles; interactive bypasses quiet hours and needs the window', async () => {
    env.now = Date.parse('2026-12-19T17:00:00Z') // 22:30 IST
    const item = { template: undefined, body: undefined, category: 'service', interactive: { type: 'list', body: 'Pick', rows: [{ id: 'n:a', title: 'Alpha' }, { id: 'n:b', title: 'Beta' }] } }
    outbox('o1', item)
    await processOutbox(db, 'o1', env)
    expect(get('wa_outbox/o1')).toMatchObject({ status: 'failed', reason: 'session_closed' })
    lead('L1', { waLastInboundAt: env.now }); outbox('o2', item)
    expect(await processOutbox(db, 'o2', env)).toBe('sent')
    expect(get('wa_messages/wamid.FAKE').body).toBe('Pick\n• Alpha\n• Beta')
  })

  it('bot outbox items mark the message bot: true, others do not', async () => {
    lead('L1', { waLastInboundAt: NOW - 3600_000 })
    outbox('o1', { template: undefined, category: 'service', text: 'a', source: 'bot' }); outbox('o2', { template: undefined, category: 'service', text: 'b' })
    await processOutbox(db, 'o1', env)
    expect(get('wa_messages/wamid.FAKE')).toMatchObject({ bot: true })
    docs.delete('wa_messages/wamid.FAKE')
    await processOutbox(db, 'o2', env)
    expect(get('wa_messages/wamid.FAKE')).not.toHaveProperty('bot')
  })

  it('a later part of a reply waits for an earlier one in retry, then follows it', async () => {
    lead('L1', { waLastInboundAt: NOW - 3600_000 })
    const part = { template: undefined, category: 'service', body: undefined }
    outbox('p0', { ...part, text: 'first', seq: 0 }); outbox('p1', { ...part, text: 'second', seq: 1, after: 'p0' })
    fake.inject('messages', { status: 500, times: 1 })
    expect(await processOutbox(db, 'p0', env)).toBe('queued')
    expect(await processOutbox(db, 'p1', env)).toBeNull()
    expect(get('wa_outbox/p1').status).toBe('queued')
    env.now = NOW + 60_000
    expect(await processOutbox(db, 'p0', env)).toBe('sent')
    expect(get('wa_outbox/p1').status).toBe('sent')
    expect(sends().map(r => ((r.body as Data).text as Data).body)).toEqual(['first', 'first', 'second'])
  })

  it('a later part goes out when the earlier one failed for good', async () => {
    lead('L1', { waLastInboundAt: NOW - 3600_000 })
    outbox('q0', { template: undefined, category: 'service', body: undefined, text: '', interactive: undefined, seq: 0 }); outbox('q1', { template: undefined, category: 'service', body: undefined, text: 'next', seq: 1, after: 'q0' })
    expect(await processOutbox(db, 'q0', env)).toBe('failed')
    expect(get('wa_outbox/q1').status).toBe('sent')
  })

  it('text with a link gets preview_url', async () => {
    lead('L1', { waLastInboundAt: NOW - 3600_000 })
    outbox('o1', { template: undefined, category: 'service', text: 'see https://x.test' }); outbox('o2', { template: undefined, category: 'service', text: 'plain' })
    await processOutbox(db, 'o1', env); await processOutbox(db, 'o2', env)
    expect(sends().map(r => (r.body as Data).text)).toMatchObject([{ preview_url: true }, { preview_url: false }])
  })

  it('queues in quiet hours with sendAfter, and human replies bypass', async () => {
    env.now = Date.parse('2026-12-19T17:00:00Z') // 22:30 IST
    outbox('o1')
    await processOutbox(db, 'o1', env)
    expect(get('wa_outbox/o1')).toMatchObject({ status: 'queued', reason: 'quiet_hours', sendAfter: Date.parse('2026-12-20T03:30:00Z') })
    expect(fake.requests).toHaveLength(0)
    lead('L1', { waLastInboundAt: env.now }); outbox('o2', { template: undefined, text: 'hi', human: true, category: 'service' })
    await processOutbox(db, 'o2', env)
    expect(get('wa_outbox/o2').status).toBe('sent')
  })

  it('quietUntil handles the early-morning side and disabled quiet hours', () => {
    const quiet = DEFAULT_WHATSAPP.quietHours
    expect(quietUntil(Date.parse('2026-12-19T22:00:00Z'), quiet)).toBe(Date.parse('2026-12-20T03:30:00Z')) // 03:30 IST
    expect(quietUntil(NOW, quiet)).toBeNull()
    expect(quietUntil(Date.parse('2026-12-19T22:00:00Z'), { ...quiet, enabled: false })).toBeNull()
  })

  it('daily cap counts unique recipients and requeues the overflow', async () => {
    settings({ limits: { ...DEFAULT_WHATSAPP.limits, dailyRecipientCap: 2 } })
    for (const n of [1, 2, 3]) { lead(`L${n}`, { phone: `999990000${n}` }); outbox(`o${n}`, { leadId: `L${n}` }) }
    outbox('o1b', { leadId: 'L1' })
    for (const id of ['o1', 'o2', 'o3', 'o1b']) await processOutbox(db, id, env)
    expect(get('wa_outbox/o1b').status).toBe('sent') // same recipient is not counted twice
    expect(get('wa_outbox/o3')).toMatchObject({ status: 'queued', reason: 'daily_cap', sendAfter: Date.parse('2026-12-19T18:30:00Z') })
    expect(sends()).toHaveLength(3)
  })

  it('weekly marketing cap is per lead', async () => {
    for (const id of ['o1', 'o2', 'o3']) outbox(id, { category: 'marketing' })
    for (const id of ['o1', 'o2', 'o3']) await processOutbox(db, id, env)
    expect(['o1', 'o2', 'o3'].map(id => get(`wa_outbox/${id}`).status)).toEqual(['sent', 'sent', 'held'])
    expect(get('wa_outbox/o3').reason).toBe('weekly_cap')
  })

  it.each([[429, 130429], [500, 1]])('retryable Graph error (%s) requeues with backoff and then sends', async (status, code) => {
    outbox('o1')
    fake.inject('messages', { status, code, times: 1 })
    await processOutbox(db, 'o1', env)
    expect(get('wa_outbox/o1')).toMatchObject({ status: 'queued', attempts: 1, sendAfter: NOW + 30_000, reserved: true })
    env.now = NOW + 30_000
    await processOutbox(db, 'o1', env)
    expect(get('wa_outbox/o1').status).toBe('sent')
  })

  it('gives up after five retries with growing delay', async () => {
    outbox('o1'); fake.inject('messages', { status: 500 })
    const delays: number[] = []
    for (let n = 0; n < 6; n++) {
      await processOutbox(db, 'o1', env)
      const after = get('wa_outbox/o1').sendAfter as number | undefined
      if (get('wa_outbox/o1').status === 'queued') { delays.push((after ?? 0) - env.now!); env.now = after }
    }
    expect(delays).toEqual([30_000, 120_000, 600_000, 3600_000, 21600_000])
    expect(get('wa_outbox/o1')).toMatchObject({ status: 'failed', reason: 'retries_exhausted' })
  })

  it.each([131047, 131026, 131049])('permanent Graph error %s fails without retry and never leaks the token', async code => {
    outbox('o1'); fake.inject('messages', { status: 400, code })
    await processOutbox(db, 'o1', env)
    expect(get('wa_outbox/o1')).toMatchObject({ status: 'failed', reason: `graph_${code}` })
    expect(JSON.stringify(get('wa_outbox/o1'))).not.toContain(TOKEN)
    expect(sends()).toHaveLength(1)
  })

  it('does nothing when WhatsApp is disabled', async () => {
    settings({ enabled: false }); outbox('o1')
    await processOutbox(db, 'o1', env)
    expect(get('wa_outbox/o1')).toMatchObject({ status: 'held', reason: 'disabled' })
  })
})

describe('flushDue', () => {
  it('sends only queued items that are due', async () => {
    outbox('due'); outbox('later', { sendAfter: NOW + 60_000 }); outbox('done', { status: 'sent' })
    expect(await flushDue(db, env)).toBe(1)
    expect(get('wa_outbox/later').status).toBe('queued')
    env.now = NOW + 60_000
    expect(await flushDue(db, env)).toBe(1)
  })
})

describe('a queued payment reminder is checked again as it goes out', () => {
  it('drops it when the booking was cancelled or the instalment paid since, and sends it otherwise', async () => {
    const row = { bookingId: 'B1', amount: 1000, paid: 0, status: 'Due' }
    for (const [id, payment, booking] of [['gone', row, { status: 'cancelled' }], ['paid', { ...row, paid: 1000, status: 'Paid' }, { status: 'confirmed' }], ['owed', row, { status: 'confirmed' }]] as const) {
      docs.set('crm_payments/P1', payment); docs.set('crm_bookings/B1', booking)
      outbox(id, { dues: ['P1'] })
      expect(await processOutbox(db, id, env)).toBe(id === 'owed' ? 'sent' : 'held')
      if (id !== 'owed') expect(get(`wa_outbox/${id}`).reason).toBe('nothing_due')
    }
    expect(sends()).toHaveLength(1)
  })
})
