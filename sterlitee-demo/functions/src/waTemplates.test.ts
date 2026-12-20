import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { createGraphFake } from './graphFake'

vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'TOKEN-SECRET' }) }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }))

const { runWaTemplates, buildSubmitPayload } = await import('./waTemplates')

type Data = Record<string, unknown>
const docs = new Map<string, Data>()
const db = {
  doc: (path: string) => ({
    get: async () => ({ data: () => docs.get(path) }),
    set: async (data: Data, options?: { merge?: boolean }) => { docs.set(path, options?.merge ? { ...docs.get(path), ...data } : data) },
  }),
  collection: (name: string) => ({
    get: async () => ({
      docs: [...docs.keys()].filter(path => path.startsWith(`${name}/`))
        .map(path => ({ id: path.slice(name.length + 1), data: () => docs.get(path) ?? {}, ref: { delete: async () => { docs.delete(path) } } })),
    }),
    where: (field: string, _op: string, value: unknown) => ({
      get: async () => ({
        docs: [...docs.keys()].filter(path => path.startsWith(`${name}/`) && docs.get(path)?.[field] === value)
          .map(path => ({ ref: { delete: async () => { docs.delete(path) } } })),
      }),
    }),
  }),
} as unknown as Firestore

const fake = createGraphFake()
let base = ''
beforeAll(async () => { base = await fake.start() })
afterAll(async () => { await fake.stop() })
beforeEach(() => {
  fake.reset(); docs.clear()
  docs.set('shared_documents/crm_settings', { doc: { whatsapp: { wabaId: '12345' } } })
  docs.set('shared_documents/templates', { doc: { templates: [
    { id: 't1', name: 'Welcome', channel: 'whatsapp', body: 'Hi {{name}}, visit {{project}} on {{site_visit_date}}. Bye {{name}} now', api: { enabled: true, name: 'welcome_lead', language: 'en', category: 'Marketing' } },
    { id: 'm1', name: 'Mail', channel: 'email', body: 'x' },
  ] } })
})

const run = (data: Data, token = 'TOKEN-SECRET') => runWaTemplates(db, data, token, base)
const fails = async (promise: Promise<unknown>, code: string, text: RegExp) => {
  const error = await promise.then(() => null, (e: unknown) => e as { code: string; message: string })
  expect(error?.code).toBe(code)
  expect(error?.message).toMatch(text)
}

describe('waTemplates', () => {
  it('fails clearly without a WABA id or token', async () => {
    docs.delete('shared_documents/crm_settings')
    await fails(run({ action: 'sync' }), 'failed-precondition', /not connected yet/)
    docs.set('shared_documents/crm_settings', { doc: { whatsapp: { wabaId: '12345' } } })
    await fails(run({ action: 'sync' }, 'not-set'), 'failed-precondition', /not connected yet/)
    await fails(run({ action: 'bogus' }), 'invalid-argument', /Unknown/)
  })

  it('sync pages and merges into wa_templates without losing webhook fields', async () => {
    docs.set('wa_templates/hello_en', { statusAt: 'x' })
    fake.setPages('templates.get', [
      [{ id: '9', name: 'hello', language: 'en', category: 'UTILITY', status: 'approved', rejected_reason: 'NONE', components: [{ type: 'BODY', text: 'Hi {{1}}' }] }],
      [{ id: '10', name: 'promo', language: 'hi', category: 'MARKETING', status: 'REJECTED', rejected_reason: 'INVALID_FORMAT' }],
    ])
    expect(await run({ action: 'sync' })).toEqual({ synced: 2 })
    expect(docs.get('wa_templates/hello_en')).toMatchObject({ statusAt: 'x', name: 'hello', metaId: '9', status: 'APPROVED', reason: '', components: [{ type: 'BODY', text: 'Hi {{1}}' }] })
    expect(docs.get('wa_templates/promo_hi')).toMatchObject({ status: 'REJECTED', reason: 'INVALID_FORMAT', category: 'MARKETING' })
    expect(fake.requests.every(r => r.path === '/12345/message_templates')).toBe(true)
  })

  it('builds a numbered payload with examples', () => {
    const payload = buildSubmitPayload({ name: 'X', body: 'Hi {{name}}, {{project}} {{name}} {{other}} ok', api: { name: 'x_t', language: 'hi', category: 'Utility' } })
    expect(payload).toMatchObject({ name: 'x_t', language: 'hi', category: 'UTILITY', placeholders: ['name', 'project', 'other'] })
    expect(payload.components[0]).toEqual({ type: 'BODY', text: 'Hi {{1}}, {{2}} {{1}} {{3}} ok', example: { body_text: [['Sample name', 'Sample project', 'Sample other']] } })
  })

  it('submit posts, stores PENDING with the Meta id', async () => {
    fake.set('templates.post', { id: '777', status: 'PENDING' })
    expect(await run({ action: 'submit', templateId: 't1' })).toEqual({ docId: 'welcome_lead_en', metaId: '777', status: 'PENDING' })
    const sent = fake.requests.find(r => r.method === 'POST')?.body as Data
    expect(sent).toMatchObject({ name: 'welcome_lead', language: 'en', category: 'MARKETING' })
    expect(docs.get('wa_templates/welcome_lead_en')).toMatchObject({ status: 'PENDING', metaId: '777', name: 'welcome_lead' })
  })

  it('submit rejects unknown and non-WhatsApp templates', async () => {
    await fails(run({ action: 'submit', templateId: 'zz' }), 'not-found', /not found/)
    await fails(run({ action: 'submit', templateId: 'm1' }), 'invalid-argument', /WhatsApp/)
  })

  it('turns Meta rejections into readable messages and never leaks the token', async () => {
    fake.inject('templates.post', { status: 400, code: 100, subcode: 2388024 })
    await fails(run({ action: 'submit', templateId: 't1' }), 'failed-precondition', /already exists/)
    fake.inject('templates.post', { status: 400, code: 100, subcode: 2388293 })
    const error = await run({ action: 'submit', templateId: 't1' }).catch((e: Error) => e)
    expect((error as Error).message).toMatch(/variables/)
    expect((error as Error).message).not.toContain('TOKEN-SECRET')
  })

  it('delete removes the Meta template and local docs by name', async () => {
    docs.set('wa_templates/hello_en', { name: 'hello' }); docs.set('wa_templates/hello_hi', { name: 'hello' }); docs.set('wa_templates/other_en', { name: 'other' })
    expect(await run({ action: 'delete', name: 'hello' })).toEqual({ deleted: true, removed: 2 })
    expect([...docs.keys()].filter(k => k.startsWith('wa_templates/'))).toEqual(['wa_templates/other_en'])
    expect(fake.requests.find(r => r.method === 'DELETE')?.query.name).toBe('hello')
    await fails(run({ action: 'delete', name: 'Bad Name' }), 'invalid-argument', /name/)
  })
})

