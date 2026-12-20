import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGraphFake } from './graphFake'

// W2.2 edge cases for waTemplates. Harness mirrors waTemplates.test.ts / metaAdmin.w14edge.test.ts.
type Data = Record<string, unknown>
type Failure = { code: string; message: string }

const store = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const db = {
    doc: (path: string) => ({
      get: async () => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }),
      set: async (data: Data, options?: { merge?: boolean }) => {
        if (path.split('/').length !== 2) throw new Error(`bad doc path ${path}`)
        docs.set(path, options?.merge ? { ...(docs.get(path) ?? {}), ...data } : data)
      },
    }),
    collection: (name: string) => ({
      get: async () => ({
        docs: [...docs.keys()].filter(path => path.startsWith(`${name}/`))
          .map(path => ({ id: path.slice(name.length + 1), data: () => docs.get(path) ?? {}, ref: { delete: async () => { docs.delete(path) } } })),
      }),
      where: (field: string, _op: string, value: unknown) => ({
        get: async () => ({
          docs: [...docs.keys()].filter(path => path.startsWith(`${name}/`) && docs.get(path)?.[field] === value)
            .map(path => ({ id: path.slice(name.length + 1), ref: { delete: async () => { docs.delete(path) } } })),
        }),
      }),
    }),
  }
  return { docs, db }
})

const TOKEN = 'wa-TOKEN-SECRET-42'
const actor = vi.hoisted(() => ({ value: { email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true } as Data, fail: null as null | Error }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => store.db }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => TOKEN }) }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => { if (actor.fail) throw actor.fail; return actor.value } }))

const { runWaTemplates, buildSubmitPayload, readableMetaError, waTemplates } = await import('./waTemplates')
const { GraphError } = await import('./graphClient')

const docs = store.docs
const fake = createGraphFake()
let base = ''
const realFetch = globalThis.fetch
const call = waTemplates as unknown as (request: { data: Data }) => Promise<Data>
const run = (data: Data, token = TOKEN) => runWaTemplates(store.db as never, data, token, base)
const failure = (promise: Promise<unknown>) => promise.then(() => null, (e: unknown) => e as Failure)
const fails = async (promise: Promise<unknown>, code: string, text: RegExp) => {
  const error = await failure(promise)
  expect(error?.code).toBe(code)
  expect(error?.message).toMatch(text)
  expect(error?.message ?? '').not.toContain(TOKEN)
  return error
}
const settings = (whatsapp: Data | undefined, permissions?: Data) =>
  docs.set('shared_documents/crm_settings', { doc: { ...(whatsapp ? { whatsapp } : {}), ...(permissions ? { permissions } : {}) } })
const crmTemplates = (...templates: Data[]) => docs.set('shared_documents/templates', { doc: { templates } })
const waTpl = (extra: Data = {}): Data => ({ id: 't1', name: 'Welcome', channel: 'whatsapp', body: 'Hi {{name}}, welcome', api: { name: 'welcome_lead', language: 'en', category: 'Marketing' }, ...extra })
const submitted = () => fake.requests.find(r => r.method === 'POST')?.body as Data | undefined
const templateDocs = () => [...docs.keys()].filter(k => k.startsWith('wa_templates/')).sort()

// Graph error with a chosen raw shape, served for /message_templates only.
function serveError(status: number, error: Data) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (!url.pathname.endsWith('/message_templates')) return realFetch(input, init)
    return new Response(JSON.stringify({ error }), { status })
  })
}

beforeAll(async () => { base = await fake.start() })
afterAll(async () => { await fake.stop() })
beforeEach(() => {
  fake.reset(); docs.clear()
  actor.value = { email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true }
  actor.fail = null
  settings({ wabaId: '12345' })
  crmTemplates(waTpl(), { id: 'm1', name: 'Mail', channel: 'email', body: 'x' })
})
afterEach(() => { vi.restoreAllMocks() })

