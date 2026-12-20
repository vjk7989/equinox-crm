import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { createGraphFake } from './graphFake'
import { DEFAULT_WHATSAPP } from './waSettings'
import { processOutbox, type WaEnv } from './waSend'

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

const win = () => lead('L1', { waLastInboundAt: NOW - 3600_000 })
const item = (id: string, patch: Data) => outbox(id, { template: undefined, body: undefined, category: 'service', ...patch })

const body = (n = 0) => sends()[n].body as Data
const ui = (n = 0) => body(n).interactive as Data
const refused = (id: string) => {
  expect(sends()).toHaveLength(0)
  expect(get(`wa_outbox/${id}`)).toMatchObject({ status: 'failed', reason: 'invalid_payload' })
}
const cta = { label: 'Book your tour', url: 'https://sterlitee.com/?book=1&lt=abc' }
const rows = [{ id: 'n:a', title: 'A' }]

describe('A2 edge: cta_url label and url', () => {
  it('a 20-character label is sent', async () => {
    win(); item('c', { interactive: { type: 'cta_url', body: 'B', cta: { ...cta, label: 'x'.repeat(20) } } })
    expect(await processOutbox(db, 'c', env)).toBe('sent')
    expect(ui().action).toEqual({ name: 'cta_url', parameters: { display_text: 'x'.repeat(20), url: cta.url } })
  })
  it('a 21-character label is refused', async () => {
    win(); item('c', { interactive: { type: 'cta_url', body: 'B', cta: { ...cta, label: 'x'.repeat(21) } } })
    await processOutbox(db, 'c', env)
    refused('c')
  })
  it.each([
    ['http', 'http://sterlitee.com/book'],
    ['javascript:', 'javascript:alert(1)'],
    ['javascript: dressed as https', 'javascript://https://x.test'],
    ['a space inside', 'https://sterlitee.com/book now'],
    ['no host at all', 'https://'],
    ['empty', ''],
    ['leading space', ' https://sterlitee.com'],
  ])('refuses a %s url before Graph', async (_name, url) => {
    win(); item('c', { interactive: { type: 'cta_url', body: 'B', cta: { label: 'Go', url } } })
    await processOutbox(db, 'c', env)
    refused('c')
  })
  it('refuses a cta_url with no cta object, or an empty body', async () => {
    win(); item('c1', { interactive: { type: 'cta_url', body: 'B' } })
    await processOutbox(db, 'c1', env)
    item('c2', { interactive: { type: 'cta_url', body: '', cta } })
    await processOutbox(db, 'c2', env)
    expect(sends()).toHaveLength(0)
    expect(get('wa_outbox/c1')).toMatchObject({ status: 'failed', reason: 'invalid_payload' })
    expect(get('wa_outbox/c2')).toMatchObject({ status: 'failed', reason: 'invalid_payload' })
  })
  it('body of 1024 is sent, 1025 refused', async () => {
    win(); item('c1', { interactive: { type: 'cta_url', body: 'b'.repeat(1024), cta } })
    expect(await processOutbox(db, 'c1', env)).toBe('sent')
    docs.delete('wa_messages/wamid.FAKE')
    item('c2', { interactive: { type: 'cta_url', body: 'b'.repeat(1025), cta } })
    await processOutbox(db, 'c2', env)
    expect(sends()).toHaveLength(1)
    expect(get('wa_outbox/c2')).toMatchObject({ status: 'failed', reason: 'invalid_payload' })
  })
  it('without a footer or header the cta_url payload has neither key', async () => {
    win(); item('c', { interactive: { type: 'cta_url', body: 'B', footer: '', cta } })
    await processOutbox(db, 'c', env)
    expect(Object.keys(ui()).sort()).toEqual(['action', 'body', 'type'])
  })
  it('stray rows or buttons on a cta_url are not serialized', async () => {
    win(); item('c', { interactive: { type: 'cta_url', body: 'B', cta, rows, buttons: rows } })
    await processOutbox(db, 'c', env)
    expect(ui().action).toEqual({ name: 'cta_url', parameters: { display_text: cta.label, url: cta.url } })
  })
  // BUG waSend.ts:146: the cta_url branch returns before the header check at :152, so a header over 60 reaches Meta (error 131009).
  // Fix: check `(ui.header?.length ?? 0) <= BOT_LIMITS.header` in the cta_url return too.
  it('refuses a cta_url header over 60 characters, like list and button', async () => {
    win(); item('c', { interactive: { type: 'cta_url', header: 'h'.repeat(61), body: 'B', cta } })
    await processOutbox(db, 'c', env)
    refused('c')
  })
})

