import { beforeEach, describe, expect, it, vi } from 'vitest'
import { docs, firestoreMock, hooks, reset } from '../partners/occFirestore.testutil'

const files = vi.hoisted(() => new Map<string, { contentType: string; bytes: number[] }>())
vi.mock('firebase-admin/firestore', () => firestoreMock)
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({ bucket: () => ({ file: (path: string) => ({
    getSignedUrl: async () => [`https://signed/${path}`],
    exists: async () => [files.has(path)],
    getMetadata: async () => [{ contentType: files.get(path)!.contentType, size: String(files.get(path)!.bytes.length) }],
    download: async () => [Buffer.from(files.get(path)!.bytes)],
  }) }) }),
}))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (handler: unknown) => handler }
})
vi.mock('../options', () => ({}))

const legal = await import('./documents')
const call = (fn: unknown, email: string, data: object = {}) =>
  (fn as (request: object) => Promise<any>)({ auth: { token: { email, email_verified: true } }, data })
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]
const base = { title: 'Secret land deed', typeId: 'title-deed', statusId: 'draft', links: [{ kind: 'unit', id: 'v1' }] }
const create = (email: string, extra: object = {}) => call(legal.legalSave, email, { ...base, ...extra })
const upload = async (docId: string, email = 'adm@x.com', bytes = PDF) => {
  const { path } = await call(legal.legalUploadUrl, email, { docId, name: 'deed.pdf', type: 'application/pdf', size: bytes.length })
  files.set(path, { contentType: 'application/pdf', bytes })
  return path as string
}
const add = (docId: string, path: string, email = 'adm@x.com') => call(legal.legalVersionAdd, email, { docId, path, name: 'deed.pdf' })
const logged = () => [...docs].filter(([path]) => path.startsWith('legal_access_log/')).map(([, row]) => `${row.action}:${row.email ?? ''}`)

beforeEach(() => {
  reset()
  files.clear()
  for (const [name, role] of [['adm', 'admin'], ['mgr', 'manager'], ['exe', 'executive'], ['acc', 'accounts']]) docs.set(`allowlist/${name}@x.com`, { role })
  docs.set('crm_units/v1', {})
  docs.set('legal_settings/main', { manageRoles: ['manager'], viewRoles: ['executive'], version: 1 })
})