describe('W2.2 roles (AC: marketing role only)', () => {
  // Permission passes when the call reaches the WABA check; no wabaId keeps it off the real Graph.
  const passesGate = async () => fails(call({ data: { action: 'sync' } }), 'failed-precondition', /not connected yet/)
  const denied = async () => fails(call({ data: { action: 'sync' } }), 'permission-denied', /Not permitted/)

  it('no actor: requireActor rejection propagates and nothing is written', async () => {
    actor.fail = Object.assign(new Error('Sign in first'), { code: 'unauthenticated' })
    await fails(call({ data: { action: 'sync' } }), 'unauthenticated', /Sign in/)
    expect(fake.requests).toHaveLength(0)
  })

  it('admin passes even with no permissions block', async () => {
    settings(undefined)
    await passesGate()
  })

  it('a role listed in marketingRoles passes', async () => {
    actor.value = { ...actor.value, role: 'marketing', isAdmin: false }
    settings(undefined, { marketingRoles: ['marketing'] })
    await passesGate()
  })

  it('blank role is denied even when marketingRoles contains ""', async () => {
    actor.value = { ...actor.value, role: '', isAdmin: false }
    settings({ wabaId: '12345' }, { marketingRoles: [''] })
    await denied()
  })

  it('whitespace role is denied against a whitespace entry', async () => {
    actor.value = { ...actor.value, role: '  ', isAdmin: false }
    settings({ wabaId: '12345' }, { marketingRoles: ['  '] })
    await denied()
  })

  it('a role not in the list is denied', async () => {
    actor.value = { ...actor.value, role: 'sales', isAdmin: false }
    settings({ wabaId: '12345' }, { marketingRoles: ['marketing'] })
    await denied()
  })

  it('non-admin with no permissions doc / non-array marketingRoles is denied', async () => {
    actor.value = { ...actor.value, role: 'marketing', isAdmin: false }
    docs.delete('shared_documents/crm_settings')
    await denied()
    settings({ wabaId: '12345' }, { marketingRoles: 'marketing' })
    await denied()
  })

  it('case differs from the list entry: denied', async () => {
    actor.value = { ...actor.value, role: 'Marketing', isAdmin: false }
    settings({ wabaId: '12345' }, { marketingRoles: ['marketing'] })
    await denied()
  })

  it('denied actor makes no Graph request and writes no docs', async () => {
    actor.value = { ...actor.value, role: 'sales', isAdmin: false }
    settings({ wabaId: '12345' }, { marketingRoles: ['marketing'] })
    await denied()
    expect(fake.requests).toHaveLength(0)
    expect(templateDocs()).toEqual([])
  })
})

describe('W2.2 connection preconditions (AC: failed-precondition "WhatsApp account not connected yet")', () => {
  it.each([['empty', ''], ['spaces', '   '], ['not-set', 'not-set'], ['padded not-set', ' not-set ']])('token %s fails before any request', async (_label, token) => {
    await fails(run({ action: 'sync' }, token), 'failed-precondition', /^WhatsApp account not connected yet$/)
    expect(fake.requests).toHaveLength(0)
  })

  it.each([['missing whatsapp block', undefined], ['empty wabaId', { wabaId: '' }], ['letters only', { wabaId: 'abc' }], ['non-string', { wabaId: 12345 }]])('wabaId %s fails', async (_label, whatsapp) => {
    settings(whatsapp as Data | undefined)
    for (const data of [{ action: 'sync' }, { action: 'submit', templateId: 't1' }, { action: 'delete', name: 'hello' }]) {
      await fails(run(data), 'failed-precondition', /^WhatsApp account not connected yet$/)
    }
    expect(fake.requests).toHaveLength(0)
  })

  it('wabaId with non-digits is reduced to its digits in the Graph path', async () => {
    settings({ wabaId: ' 12-34 5x ' })
    await run({ action: 'sync' })
    expect(fake.requests.map(r => r.path)).toEqual(['/12345/message_templates'])
  })

  it('path-traversal wabaId cannot escape the /{waba}/message_templates path', async () => {
    settings({ wabaId: '../../me/accounts?x=1#99' })
    await run({ action: 'sync' })
    expect(fake.requests).toHaveLength(1)
    expect(fake.requests[0].path).toMatch(/^\/\d+\/message_templates$/)
  })

  it('over-long wabaId is capped at 30 digits', async () => {
    settings({ wabaId: '9'.repeat(80) })
    await run({ action: 'sync' })
    expect(fake.requests[0].path).toBe(`/${'9'.repeat(30)}/message_templates`)
  })

  it('unknown / missing / non-string action is invalid-argument, even without a token', async () => {
    for (const data of [{ action: 'bogus' }, {}, { action: 7 }, { action: 'SYNC' }, { action: ' sync' }]) {
      await fails(run(data as Data), 'invalid-argument', /Unknown action/)
      await fails(run(data as Data, ''), 'invalid-argument', /Unknown action/)
    }
    expect(fake.requests).toHaveLength(0)
  })

  it('handler with null request.data is invalid-argument', async () => {
    await fails((waTemplates as unknown as (r: { data: unknown }) => Promise<Data>)({ data: null }), 'invalid-argument', /Unknown action/)
  })
})