describe('A2 edge: footer', () => {
  it('a 60-character footer is sent on list, button and cta_url', async () => {
    win()
    const footer = 'f'.repeat(60)
    item('f1', { interactive: { type: 'list', body: 'B', footer, rows } })
    item('f2', { interactive: { type: 'button', body: 'B', footer, buttons: rows } })
    item('f3', { interactive: { type: 'cta_url', body: 'B', footer, cta } })
    for (const id of ['f1', 'f2', 'f3']) { await processOutbox(db, id, env); docs.delete('wa_messages/wamid.FAKE') }
    expect(sends().map(r => ((r.body as Data).interactive as Data).footer)).toEqual([{ text: footer }, { text: footer }, { text: footer }])
  })
  // BUG waSend.ts:141-156: validPayload never checks the footer, so a 61-character footer reaches Meta (limit 60, plan §2) and fails there.
  // Fix: `if ((ui.footer?.length ?? 0) > BOT_LIMITS.header) return false` before the cta_url branch.
  it('refuses a 61-character footer before Graph', async () => {
    win(); item('f', { interactive: { type: 'cta_url', body: 'B', footer: 'f'.repeat(61), cta } })
    await processOutbox(db, 'f', env)
    refused('f')
  })
})

describe('A2 edge: list section', () => {
  it('a 24-character section is sent as the section title', async () => {
    win(); item('s', { interactive: { type: 'list', body: 'B', section: 's'.repeat(24), rows } })
    expect(await processOutbox(db, 's', env)).toBe('sent')
    expect((ui().action as Data).sections).toEqual([{ title: 's'.repeat(24), rows: [{ id: 'n:a', title: 'A' }] }])
  })
  it('a 25-character section is refused', async () => {
    win(); item('s', { interactive: { type: 'list', body: 'B', section: 's'.repeat(25), rows } })
    await processOutbox(db, 's', env)
    refused('s')
  })
  it('an empty section falls back to Options', async () => {
    win(); item('s', { interactive: { type: 'list', body: 'B', section: '', rows } })
    await processOutbox(db, 's', env)
    expect(((ui().action as Data).sections as Data[])[0].title).toBe('Options')
  })
  it('a section on a reply-button message does not change the button payload', async () => {
    win(); item('s', { interactive: { type: 'button', body: 'B', section: 'Ignored', buttons: rows } })
    await processOutbox(db, 's', env)
    expect(ui().action).toEqual({ buttons: [{ type: 'reply', reply: { id: 'n:a', title: 'A' } }] })
  })
})