describe('register and versions', () => {
  it('numbers two uploads at once 1 and 2 and keeps both', async () => {
    const { id } = await create('mgr@x.com')
    const [first, second] = [await upload(id), await upload(id)]
    const both = await Promise.all([add(id, first), add(id, second)])
    expect(both.map(row => row.version).sort()).toEqual([1, 2])
    expect(hooks.retries).toBeGreaterThan(0)
    // Registering the same file again changes nothing.
    await add(id, first)
    expect(docs.get(`legal_docs/${id}`)!.versions).toHaveLength(2)
  })

  it('checks the stored file, not the declared one', async () => {
    const { id } = await create('adm@x.com')
    await expect(add(id, await upload(id, 'adm@x.com', [1, 2, 3, 4, 5]))).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(legal.legalUploadUrl, 'adm@x.com', { docId: id, type: 'text/html', size: 5 })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('logs every open and never returns a path in the list', async () => {
    const { id } = await create('adm@x.com')
    await add(id, await upload(id))
    expect((await call(legal.legalFileUrl, 'exe@x.com', { docId: id })).url).toContain(`legal/${id}/`)
    expect(logged()).toEqual(['open:'])
    expect(JSON.stringify(await call(legal.legalList, 'exe@x.com'))).not.toContain(`legal/${id}/`)
    await expect(call(legal.legalList, 'acc@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(legal.legalArchive, 'exe@x.com', { docId: id, rev: 1 })).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('restricted documents', () => {
  it('are invisible without a grant: same answer as a missing document, on every call', async () => {
    const { id } = await create('adm@x.com', { restricted: true })
    expect((await call(legal.legalList, 'mgr@x.com')).docs).toEqual([])
    for (const fn of [legal.legalFileUrl, legal.legalSave, legal.legalArchive, legal.legalUploadUrl, legal.legalVersionAdd]) {
      const hidden = await call(fn, 'mgr@x.com', { docId: id }).catch(error => [error.code, error.message])
      const absent = await call(fn, 'mgr@x.com', { docId: 'nope' }).catch(error => [error.code, error.message])
      expect(hidden).toEqual(absent)
      expect(hidden).toEqual(['not-found', 'Document not found'])
    }
  })

  it('names only roles with the Legal page, and a named person whose role loses it has no access', async () => {
    const { id } = await create('adm@x.com', { restricted: true })
    const name = () => call(legal.legalAccessSet, 'adm@x.com', { docId: id, restricted: true, allowed: ['acc@x.com'] })
    await expect(name()).rejects.toThrow("acc@x.com's role does not have the Legal page")
    const settings = docs.get('legal_settings/main')!
    docs.set('legal_settings/main', { ...settings, viewRoles: ['accounts'] })
    await name()
    expect((await call(legal.legalList, 'acc@x.com')).docs).toHaveLength(1)
    docs.set('legal_settings/main', settings)
    await expect(call(legal.legalList, 'acc@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('logs grants and removals, and a person who left loses access', async () => {
    // Only a role with the Legal page can be named.
    docs.set('legal_settings/main', { ...docs.get('legal_settings/main')!, viewRoles: ['executive', 'accounts'] })
    const { id } = await create('adm@x.com', { restricted: true })
    const set = (allowed: string[]) => call(legal.legalAccessSet, 'adm@x.com', { docId: id, restricted: true, allowed })
    // The screens send the rev they read; an older one is refused.
    await expect(call(legal.legalAccessSet, 'adm@x.com', { docId: id, rev: -1, restricted: true, allowed: [] })).rejects.toMatchObject({ code: 'aborted' })
    await set(['acc@x.com'])
    expect((await call(legal.legalList, 'acc@x.com')).docs).toHaveLength(1)
    docs.set('hr_employees/e1', { email: 'acc@x.com', status: 'exited' })
    await expect(call(legal.legalList, 'acc@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(set(['acc@x.com', 'stranger@x.com'])).rejects.toMatchObject({ code: 'invalid-argument' })
    await set([])
    expect(logged()).toEqual(['restrict:', 'grant:acc@x.com', 'remove:acc@x.com'])
  })
})

describe('access log', () => {
  it('is for admins, newest first and capped', async () => {
    for (const [n, docId] of [['1', 'a'], ['2', 'b'], ['3', 'a']]) docs.set(`legal_access_log/${n}`, { docId, at: `2026-12-0${n}`, action: 'open' })
    const read = (data: object, email = 'adm@x.com') => call(legal.legalAccessLog, email, data)
    expect((await read({ limit: 2 })).entries.map((row: { at: string }) => row.at)).toEqual(['2026-12-03', '2026-12-02'])
    expect(await read({ docId: 'a', limit: 1 })).toMatchObject({ entries: [{ at: '2026-12-03' }], more: true })
    await expect(read({}, 'mgr@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('settings', () => {
  it('keeps a dropped type as switched off', async () => {
    await call(legal.legalSettingsSave, 'adm@x.com', { version: 1, types: [{ label: 'Lease' }] })
    const stored = docs.get('legal_settings/main')!
    expect(stored.types.find((row: { id: string }) => row.id === 'title-deed').active).toBe(false)
    expect(stored.manageRoles).toEqual(['manager'])
    await expect(create('adm@x.com')).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('the legal page in the menu', () => {
  it('saving the settings copies who may view or manage, once each and without admin, to the CRM settings', async () => {
    docs.delete('legal_settings/main')
    await call(legal.legalSettingsSave, 'adm@x.com', { version: 0, viewRoles: ['manager', 'hr', 'admin'], manageRoles: ['manager'] })
    expect(docs.get('shared_documents/crm_settings')).toMatchObject({ doc: { permissions: { legalRoles: ['manager', 'hr'] } }, updatedAt: expect.any(String) })
  })
})