describe('buildSubmitPayload header, footer, buttons and samples', () => {
  const base = { id: 't', name: 'Welcome', channel: 'whatsapp', body: 'Hi {{1}}, welcome to {{2}} today', api: { name: 'welcome', language: 'en', category: 'Utility' } }
  it('builds HEADER, BODY with samples, FOOTER and BUTTONS in order', async () => {
    const { buildSubmitPayload } = await import('./waTemplates')
    const { components } = buildSubmitPayload({ ...base, header: { type: 'text', text: 'Hello' }, footer: 'Regal Park', samples: ['Rohan', 'Regal Park'], buttons: [{ type: 'quick_reply', label: 'Yes', value: '' }, { type: 'quick_reply', label: 'No', value: '' }] })
    expect(components.map(item => item.type)).toEqual(['HEADER', 'BODY', 'FOOTER', 'BUTTONS'])
    expect(components[1].example).toEqual({ body_text: [['Rohan', 'Regal Park']] })
    expect(components[3].buttons).toEqual([{ type: 'QUICK_REPLY', text: 'Yes' }, { type: 'QUICK_REPLY', text: 'No' }])
  })
  it('maps url and phone buttons', async () => {
    const { buildSubmitPayload } = await import('./waTemplates')
    const { components } = buildSubmitPayload({ ...base, buttons: [{ type: 'url', label: 'Brochure', value: 'https://x.com/b' }, { type: 'phone', label: 'Call', value: '+91 98765 43210' }] })
    expect(components[1].buttons).toEqual([{ type: 'URL', text: 'Brochure', url: 'https://x.com/b' }, { type: 'PHONE_NUMBER', text: 'Call', phone_number: '+919876543210' }])
  })
  it('rejects a media header with no uploaded handle, unsupported video headers, too many buttons, long footers', async () => {
    const { buildSubmitPayload } = await import('./waTemplates')
    expect(() => buildSubmitPayload({ ...base, header: { type: 'image', mediaUrl: 'https://x.com/a.png' } })).toThrow(/Image headers need a media file/)
    expect(() => buildSubmitPayload({ ...base, header: { type: 'video', mediaUrl: 'https://x.com/a.mp4' } })).toThrow(/Video headers are not supported/)
    expect(() => buildSubmitPayload({ ...base, buttons: ['a', 'b', 'c', 'd'].map(label => ({ type: 'quick_reply', label, value: '' })) })).toThrow(/at most 3/)
    expect(() => buildSubmitPayload({ ...base, footer: 'f'.repeat(61) })).toThrow(/Footer/)
  })
  it('falls back to generated samples', async () => {
    const { buildSubmitPayload } = await import('./waTemplates')
    expect(buildSubmitPayload(base).components[0].example).toEqual({ body_text: [['Sample 1', 'Sample 2']] })
  })
})