describe('W2.2 sync (AC: pages into wa_templates/{name}_{language}, merge keeps webhook fields)', () => {
  it('follows many pages and writes one doc per template', async () => {
    const pagesOf = Array.from({ length: 5 }, (_, p) => [{ id: `${p}a`, name: `t${p}a`, language: 'en', status: 'APPROVED' }, { id: `${p}b`, name: `t${p}b`, language: 'hi', status: 'PENDING' }])
    fake.setPages('templates.get', pagesOf)
    expect(await run({ action: 'sync' })).toEqual({ synced: 10 })
    expect(fake.requests).toHaveLength(5)
    expect(templateDocs()).toHaveLength(10)
    expect(docs.get('wa_templates/t4b_hi')).toMatchObject({ metaId: '4b', status: 'PENDING' })
  })

  it('sends fields and limit=100 and the token only as access_token', async () => {
    await run({ action: 'sync' })
    expect(fake.requests[0].query).toMatchObject({ limit: '100', access_token: TOKEN })
    expect(fake.requests[0].query.fields).toContain('rejected_reason')
  })

  it('an empty first page syncs zero and writes nothing', async () => {
    fake.setPages('templates.get', [[]])
    expect(await run({ action: 'sync' })).toEqual({ synced: 0 })
    expect(templateDocs()).toEqual([])
  })

  it('an empty middle page does not stop paging', async () => {
    fake.setPages('templates.get', [[{ id: '1', name: 'a', language: 'en' }], [], [{ id: '3', name: 'c', language: 'en' }]])
    expect(await run({ action: 'sync' })).toEqual({ synced: 2 })
    expect(templateDocs()).toEqual(['wa_templates/a_en', 'wa_templates/c_en'])
  })

  it('a paging cursor loop terminates (bounded page count)', async () => {
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (!url.pathname.endsWith('/message_templates')) return realFetch(input, init)
      calls++
      return new Response(JSON.stringify({ data: [{ id: '1', name: 'loop', language: 'en' }], paging: { next: `${base}/12345/message_templates?after=SAME` } }), { status: 200 })
    })
    await run({ action: 'sync' })
    expect(calls).toBeGreaterThan(1)
    expect(calls).toBeLessThanOrEqual(20)
    expect(templateDocs()).toEqual(['wa_templates/loop_en'])
  })

  it('paging.next to a foreign host is refused without sending the token there', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.origin !== new URL(base).origin) throw new Error(`leaked to ${url.origin}`)
      if (!url.pathname.endsWith('/message_templates')) return realFetch(input, init)
      return new Response(JSON.stringify({ data: [], paging: { next: 'https://evil.example/steal' } }), { status: 200 })
    })
    await fails(run({ action: 'sync' }), 'failed-precondition', /foreign host/)
  })

  it('template with no components stores components: [] and other fields', async () => {
    fake.setPages('templates.get', [[{ id: '5', name: 'bare', language: 'en', category: 'UTILITY', status: 'APPROVED' }]])
    await run({ action: 'sync' })
    expect(docs.get('wa_templates/bare_en')).toMatchObject({ components: [], category: 'UTILITY', status: 'APPROVED', metaId: '5', reason: '' })
  })

  it('odd languages en_US / pt_BR keep their exact code in the doc id', async () => {
    fake.setPages('templates.get', [[{ id: '1', name: 'promo', language: 'en_US' }, { id: '2', name: 'promo', language: 'pt_BR' }]])
    expect(await run({ action: 'sync' })).toEqual({ synced: 2 })
    expect(templateDocs()).toEqual(['wa_templates/promo_en_US', 'wa_templates/promo_pt_BR'])
    expect(docs.get('wa_templates/promo_pt_BR')).toMatchObject({ language: 'pt_BR', metaId: '2' })
  })

  it('a name with uppercase from Meta is stored as given (doc id matches what the webhook writes)', async () => {
    fake.setPages('templates.get', [[{ id: '1', name: 'Hello_World', language: 'en' }]])
    await run({ action: 'sync' })
    expect(docs.get('wa_templates/Hello_World_en')).toMatchObject({ name: 'Hello_World' })
  })

  it('rejected_reason NONE stores "" and a real reason is kept', async () => {
    fake.setPages('templates.get', [[{ id: '1', name: 'a', language: 'en', status: 'approved', rejected_reason: 'NONE' }, { id: '2', name: 'b', language: 'en', status: 'rejected', rejected_reason: 'TAG_CONTENT_MISMATCH' }]])
    await run({ action: 'sync' })
    expect(docs.get('wa_templates/a_en')).toMatchObject({ reason: '', status: 'APPROVED' })
    expect(docs.get('wa_templates/b_en')).toMatchObject({ reason: 'TAG_CONTENT_MISMATCH', status: 'REJECTED' })
  })

  it('existing doc with webhook statusAt keeps statusAt and unrelated fields after sync', async () => {
    docs.set('wa_templates/hello_en', { status: 'PENDING', reason: 'x', statusAt: '2026-12-01T00:00:00Z', custom: 1 })
    fake.setPages('templates.get', [[{ id: '9', name: 'hello', language: 'en', status: 'APPROVED', rejected_reason: 'NONE' }]])
    await run({ action: 'sync' })
    expect(docs.get('wa_templates/hello_en')).toMatchObject({ statusAt: '2026-12-01T00:00:00Z', custom: 1, status: 'APPROVED', reason: '', name: 'hello', metaId: '9' })
  })

  it('items missing name or language, or with non-string values, are skipped', async () => {
    fake.setPages('templates.get', [[{ id: '1', language: 'en' }, { id: '2', name: 'x' }, { id: '3', name: 5, language: 'en' }, { id: '4', name: 'ok', language: 'en' }]])
    expect(await run({ action: 'sync' })).toEqual({ synced: 1 })
    expect(templateDocs()).toEqual(['wa_templates/ok_en'])
  })

  it('a Graph failure mid-paging surfaces readable, retryable as unavailable', async () => {
    fake.inject('templates.get', { status: 500 })
    await fails(run({ action: 'sync' }), 'unavailable', /^Meta: /)
  })
})

