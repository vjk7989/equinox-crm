// R8.1 and R8.2 edges: hidden means missing, only admin grants, versions are only ever added, stored files are checked.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { docs, firestoreMock, hooks, reset } from '../partners/occFirestore.testutil'
import { FILE_TYPES, MAX_FILE_BYTES, MAX_VERSIONS } from './legalLib'

type Data = Record<string, any>
const files = vi.hoisted(() => new Map<string, { contentType?: string; bytes: number[]; size?: string }>())
const signed = vi.hoisted(() => [] as Record<string, any>[])
vi.mock('firebase-admin/firestore', () => firestoreMock)
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({ bucket: () => ({ file: (path: string) => ({
    getSignedUrl: async (options: object) => { signed.push({ path, ...options }); return [`https://signed/${path}`] },
    exists: async () => [files.has(path)],
    getMetadata: async () => [{ contentType: files.get(path)!.contentType, size: files.get(path)!.size ?? String(files.get(path)!.bytes.length) }],
    download: async ({ start, end }: { start: number; end: number }) => [Buffer.from(files.get(path)!.bytes.slice(start, end + 1))],
  }) }) }),
}))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (handler: unknown) => handler }
})
vi.mock('../options', () => ({}))

// Named one by one: legalAccessLog is being added by someone else.
const { legalAccessSet, legalArchive, legalFileUrl, legalList, legalSave, legalSettingsSave, legalUploadUrl, legalVersionAdd } = await import('./documents')
const ALL = { legalAccessSet, legalArchive, legalFileUrl, legalList, legalSave, legalSettingsSave, legalUploadUrl, legalVersionAdd }
const BY_ID = { legalSave, legalArchive, legalFileUrl, legalUploadUrl, legalVersionAdd }

const raw = (fn: unknown, request: object) => (fn as (request: object) => Promise<any>)(request)
const call = (fn: unknown, email: string, data: unknown = {}) => raw(fn, { auth: { token: { email, email_verified: true } }, data })
const outcome = (run: Promise<unknown>) => run.then(value => ({ value }), error => ({ code: error.code, message: error.message }))
const base = { title: 'Secret land deed', typeId: 'title-deed', statusId: 'draft', links: [] }
const create = async (email: string, extra: object = {}) => (await call(legalSave, email, { ...base, ...extra })).id as string
const doc = (id: string) => docs.get(`legal_docs/${id}`)!
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const store = (id: string, n = 1, file: Data = {}, ext = '.pdf') => {
  const path = `legal/${id}/${uuid(n)}${ext}`
  files.set(path, { contentType: 'application/pdf', bytes: PDF, ...file })
  return path
}
const add = (docId: string, path: string, email = 'adm@x.com', name = 'deed.pdf') => call(legalVersionAdd, email, { docId, path, name })
const grant = (docId: string, allowed: unknown[], restricted = true) => call(legalAccessSet, 'adm@x.com', { docId, restricted, allowed })
const logged = () => [...docs].filter(([path]) => path.startsWith('legal_access_log/')).map(([, row]) => `${row.action}:${row.email ?? ''}`)

beforeEach(() => {
  reset()
  files.clear()
  signed.length = 0
  for (const [name, role] of [['adm', 'admin'], ['mgr', 'manager'], ['mgr2', 'manager'], ['exe', 'executive'], ['acc', 'accounts']]) docs.set(`allowlist/${name}@x.com`, { role })
  docs.set('legal_settings/main', { manageRoles: ['manager'], viewRoles: ['executive'], version: 1 })
})