describe('A2 edge: template header', () => {
  const tpl = (extra: Data, params: unknown[] = ['Asha']) => outbox('t', { category: 'utility', template: { name: 'hello', language: 'en', params, ...extra } })
  const components = () => (body().template as Data).components as Data[]
  it.each([
    ['document over http', { type: 'document', link: 'http://x.test/a.pdf', filename: 'a.pdf' }],
    ['document with no link', { type: 'document', filename: 'a.pdf' }],
    ['image with javascript:', { type: 'image', link: 'javascript:alert(1)' }],
    ['image with an empty link', { type: 'image', link: '' }],
  ])('refuses a %s', async (_name, header) => {
    tpl({ header })
    await processOutbox(db, 't', env)
    refused('t')
  })
  it('accepts an upper-case HTTPS scheme on a document header', async () => {
    tpl({ header: { type: 'document', link: 'HTTPS://x.test/a.pdf', filename: 'a.pdf' } })
    expect(await processOutbox(db, 't', env)).toBe('sent')
  })
  it.each([
    ['zero', 0, 0],
    ['negative', -33.86, -151.2],
    ['limits', 90, -180],
  ])('a location header with %s coordinates is sent as numbers', async (_name, latitude, longitude) => {
    tpl({ header: { type: 'location', latitude, longitude, name: 'Centre', address: 'Addr' } })
    expect(await processOutbox(db, 't', env)).toBe('sent')
    expect(components()[0]).toEqual({ type: 'header', parameters: [{ type: 'location', location: { latitude, longitude, name: 'Centre', address: 'Addr' } }] })
  })
  it.each([
    ['string coordinates', '12.84', '77.66'],
    ['NaN', Number.NaN, 77.66],
    ['missing longitude', 12.84, undefined],
    ['null latitude', null, 77.66],
  ])('refuses a location header with %s', async (_name, latitude, longitude) => {
    tpl({ header: { type: 'location', latitude, longitude, name: 'C', address: 'A' } })
    await processOutbox(db, 't', env)
    refused('t')
  })
  it('a header with no params puts the header first and sends no body component', async () => {
    tpl({ header: { type: 'image', link: 'https://x.test/a.png' } }, [])
    await processOutbox(db, 't', env)
    expect(components()).toEqual([{ type: 'header', parameters: [{ type: 'image', image: { link: 'https://x.test/a.png' } }] }])
  })
})

describe('A2 edge: template buttons', () => {
  const tpl = (extra: Data, params: unknown[] = ['Asha']) => outbox('t', { category: 'utility', template: { name: 'hello', language: 'en', params, ...extra } })
  const components = () => (body().template as Data).components as Data[]
  it('button index is stringified and keeps its slot; buttons follow body in given order', async () => {
    tpl({ buttons: [{ index: 2, payload: 'n:call' }, { index: 0, payload: 'n:info' }] })
    await processOutbox(db, 't', env)
    expect(components().map(c => [c.type, c.index])).toEqual([['body', undefined], ['button', '2'], ['button', '0']])
    expect(components()[1]).toEqual({ type: 'button', sub_type: 'quick_reply', index: '2', parameters: [{ type: 'payload', payload: 'n:call' }] })
  })
  it('buttons with no params and no header send only button components', async () => {
    tpl({ buttons: [{ index: 0, payload: 'n:rm' }] }, [])
    await processOutbox(db, 't', env)
    expect(components()).toEqual([{ type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'n:rm' }] }])
  })
  it('an empty buttons array adds nothing', async () => {
    tpl({ buttons: [] }, [])
    await processOutbox(db, 't', env)
    expect(body().template).toEqual({ name: 'hello', language: { code: 'en' } })
  })
})

describe('A2 edge: payload unchanged without header and buttons', () => {
  // The pre-flow-v2 serializer, copied from the previous waSend.ts.
  const legacy = (to: string, name: string, language: string, params: unknown[]) => ({
    messaging_product: 'whatsapp', to, type: 'template',
    template: { name, language: { code: language }, ...(params?.length ? { components: [{ type: 'body', parameters: (params ?? []).map(text => ({ type: 'text', text: text == null ? '' : String(text) })) }] } : {}) },
  })
  it.each([
    ['one param', ['Asha']],
    ['no params', []],
    ['null, number and unicode params', [null, 5, 'मीरा']],
  ])('is byte-identical for %s', async (_name, params) => {
    outbox('t', { category: 'utility', template: { name: 'hello', language: 'en', params } })
    await processOutbox(db, 't', env)
    const sent = body()
    expect(JSON.stringify(sent)).toBe(JSON.stringify(legacy(sent.to as string, 'hello', 'en', params as unknown[])))
  })
  it('is byte-identical when header is undefined and buttons is empty', async () => {
    outbox('t', { category: 'utility', template: { name: 'hello', language: 'en', params: ['Asha'], buttons: [] } })
    await processOutbox(db, 't', env)
    const sent = body()
    expect(JSON.stringify(sent)).toBe(JSON.stringify(legacy(sent.to as string, 'hello', 'en', ['Asha'])))
  })
})