describe('W2.2 submit payload (AC: {name lower_snake <=512, language, category, components:[BODY {{n}} + example]})', () => {
  it('template not found, missing templateId: not-found; wrong channel: invalid-argument; no request sent', async () => {
    await fails(run({ action: 'submit', templateId: 'nope' }), 'not-found', /not found/)
    await fails(run({ action: 'submit' }), 'not-found', /not found/)
    await fails(run({ action: 'submit', templateId: 'm1' }), 'invalid-argument', /WhatsApp/)
    crmTemplates(waTpl({ channel: 'WhatsApp' }))
    await fails(run({ action: 'submit', templateId: 't1' }), 'invalid-argument', /WhatsApp/)
    expect(fake.requests).toHaveLength(0)
  })

  it('templates doc missing or templates not an array: not-found', async () => {
    docs.delete('shared_documents/templates')
    await fails(run({ action: 'submit', templateId: 't1' }), 'not-found', /not found/)
    docs.set('shared_documents/templates', { doc: { templates: { t1: waTpl() } } })
    await fails(run({ action: 'submit', templateId: 't1' }), 'not-found', /not found/)
  })

  it.each([['empty', ''], ['whitespace', '  \n\t '], ['missing', undefined], ['non-string', 42]])('body %s is rejected locally', async (_label, body) => {
    crmTemplates(waTpl({ body }))
    await fails(run({ action: 'submit', templateId: 't1' }), 'invalid-argument', /empty/)
    expect(fake.requests).toHaveLength(0)
  })

  it('body of exactly 1024 chars passes, 1025 is rejected', () => {
    expect(buildSubmitPayload(waTpl({ body: 'a'.repeat(1024) })).components[0].text).toHaveLength(1024)
    expect(() => buildSubmitPayload(waTpl({ body: 'a'.repeat(1025) }))).toThrow(/over 1024/)
  })

  it('length limit is measured after {{word}} becomes {{n}}', () => {
    const body = `${'a'.repeat(1018)}{{customer_name}}.`
    expect(buildSubmitPayload(waTpl({ body })).components[0].text).toBe(`${'a'.repeat(1018)}{{1}}.`)
  })

  it('very long body (beyond the 5000 read cap) is still rejected', () => {
    expect(() => buildSubmitPayload(waTpl({ body: 'b'.repeat(9000) }))).toThrow(/over 1024/)
  })

  it.each([['all punctuation', '!!!'], ['unicode only', 'नमस्ते'], ['emoji only', '🎉🎉'], ['starts with digit', '2024 Offer'], ['underscore then digit', '_9x']])('name that slugs to an invalid id (%s) is rejected', (_label, name) => {
    expect(() => buildSubmitPayload(waTpl({ name, api: { language: 'en' } }))).toThrow(/must start with a letter/)
  })

  it('unicode / emoji names keep only the ascii part, lower_snake', () => {
    expect(buildSubmitPayload(waTpl({ api: { name: 'Diwali 🎉 Offer — Ünit 2' } })).name).toBe('diwali_offer_nit_2')
    expect(buildSubmitPayload(waTpl({ api: { name: '  Big--Sale!! ' } })).name).toBe('big_sale')
  })

  it('falls back to template.name when api.name is missing', () => {
    expect(buildSubmitPayload(waTpl({ name: 'Site Visit Reminder', api: {} })).name).toBe('site_visit_reminder')
    expect(buildSubmitPayload({ name: 'No Api', body: 'x', channel: 'whatsapp' }).name).toBe('no_api')
  })

  it('name is capped at 512 characters', () => {
    expect(buildSubmitPayload(waTpl({ api: { name: 'n'.repeat(600) } })).name).toHaveLength(512)
    expect(buildSubmitPayload(waTpl({ api: { name: 'n'.repeat(512) } })).name).toHaveLength(512)
  })

  it('repeated {{word}} reuses its number; {{ spaced }} counts as the same key', () => {
    const payload = buildSubmitPayload(waTpl({ body: 'Hi {{name}} / {{ name }} / {{project}} / {{name}} ok' }))
    expect(payload.components[0]).toEqual({ type: 'BODY', text: 'Hi {{1}} / {{1}} / {{2}} / {{1}} ok', example: { body_text: [['Sample name', 'Sample project']] } })
  })

  it('unknown placeholders are numbered too and get a sample', () => {
    const payload = buildSubmitPayload(waTpl({ body: 'X {{totally_unknown_key}} {{1}} ok' }))
    expect(payload.placeholders).toEqual(['totally_unknown_key', '1'])
    expect(payload.components[0].text).toBe('X {{1}} {{2}} ok')
    expect(payload.components[0].example).toEqual({ body_text: [['Sample totally unknown key', 'Sample 1']] })
  })

  it('body with no placeholders has no example block', () => {
    expect(buildSubmitPayload(waTpl({ body: 'Plain text' })).components[0]).toEqual({ type: 'BODY', text: 'Plain text' })
  })

  it('single braces and non-word placeholders are rejected locally as stray braces', () => {
    expect(() => buildSubmitPayload(waTpl({ body: 'a {name} b' }))).toThrow(/stray/)
    expect(() => buildSubmitPayload(waTpl({ body: 'c {{first-name}} d' }))).toThrow(/stray/)
  })

  // Bug: stray {{ / }} around or next to a placeholder reach Meta, which then rejects the whole template.
  it('nested or unbalanced braces are rejected locally instead of reaching Meta', () => {
    for (const body of ['Hi {{{{name}}}}', 'Hi {{name}', 'Hi {{name}}}', 'Hi {{{name}}']) {
      expect(() => buildSubmitPayload(waTpl({ body }))).toThrow()
    }
  })

  it('more than 10 variables: numbered 1..n with one sample each', () => {
    const keys = Array.from({ length: 12 }, (_, i) => `v${i}`)
    const payload = buildSubmitPayload(waTpl({ body: `Start ${keys.map(k => `{{${k}}}`).join(' and ')} end` }))
    expect(payload.placeholders).toHaveLength(12)
    expect(payload.components[0].text).toContain('{{12}}')
    expect((payload.components[0].example as { body_text: string[][] }).body_text[0]).toHaveLength(12)
  })

  it.each([['marketing', 'MARKETING'], ['MARKETING', 'MARKETING'], ['Utility', 'UTILITY'], ['authentication', 'UTILITY'], ['promo', 'UTILITY'], [undefined, 'UTILITY'], [5, 'UTILITY']])('category %s -> %s', (category, expected) => {
    expect(buildSubmitPayload(waTpl({ api: { name: 'x', category } })).category).toBe(expected)
  })

  it('language missing defaults to en; en_US / pt_BR pass through', () => {
    expect(buildSubmitPayload(waTpl({ api: { name: 'x' } })).language).toBe('en')
    expect(buildSubmitPayload(waTpl({ api: { name: 'x', language: '' } })).language).toBe('en')
    expect(buildSubmitPayload(waTpl({ api: { name: 'x', language: 'pt_BR' } })).language).toBe('pt_BR')
  })

  it('templates under the legacy top-level templates key are found', async () => {
    docs.set('shared_documents/templates', { templates: [waTpl()] })
    expect(await run({ action: 'submit', templateId: 't1' })).toMatchObject({ docId: 'welcome_lead_en' })
  })
})

