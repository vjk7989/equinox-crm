import { beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>
const state = vi.hoisted(() => ({
  docs: new Map<string, Data>(),
  audit: [] as Data[],
  calls: [] as { path: string; method: string; body: unknown; token: string }[],
  failOn: '' as string,
  original: {} as Data,
}))

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'tok' }) }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => ({ email: 'a@x.com', role: 'admin' }) }))
vi.mock('./graphClient', async importOriginal => {
  const original = await importOriginal<typeof import('./graphClient')>()
  return {
    ...original,
    graph: async (path: string, options: { method?: string; body?: unknown; token: string }) => {
      state.calls.push({ path, method: options.method ?? 'GET', body: options.body, token: options.token })
      const key = `${options.method ?? 'GET'} ${path}`
      if (state.failOn && key.startsWith(state.failOn)) throw new original.GraphError('Meta said no', 400, 100, 0, 'bad', false)
      if (key === 'POST 555/leadgen_forms') return { id: '9001' }
      if (key === 'GET 777') return state.original
      return { success: true }
    },
  }
})

import { runMetaAdmin } from './metaAdmin'

const db = {
  doc: (path: string) => ({
    path,
    get: async () => ({ exists: state.docs.has(path), data: () => state.docs.get(path) }),
    set: async (data: Data) => {
      const merged = structuredClone(state.docs.get(path) ?? {}) as { doc?: { meta?: { fieldMap?: Data } } }
      const incoming = data as { doc: { meta: { fieldMap: Data } } }
      merged.doc = { ...merged.doc, meta: { ...merged.doc?.meta, fieldMap: { ...merged.doc?.meta?.fieldMap, ...incoming.doc.meta.fieldMap } } }
      state.docs.set(path, merged as Data)
    },
  }),
  collection: (name: string) => ({ add: async (entry: Data) => { state.audit.push({ collection: name, ...entry }) } }),
}
const actor = { email: 'a@x.com', role: 'admin' }
const run = (data: Data) => runMetaAdmin(db as never, data, 'tok', 'http://graph', actor)
const writes = () => state.calls.filter(call => call.method === 'POST')

beforeEach(() => {
  state.docs.clear()
  state.audit.length = 0
  state.calls.length = 0
  state.failOn = ''
  state.docs.set('integrations/meta', { pageId: '555' })
  state.original = {
    name: 'Old form', locale: 'en_US', privacy_policy_url: 'https://a.com/p',
    questions: [{ type: 'PHONE', key: 'phone_number' }, { type: 'FULL_NAME' }],
    thank_you_page: { title: 'T', body: 'B', button_text: 'Go', website_url: 'https://a.com' },
  }
})

describe('form actions', () => {
  it('createForm posts the payload once and audits it', async () => {
    expect(await run({ action: 'createForm', name: 'New form' })).toEqual({ formId: '9001', fieldMapAdded: false })
    expect(writes()).toHaveLength(1)
    expect(writes()[0]).toMatchObject({ path: '555/leadgen_forms', body: { name: 'New form', locale: 'EN_US' } })
    expect(state.audit).toHaveLength(1)
    expect(state.audit[0]).toMatchObject({ collection: 'meta_audit', by: 'a@x.com', role: 'admin', source: 'user', action: 'createForm', level: 'form', objectId: '9001', objectName: 'New form', result: 'ok' })
  })

  it('maps the opt-in field once when waOptIn is on and unmapped', async () => {
    await run({ action: 'createForm', name: 'F', waOptIn: { enabled: true } })
    expect(state.docs.get('shared_documents/crm_settings')).toEqual({ doc: { meta: { fieldMap: { wa_opt_in: 'waOptIn' } } } })
    expect(await run({ action: 'createForm', name: 'F2', waOptIn: { enabled: true } })).toMatchObject({ fieldMapAdded: false })
  })

  it('validation errors make no Graph call and no audit row', async () => {
    await expect(run({ action: 'createForm', name: 'F', privacyUrl: 'http://x.com' })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(state.calls).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })

  it('a Graph failure is audited as an error, not retried, and surfaces as unavailable', async () => {
    state.failOn = 'POST 555/leadgen_forms'
    await expect(run({ action: 'createForm', name: 'F' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(writes()).toHaveLength(1)
    expect(state.audit[0]).toMatchObject({ action: 'createForm', result: 'error', error: 'Meta said no' })
  })

  it('archiveForm posts ARCHIVED and audits', async () => {
    expect(await run({ action: 'archiveForm', formId: '777' })).toEqual({ archived: true })
    expect(writes()).toEqual([expect.objectContaining({ path: '777', body: { status: 'ARCHIVED' } })])
    expect(state.audit[0]).toMatchObject({ action: 'archiveForm', objectId: '777', level: 'form', result: 'ok' })
    await expect(run({ action: 'archiveForm', formId: 'bad' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('duplicateForm rebuilds with changes and the (copy) suffix, archiving the original after the create', async () => {
    const result = await run({ action: 'duplicateForm', formId: '777', changes: { locale: 'en_GB' }, archiveOriginal: true })
    expect(result).toEqual({ formId: '9001', fieldMapAdded: false, archived: true })
    expect(state.calls.map(call => `${call.method} ${call.path}`)).toEqual(['GET 777', 'POST 555/leadgen_forms', 'POST 777'])
    expect(writes()[0].body).toMatchObject({ name: 'Old form (copy)', locale: 'EN_GB', privacy_policy: { url: 'https://a.com/p' }, questions: [{ type: 'PHONE' }, { type: 'FULL_NAME' }] })
    expect(state.audit.map(row => row.action)).toEqual(['duplicateForm', 'archiveForm'])
  })

  it('duplicateForm keeps the original when the create fails and reports an archive failure without hiding the copy', async () => {
    state.failOn = 'POST 555/leadgen_forms'
    await expect(run({ action: 'duplicateForm', formId: '777', archiveOriginal: true })).rejects.toMatchObject({ code: 'unavailable' })
    expect(writes().map(call => call.path)).toEqual(['555/leadgen_forms'])
    state.calls.length = 0
    state.failOn = 'POST 777'
    const result = await run({ action: 'duplicateForm', formId: '777', name: 'Named', archiveOriginal: true })
    expect(result).toMatchObject({ formId: '9001', archived: false, archiveError: 'Meta said no' })
    expect(writes()[0].body).toMatchObject({ name: 'Named' })
  })
})