describe('a hidden document answers like a missing one', () => {
  it.each(Object.entries(BY_ID))('%s, with full valid input, for managers, viewers and roles outside the register', async (_, fn) => {
    const id = await create('adm@x.com', { restricted: true })
    await add(id, store(id))
    for (const email of ['mgr@x.com', 'exe@x.com', 'acc@x.com']) {
      const ask = (docId: string) => outcome(call(fn, email, { ...base, docId, rev: 1, path: store(docId, 2), name: 'a.pdf', type: 'application/pdf', size: 5, version: 1 }))
      expect(await ask(id)).toEqual({ code: 'not-found', message: 'Document not found' })
      expect(await ask('nope')).toEqual({ code: 'not-found', message: 'Document not found' })
    }
    expect(doc(id)).toMatchObject({ rev: 1, archived: false })
    expect(doc(id).versions).toHaveLength(1)
  })

  it('leaves the list exactly as if it were not there, whatever the filter', async () => {
    await create('adm@x.com', { title: 'Open one' })
    const before = await call(legalList, 'mgr@x.com')
    const id = await create('adm@x.com', { restricted: true })
    expect(await call(legalList, 'mgr@x.com')).toEqual(before)
    await call(legalArchive, 'adm@x.com', { docId: id, rev: 1 })
    expect((await call(legalList, 'mgr@x.com', { archived: true, typeId: 'title-deed' })).docs).toEqual([])
    expect((await outcome(call(legalList, 'acc@x.com')))).toMatchObject({ code: 'permission-denied' })
  })

  it('takes effect inside the transaction when access is removed while a save is running', async () => {
    const id = await create('mgr@x.com')
    hooks.beforeCommit = () => docs.set(`legal_docs/${id}`, { ...doc(id), restricted: true, allowed: [], rev: 2 })
    expect(await outcome(call(legalSave, 'mgr@x.com', { ...base, title: 'Late edit', docId: id, rev: 1 }))).toEqual({ code: 'not-found', message: 'Document not found' })
    expect(doc(id).title).toBe(base.title)
  })

  it('gives a named viewer the file but no change, and does not show who else is named', async () => {
    // Only a role with the Legal page can be named.
    docs.set('legal_settings/main', { ...docs.get('legal_settings/main')!, viewRoles: ['executive', 'accounts'] })
    const id = await create('adm@x.com', { restricted: true })
    await add(id, store(id))
    await grant(id, [' ACC@x.com '])
    expect((await call(legalFileUrl, 'acc@x.com', { docId: id })).url).toContain(id)
    const [shown] = (await call(legalList, 'acc@x.com')).docs
    expect(shown).not.toHaveProperty('allowed')
    expect(JSON.stringify(shown)).not.toContain('legal/')
    expect(await outcome(call(legalArchive, 'acc@x.com', { docId: id, rev: 2 }))).toMatchObject({ code: 'permission-denied' })
  })
})

describe('grants', () => {
  it('are changed by admin only, with one answer for real and missing ids', async () => {
    const id = await create('mgr@x.com', { restricted: true })
    for (const docId of [id, 'nope']) for (const email of ['mgr@x.com', 'mgr2@x.com', 'exe@x.com']) {
      expect(await outcome(call(legalAccessSet, email, { docId, restricted: false, allowed: [email] }))).toEqual({ code: 'permission-denied', message: 'Admins only' })
    }
    expect(doc(id)).toMatchObject({ restricted: true, allowed: ['mgr@x.com'] })
  })

  it('cannot be changed through an ordinary save', async () => {
    const id = await create('mgr@x.com', { restricted: true })
    await call(legalSave, 'mgr@x.com', { ...base, docId: id, rev: 1, restricted: false, allowed: ['exe@x.com'], archived: true, versions: [], createdBy: 'x' })
    expect(doc(id)).toMatchObject({ restricted: true, allowed: ['mgr@x.com'], archived: false, createdBy: 'mgr@x.com' })
    const open = await create('mgr@x.com', { allowed: ['acc@x.com'] })
    expect(doc(open).allowed).toEqual([])
  })

  it('logs each change once and nothing when nothing changed', async () => {
    // Only a role with the Legal page can be named.
    docs.set('legal_settings/main', { ...docs.get('legal_settings/main')!, viewRoles: ['executive', 'accounts'] })
    const id = await create('adm@x.com')
    await grant(id, ['acc@x.com', 'ACC@x.com', 'exe@x.com'])
    await grant(id, ['acc@x.com', 'exe@x.com'])
    await grant(id, ['exe@x.com'], false)
    expect(logged()).toEqual(['restrict:', 'grant:acc@x.com', 'grant:exe@x.com', 'unrestrict:', 'remove:acc@x.com'])
  })

  it('refuses odd addresses, people who left and too long a list, and changes nothing', async () => {
    const id = await create('adm@x.com', { restricted: true })
    docs.set('hr_employees/e1', { email: 'ACC@x.com', status: 'exited' })
    for (const allowed of [['acc@x.com'], ['../adm@x.com'], ['a/b'], ['stranger@x.com'], Array.from({ length: 101 }, () => 'exe@x.com'), 'exe@x.com']) {
      expect(await outcome(grant(id, allowed as string[]))).toMatchObject({ code: 'invalid-argument' })
    }
    expect(doc(id)).toMatchObject({ allowed: [], rev: 1 })
  })
})