describe('W2.2 submit write (AC: stores PENDING + Meta id)', () => {
  it('posts exactly {name, language, category, components} to /{waba}/message_templates', async () => {
    crmTemplates(waTpl({ body: 'Hi {{name}}, see {{project}} soon' }))
    fake.set('templates.post', { id: '901', status: 'PENDING', category: 'MARKETING' })
    await run({ action: 'submit', templateId: 't1' })
    const post = fake.requests.find(r => r.method === 'POST')!
    expect(post.path).toBe('/12345/message_templates')
    expect(Object.keys(submitted()!).sort()).toEqual(['category', 'components', 'language', 'name'])
    expect(JSON.stringify(post.body)).not.toContain(TOKEN)
  })

  it('Meta response without status stores PENDING; lowercase status is upper-cased', async () => {
    fake.set('templates.post', { id: '55' })
    expect(await run({ action: 'submit', templateId: 't1' })).toEqual({ docId: 'welcome_lead_en', metaId: '55', status: 'PENDING' })
    fake.set('templates.post', { id: '56', status: 'approved' })
    expect(await run({ action: 'submit', templateId: 't1' })).toMatchObject({ status: 'APPROVED', metaId: '56' })
  })

  it('resubmit merges over an existing doc: webhook statusAt survives, old reason cleared', async () => {
    docs.set('wa_templates/welcome_lead_en', { status: 'REJECTED', reason: 'INVALID_FORMAT', statusAt: 'w' })
    fake.set('templates.post', { id: '77', status: 'PENDING' })
    await run({ action: 'submit', templateId: 't1' })
    expect(docs.get('wa_templates/welcome_lead_en')).toMatchObject({ status: 'PENDING', metaId: '77', reason: '', statusAt: 'w', category: 'MARKETING', language: 'en' })
  })

  it('Meta rejection writes no local doc', async () => {
    fake.inject('templates.post', { status: 400, code: 100, subcode: 2388024 })
    await fails(run({ action: 'submit', templateId: 't1' }), 'failed-precondition', /already exists/)
    expect(templateDocs()).toEqual([])
  })
})

