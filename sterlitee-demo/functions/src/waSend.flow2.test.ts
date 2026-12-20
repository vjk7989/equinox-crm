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

describe('cta_url', () => {
  const cta = { label: 'Book your tour', url: 'https://sterlitee.com/?book=1&lt=abc' }
  it('serializes to Meta action cta_url with header, body and footer', async () => {
    win(); item('c', { interactive: { type: 'cta_url', header: 'Tour', body: 'Choose a time', footer: 'K-RERA: X', cta } })
    expect(await processOutbox(db, 'c', env)).toBe('sent')
    expect(sends()[0].body).toMatchObject({ type: 'interactive', interactive: { type: 'cta_url', header: { type: 'text', text: 'Tour' }, body: { text: 'Choose a time' }, footer: { text: 'K-RERA: X' }, action: { name: 'cta_url', parameters: { display_text: 'Book your tour', url: cta.url } } } })
    expect(get('wa_messages/wamid.FAKE').body).toBe('Choose a time\n• Book your tour')
  })
  it.each([['http url', { ...cta, url: 'http://x.test' }], ['21-char label', { ...cta, label: 'x'.repeat(21) }], ['no label', { label: '', url: cta.url }]])('refuses a %s before Graph', async (_name, bad) => {
    win(); item('c', { interactive: { type: 'cta_url', body: 'B', cta: bad } })
    await processOutbox(db, 'c', env)
    expect(sends()).toHaveLength(0)
    expect(get('wa_outbox/c')).toMatchObject({ status: 'failed', reason: 'invalid_payload' })
  })
})

describe('list section', () => {
  const rows = [{ id: 'n:a', title: 'A' }]
  it('uses the section as the title, or Options', async () => {
    win(); item('s1', { interactive: { type: 'list', body: 'B', section: 'Sterlitee Regal Park', rows } }); item('s2', { interactive: { type: 'list', body: 'B', rows } })
    await processOutbox(db, 's1', env); await processOutbox(db, 's2', env)
    const titles = sends().map(r => ((r.body as any).interactive.action.sections[0].title))
    expect(titles).toEqual(['Sterlitee Regal Park', 'Options'])
  })
  it('refuses a section over 24 characters', async () => {
    win(); item('s', { interactive: { type: 'list', body: 'B', section: 'x'.repeat(25), rows } })
    await processOutbox(db, 's', env)
    expect(get('wa_outbox/s')).toMatchObject({ status: 'failed', reason: 'invalid_payload' })
  })
})

describe('template header and buttons', () => {
  const tpl = (extra: Data) => outbox('t', { category: 'utility', template: { name: 'hello', language: 'en', params: ['Asha'], ...extra } })
  it('a document header, body and quick-reply buttons serialize in Meta order', async () => {
    tpl({ header: { type: 'document', link: 'https://x.test/book.pdf', filename: 'book.pdf' }, buttons: [{ index: 0, payload: 'n:info' }, { index: 1, payload: 'n:visit' }] })
    expect(await processOutbox(db, 't', env)).toBe('sent')
    expect((sends()[0].body as any).template.components).toEqual([
      { type: 'header', parameters: [{ type: 'document', document: { link: 'https://x.test/book.pdf', filename: 'book.pdf' } }] },
      { type: 'body', parameters: [{ type: 'text', text: 'Asha' }] },
      { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'n:info' }] },
      { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: 'n:visit' }] },
    ])
  })
  it('image and location headers', async () => {
    tpl({ header: { type: 'image', link: 'https://x.test/a.png' } })
    await processOutbox(db, 't', env)
    expect((sends()[0].body as any).template.components[0]).toEqual({ type: 'header', parameters: [{ type: 'image', image: { link: 'https://x.test/a.png' } }] })
    tpl({ header: { type: 'location', latitude: 12.84, longitude: 77.66, name: 'Centre', address: 'Electronic City' } }); docs.delete('wa_messages/wamid.FAKE')
    await processOutbox(db, 't', env)
    expect((sends()[1].body as any).template.components[0]).toEqual({ type: 'header', parameters: [{ type: 'location', location: { latitude: 12.84, longitude: 77.66, name: 'Centre', address: 'Electronic City' } }] })
  })
  it('without header and buttons the payload is unchanged', async () => {
    outbox('t')
    await processOutbox(db, 't', env)
    expect((sends()[0].body as any).template).toEqual({ name: 'hello', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Asha' }] }] })
  })
  it('refuses an http header link', async () => {
    tpl({ header: { type: 'image', link: 'http://x.test/a.png' } })
    await processOutbox(db, 't', env)
    expect(sends()).toHaveLength(0)
    expect(get('wa_outbox/t')).toMatchObject({ status: 'failed', reason: 'invalid_payload' })
  })
})