describe('callers', () => {
  it.each(Object.entries(ALL))('%s refuses signed-out, unverified, portal, desk and departed callers', async (_, fn) => {
    const id = await create('adm@x.com')
    docs.set('allowlist/desk@x.com', { role: 'gre-desk' })
    const data = { ...base, docId: id }
    expect(await outcome(raw(fn, { data }))).toMatchObject({ code: 'unauthenticated' })
    expect(await outcome(raw(fn, { auth: { token: { email: 'adm@x.com', email_verified: false } }, data }))).toMatchObject({ code: 'unauthenticated' })
    for (const claim of ['portalCustomerId', 'portalPartnerId']) expect(await outcome(raw(fn, { auth: { token: { email: 'adm@x.com', email_verified: true, [claim]: 'p' } }, data }))).toMatchObject({ code: 'permission-denied' })
    expect(await outcome(call(fn, 'desk@x.com', data))).toMatchObject({ code: 'permission-denied' })
    docs.set('hr_employees/e1', { email: 'adm@x.com', status: 'exited' })
    expect(await outcome(call(fn, 'adm@x.com', data))).toMatchObject({ code: 'permission-denied' })
  })

  it('opens the register to admin alone while there are no settings', async () => {
    docs.delete('legal_settings/main')
    expect((await call(legalList, 'adm@x.com', null)).canManage).toBe(true)
    for (const email of ['mgr@x.com', 'exe@x.com']) {
      expect(await outcome(call(legalList, email))).toMatchObject({ code: 'permission-denied' })
      expect(await outcome(call(legalSave, email, base))).toMatchObject({ code: 'permission-denied' })
    }
  })

  it('refuses a deactivated person who still holds a grant', async () => {
    const id = await create('adm@x.com', { restricted: true })
    await add(id, store(id))
    await grant(id, ['exe@x.com'])
    docs.set('shared_documents/access', { doc: { removed: ['exe@x.com'] } })
    expect(await outcome(call(legalFileUrl, 'exe@x.com', { docId: id }))).toMatchObject({ code: 'permission-denied' })
    expect(logged()).not.toContain('open:')
  })
})

describe('versions', () => {
  it('are kept when a save runs at the same time as an upload', async () => {
    const id = await create('mgr@x.com')
    await Promise.all([add(id, store(id)), call(legalSave, 'mgr@x.com', { ...base, title: 'New title', docId: id, rev: 1 })])
    expect(doc(id).title).toBe('New title')
    expect(doc(id).versions).toHaveLength(1)
  })

  it('register one file once when it is sent twice at the same moment', async () => {
    const id = await create('mgr@x.com')
    const path = store(id)
    expect((await Promise.all([add(id, path), add(id, path)])).map(row => row.version)).toEqual([1, 1])
    expect(doc(id).versions).toHaveLength(1)
  })

  it('stop at the limit without dropping one', async () => {
    const id = await create('adm@x.com')
    const versions = Array.from({ length: MAX_VERSIONS - 1 }, (_, n) => ({ n: n + 1, path: `p${n}` }))
    docs.set(`legal_docs/${id}`, { ...doc(id), versions })
    expect((await add(id, store(id, 1))).version).toBe(MAX_VERSIONS)
    expect(await outcome(add(id, store(id, 2)))).toMatchObject({ code: 'failed-precondition' })
    expect(doc(id).versions.slice(0, -1)).toEqual(versions)
  })

  it('are not added to an archived document', async () => {
    const id = await create('adm@x.com')
    await call(legalArchive, 'adm@x.com', { docId: id, rev: 1 })
    expect(await outcome(add(id, store(id)))).toMatchObject({ code: 'failed-precondition' })
    expect(await outcome(call(legalUploadUrl, 'adm@x.com', { docId: id, type: 'application/pdf', size: 5 }))).toMatchObject({ code: 'failed-precondition' })
  })

  it('open by exact number only', async () => {
    const id = await create('adm@x.com')
    await add(id, store(id, 1))
    await add(id, store(id, 2))
    expect((await call(legalFileUrl, 'adm@x.com', { docId: id })).url).toContain(uuid(2))
    expect((await call(legalFileUrl, 'adm@x.com', { docId: id, version: 1 })).url).toContain(uuid(1))
    for (const version of [0, 3, -1, '1', null]) expect(await outcome(call(legalFileUrl, 'adm@x.com', { docId: id, version }))).toMatchObject({ code: 'not-found' })
  })
})