describe('W2.2 Meta errors (AC: readable messages; token never leaks)', () => {
  const submit = () => run({ action: 'submit', templateId: 't1' })

  it('duplicate subcode 2388024', async () => {
    fake.inject('templates.post', { status: 400, code: 100, subcode: 2388024 })
    await fails(submit(), 'failed-precondition', /already exists on Meta/)
  })

  it('still-deleting subcode 2388023', async () => {
    fake.inject('templates.post', { status: 400, code: 100, subcode: 2388023 })
    await fails(submit(), 'failed-precondition', /still deleting/)
  })

  it.each([2388293, 2388043])('variable subcode %s', async subcode => {
    fake.inject('templates.post', { status: 400, code: 100, subcode })
    await fails(submit(), 'failed-precondition', /rejected the variables/)
  })

  it('HTTP 429 rate limit is retryable -> unavailable', async () => {
    fake.inject('templates.post', { status: 429, code: 4 })
    await fails(submit(), 'unavailable', /Meta/)
  })

  it('code 130429 throughput limit on a 400 is retryable -> unavailable', async () => {
    fake.inject('templates.post', { status: 400, code: 130429 })
    await fails(submit(), 'unavailable', /Meta/)
  })

  it('HTTP 500 -> unavailable', async () => {
    fake.inject('templates.post', { status: 500, code: 1 })
    await fails(submit(), 'unavailable', /^Meta: /)
  })

  it('network throw -> HttpsError (not a raw TypeError) with no token', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError(`fetch failed for ${base}/x?access_token=${TOKEN}`))
    const error = await failure(submit())
    expect(['unavailable', 'failed-precondition']).toContain(error?.code)
    expect(error?.message).not.toContain(TOKEN)
    expect(templateDocs()).toEqual([])
  })

  it('error message echoing the token (raw and url-encoded) is scrubbed', async () => {
    serveError(400, { message: `Bad token ${TOKEN} / ${encodeURIComponent(TOKEN)} access_token=${TOKEN}`, code: 1 })
    const error = await failure(submit())
    expect(error?.message).not.toContain(TOKEN)
    expect(error?.message).not.toContain(encodeURIComponent(TOKEN))
  })

  it('token never written to console during a failing call', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => undefined))
    fake.inject('templates.post', { status: 500 })
    await failure(submit())
    fake.inject('templates.delete', { status: 400, code: 100 })
    await failure(run({ action: 'delete', name: 'hello' }))
    for (const spy of spies) for (const args of spy.mock.calls) expect(JSON.stringify(args)).not.toContain(TOKEN)
  })

  it('Graph text mentioning a category is mapped to the category message', () => {
    expect(readableMetaError(new GraphError('Template category does not match content', 400, 100, 0, '', false))).toMatch(/category/)
  })

  it('unknown error falls back to "Meta: <message>"', () => {
    expect(readableMetaError(new GraphError('Something odd', 403, 10, 0, '', false))).toBe('Meta: Something odd')
  })

  // Bug: Meta's template errors carry message "Invalid parameter"; the specifics are in error_user_title/msg,
  // which readableMetaError never reads, so a category mismatch is reported as a variables problem.
  it('category mismatch reported as "Invalid parameter" + category title reads as a category error', async () => {
    serveError(400, { message: 'Invalid parameter', type: 'OAuthException', code: 100, error_subcode: 2388299, error_user_title: 'Template category does not match', error_user_msg: 'The content does not match the UTILITY category' })
    await fails(submit(), 'failed-precondition', /category/i)
  })

  // Bug: an expired/invalid token (code 190) on a 400 is turned into a template-name hint.
  it('invalid OAuth token (code 190) is not presented as a template-name problem', async () => {
    serveError(400, { message: 'Invalid OAuth access token - Cannot parse access token', type: 'OAuthException', code: 190 })
    const error = await failure(submit())
    expect(error?.message).not.toMatch(/Names use lower-case/)
  })
})

