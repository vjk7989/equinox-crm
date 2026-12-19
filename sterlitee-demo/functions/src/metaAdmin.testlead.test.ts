import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>

const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const audits: Data[] = []
  const db = {
    doc: (path: string) => ({ path, get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }) }),
    collection: (name: string) => ({ add: async (data: Data) => { if (name === 'meta_audit') audits.push(data) } }),
  }
  return { docs, audits, db }
})

const TOKEN = 'sys-token-SECRET-123'
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => TOKEN }) }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => ({}) }))

import { clearPageTokenCache } from './metaToken'
import { runMetaAdmin } from './metaAdmin'

const calls: Array<{ method: string; path: string; body: Data | undefined }> = []
const state = { existing: true, postFailsAlways: false, token: '' }
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const actor = { email: 'a@x.com', role: 'admin' }
const run = (data: Data) => runMetaAdmin(fake.db as never, data, TOKEN, 'https://graph.test/v23.0', actor)

beforeEach(() => {
  fake.audits.length = 0
  fake.docs.set('integrations/meta', { pageId: '555' })
  calls.length = 0
  clearPageTokenCache()
  Object.assign(state, { existing: true, postFailsAlways: false })
  let posts = 0
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    const path = url.pathname.replace('/v23.0', '')
    calls.push({ method, path, body: init?.body ? (JSON.parse(String(init.body)) as Data) : undefined })
    if (method === 'POST' && path === '/123/test_leads') {
      posts++
      if (state.postFailsAlways || (state.existing && posts === 1)) return json(400, { error: { message: 'A test lead already exists for this form', code: 100 } })
      return json(200, { id: 'L9' })
    }
    if (method === 'GET' && path === '/123/test_leads') return json(200, { data: [{ id: '1001' }] })
    if (method === 'DELETE') return json(200, { success: true })
    return json(404, { error: { message: 'no route', code: 100 } })
  })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('testLead', () => {
  it('creates a test lead with obvious values and audits', async () => {
    state.existing = false
    expect(await run({ action: 'testLead', formId: '123' })).toEqual({ leadId: 'L9' })
    expect(calls).toHaveLength(1)
    expect(calls[0].body).toEqual({ field_data: [{ name: 'full_name', values: ['CRM Test Lead'] }, { name: 'phone_number', values: ['+919999999999'] }] })
    expect(fake.audits[0]).toMatchObject({ action: 'testLead', objectId: '123', by: 'a@x.com', result: 'ok', after: 'L9' })
  })
  it('when one already exists it deletes the old one and posts once more', async () => {
    expect(await run({ action: 'testLead', formId: '123' })).toEqual({ leadId: 'L9' })
    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual(['POST /123/test_leads', 'GET /123/test_leads', 'DELETE /1001', 'POST /123/test_leads'])
  })
  it('retries only once, then audits the error and keeps the token out', async () => {
    state.postFailsAlways = true
    const error = await run({ action: 'testLead', formId: '123' }).catch(e => e as Error)
    expect(error).toBeInstanceOf(Error)
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(2)
    expect(fake.audits.at(-1)).toMatchObject({ action: 'testLead', result: 'error' })
    expect(JSON.stringify([fake.audits, (error as Error).message])).not.toContain(TOKEN)
  })
  it('an unrelated error is not retried', async () => {
    vi.stubGlobal('fetch', async () => json(400, { error: { message: 'Invalid parameter', code: 100 } }))
    await expect(run({ action: 'testLead', formId: '123' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(fake.audits.at(-1)).toMatchObject({ result: 'error' })
  })
  it.each([[''], ['abc'], ['12 3'], [undefined]])('rejects formId %j without calling Meta', async formId => {
    await expect(run({ action: 'testLead', formId })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(calls).toEqual([])
  })
})