describe('stored files', () => {
  it('may be uploaded once per link, within the size asked for', async () => {
    const id = await create('adm@x.com')
    const ask = (size: unknown, type = 'application/pdf') => outcome(call(legalUploadUrl, 'adm@x.com', { docId: id, name: '../../x.pdf', type, size }))
    expect(await ask(MAX_FILE_BYTES)).toHaveProperty('value')
    expect(signed[0]).toMatchObject({ action: 'write', contentType: 'application/pdf', extensionHeaders: { 'x-goog-if-generation-match': '0', 'x-goog-content-length-range': `0,${MAX_FILE_BYTES}` } })
    expect(signed[0].path).toMatch(new RegExp(`^legal/${id}/[0-9a-f-]{36}\\.pdf$`))
    for (const size of [MAX_FILE_BYTES + 1, 0, -1, 1.5, 'x', undefined]) expect(await ask(size)).toMatchObject({ code: 'invalid-argument' })
    for (const type of ['text/html', 'constructor', '__proto__', '']) expect(await ask(5, type)).toMatchObject({ code: 'invalid-argument' })
  })

  it.each(Object.entries(FILE_TYPES))('of type %s need their own first bytes and extension', async (contentType, { ext, magic }) => {
    const id = await create('adm@x.com')
    expect((await add(id, store(id, 1, { contentType, bytes: [...magic, 1] }, ext))).version).toBe(1)
    const wrong = [store(id, 2, { contentType, bytes: [...magic.slice(0, -1), 0] }, ext), store(id, 3, { contentType, bytes: magic.slice(0, -1) }, ext), store(id, 4, { contentType, bytes: magic }, '.exe'), store(id, 5, { contentType: 'text/html', bytes: magic }, ext)]
    for (const path of wrong) expect(await outcome(add(id, path))).toMatchObject({ code: 'invalid-argument' })
    expect(doc(id).versions).toHaveLength(1)
  })

  it('are refused when stored empty, too large or with no size or type', async () => {
    const id = await create('adm@x.com')
    for (const file of [{ size: '0' }, { size: String(MAX_FILE_BYTES + 1) }, { size: 'x' }, { contentType: undefined }, { contentType: 'constructor' }]) {
      expect(await outcome(add(id, store(id, 1, file)))).toMatchObject({ code: 'invalid-argument' })
    }
    expect((await add(id, store(id, 1, { size: String(MAX_FILE_BYTES) }))).version).toBe(1)
  })

  it('must sit in this document\'s own folder', async () => {
    const [id, other] = [await create('adm@x.com'), await create('adm@x.com')]
    const foreign = store(other)
    for (const path of [foreign, `legal/${id}/../${other}/${uuid(1)}.pdf`, `legal/${id}/${uuid(1)}.pdf/../x`, `/legal/${id}/${uuid(1)}.pdf`, `legal/${id}\\${uuid(1)}.pdf`, `legal/${id}/`, '', null, {}]) {
      files.set(String(path), { contentType: 'application/pdf', bytes: PDF })
      expect(await outcome(add(id, path as string))).toMatchObject({ code: 'invalid-argument' })
    }
  })

  it('refuses slashes and empty ids', async () => {
    for (const fn of Object.values(BY_ID)) for (const docId of ['a/b', '../legal_settings/main', '/', { a: 1 }]) {
      expect(await outcome(call(fn, 'adm@x.com', { ...base, docId }))).toMatchObject({ code: 'invalid-argument' })
    }
  })

  it('cannot break the download header with their name', async () => {
    const id = await create('adm@x.com')
    await add(id, store(id), 'adm@x.com', '../a"\r\nX-Evil: 1;\u0905.pdf')
    await call(legalFileUrl, 'adm@x.com', { docId: id })
    expect(signed.at(-1)).toMatchObject({ action: 'read' })
    expect(signed.at(-1)!.responseDisposition).toMatch(/^attachment; filename\*=UTF-8''[\w%.!~*'()-]+$/)
  })

  it('open when a long name is cut in the middle of an emoji', async () => {
    const id = await create('adm@x.com')
    await add(id, store(id), 'adm@x.com', `${'a'.repeat(199)}\u{1F600}.pdf`)
    expect(await outcome(call(legalFileUrl, 'adm@x.com', { docId: id }))).toMatchObject({ value: { minutes: 5 } })
  })
})