describe('W2.2 delete (AC: removes by name)', () => {
  it('removes every language locally and only after Meta succeeds', async () => {
    docs.set('wa_templates/promo_en', { name: 'promo' }); docs.set('wa_templates/promo_pt_BR', { name: 'promo' }); docs.set('wa_templates/promo_en_US', { name: 'promo' })
    docs.set('wa_templates/promo2_en', { name: 'promo2' })
    expect(await run({ action: 'delete', name: 'promo' })).toEqual({ deleted: true, removed: 3 })
    expect(templateDocs()).toEqual(['wa_templates/promo2_en'])
    const del = fake.requests.find(r => r.method === 'DELETE')!
    expect(del.path).toBe('/12345/message_templates')
    expect(del.query.name).toBe('promo')
  })

  it.each([['space', 'a b'], ['ampersand', 'a&name=other'], ['hash', 'a#b'], ['slash', '../x'], ['percent', 'a%26b'], ['uppercase', 'Promo'], ['empty', ''], ['missing', undefined], ['digit first', '1promo'], ['unicode', 'प्रोमो']])('name with %s is rejected locally with no request', async (_label, name) => {
    await fails(run({ action: 'delete', name }), 'invalid-argument', /name/)
    expect(fake.requests).toHaveLength(0)
  })

  it('the name travels as an encoded query parameter (no extra params injected)', async () => {
    await run({ action: 'delete', name: 'promo_2026' })
    const del = fake.requests.find(r => r.method === 'DELETE')!
    expect(Object.keys(del.query).sort()).toEqual(['access_token', 'name'])
  })

  it.each([[400, 'failed-precondition'], [500, 'unavailable'], [429, 'unavailable']])('Meta failing with %s keeps local docs', async (status, code) => {
    docs.set('wa_templates/promo_en', { name: 'promo' }); docs.set('wa_templates/promo_hi', { name: 'promo' })
    fake.inject('templates.delete', { status, code: 100 })
    await fails(run({ action: 'delete', name: 'promo' }), code, /Meta/)
    expect(templateDocs()).toEqual(['wa_templates/promo_en', 'wa_templates/promo_hi'])
  })

  it('network throw on delete keeps local docs', async () => {
    docs.set('wa_templates/promo_en', { name: 'promo' })
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'))
    await failure(run({ action: 'delete', name: 'promo' }))
    expect(templateDocs()).toEqual(['wa_templates/promo_en'])
  })

  it('delete with no local docs reports removed: 0', async () => {
    expect(await run({ action: 'delete', name: 'ghost' })).toEqual({ deleted: true, removed: 0 })
  })

  // Bug: applyTemplateStatus (waInbound.ts:85) writes only status/reason/statusAt, so a template first seen via
  // webhook has no `name` field and `where('name','==',name)` leaves it behind after a delete.
  it('webhook-only docs (no name field) are removed too', async () => {
    docs.set('wa_templates/promo_en', { status: 'APPROVED', reason: '', statusAt: 'w' })
    await run({ action: 'delete', name: 'promo' })
    expect(templateDocs()).toEqual([])
  })

  // Bug: str(data.name, 512) truncates before validating, so a 513-char name deletes the 512-char prefix template.
  it('a name over 512 characters is rejected, not truncated into another template', async () => {
    docs.set(`wa_templates/${'a'.repeat(512)}_en`, { name: 'a'.repeat(512) })
    await fails(run({ action: 'delete', name: 'a'.repeat(513) }), 'invalid-argument', /name/)
    expect(fake.requests).toHaveLength(0)
  })
})
