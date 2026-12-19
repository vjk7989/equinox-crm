import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, any>

// In-memory Firestore. update() follows the real SDK: a dotted string key is a nested field path.
const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const writes: { op: string; path: string; data: Data }[] = []
  let autoId = 0
  const gate: { beforeUpdate: null | (() => Promise<void>) } = { beforeUpdate: null }
  const applyUpdate = (path: string, data: Data) => {
    const current = docs.get(path)
    if (!current) throw new Error('NOT_FOUND')
    const next = structuredClone(current)
    for (const [key, value] of Object.entries(data)) {
      const parts = key.split('.')
      let node = next
      for (const part of parts.slice(0, -1)) node = node[part] = node[part] && typeof node[part] === 'object' && !Array.isArray(node[part]) ? node[part] : {}
      node[parts[parts.length - 1]] = structuredClone(value)
    }
    docs.set(path, next)
    writes.push({ op: 'update', path, data })
  }
  const snapshot = (path: string) => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const ref = (path: string) => ({
    path,
    id: path.split('/').pop()!,
    get: async () => snapshot(path),
    set: async (data: Data) => { docs.set(path, structuredClone(data)); writes.push({ op: 'set', path, data }) },
    update: async (data: Data) => { if (gate.beforeUpdate) await gate.beforeUpdate(); applyUpdate(path, data) },
  })
  const db = {
    doc: (path: string) => ref(path),
    collection: (name: string) => ({ doc: (id?: string) => ref(`${name}/${id ?? 'AutoId' + String(++autoId).padStart(14, '0')}`) }),
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
      const pending: (() => void)[] = []
      const tx = { get: async (target: { path: string }) => snapshot(target.path), update: (target: { path: string }, data: Data) => { pending.push(() => applyUpdate(target.path, data)) } }
      const result = await work(tx)
      pending.forEach(apply => apply())
      return result
    },
  }
  const signed: { path: string; options: Data }[] = []
  return { docs, writes, db, gate, signed, reset: () => { docs.clear(); writes.length = 0; signed.length = 0; autoId = 0; gate.beforeUpdate = null } }
})

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({ bucket: () => ({ file: (path: string) => ({ getSignedUrl: async (options: Data) => { fake.signed.push({ path, options }); return [`https://signed.example/${path}`] } }) }) }),
}))
vi.mock('firebase-functions/v2/https', () => ({ onRequest: (handler: unknown) => handler }))
// The bundled bank is copied into lib/ at build; under test, point the fallback read at the source file.
vi.mock('node:fs', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs')>()
  const bundled = new URL('../../questionnaire/questions.json', import.meta.url)
  const readFileSync = ((path: unknown, ...rest: unknown[]) =>
    String(path).endsWith('questions.json') && !real.existsSync(path as string) ? (real.readFileSync as Function)(bundled, ...rest) : (real.readFileSync as Function)(path, ...rest)) as typeof real.readFileSync
  return { ...real, default: { ...real, readFileSync }, readFileSync }
})
vi.mock('node:crypto', async importOriginal => {
  const real = await importOriginal<typeof import('node:crypto')>()
  return { ...real, default: real, timingSafeEqual: vi.fn(real.timingSafeEqual) }
})

import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { missingRequired, type Bank } from './qLib'
import { qConfig, qLoad, qSave, qSubmit, qUploadUrl } from './questionnaire'

type Reply = { statusCode: number; body: any; headers: Record<string, string> }
type Handler = (req: unknown, res: unknown) => Promise<void>
let ipCounter = 0
const call = async (fn: unknown, body?: unknown, options: { method?: string; headers?: Record<string, string>; ip?: string } = {}): Promise<Reply> => {
  const reply: Reply = { statusCode: 0, body: undefined, headers: {} }
  const res = {
    status: (code: number) => { reply.statusCode = code; return res },
    json: (payload: unknown) => { reply.body = payload; return res },
    send: (payload: unknown) => { reply.body = payload; return res },
    set: (key: string, value: string) => { reply.headers[key.toLowerCase()] = value; return res },
  }
  ipCounter += 1
  const headers = Object.fromEntries(Object.entries(options.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]))
  const req = { method: options.method ?? (fn === qConfig ? 'GET' : 'POST'), body, ip: options.ip ?? `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`, get: (name: string) => headers[name.toLowerCase()] }
  await (fn as Handler)(req, res)
  return reply
}

const BANK: Bank = {
  version: 1, title: 'Test bank', modules: [
    { id: 'sales', title: 'Sales team', sections: [{ id: 's', title: 'S', questions: [
      { id: 'sales.name', text: 'Name', type: 'text', required: true },
      { id: 'sales.sources', text: 'Sources', type: 'multi', options: ['Web', 'Walk-in'], other: true, upload: true },
      { id: 'sales.contacts', text: 'Contacts', type: 'table', columns: ['Name', 'Phone'], required: true },
      { id: 'salesdocs', text: 'Docs (id without a dot)', type: 'text', upload: true },
      { id: 'sales.notes', text: 'Notes', type: 'longtext' },
    ] }] },
    { id: 'hr', title: 'HR', sections: [{ id: 'h', title: 'H', questions: [{ id: 'hr.size', text: 'Size', type: 'number', upload: true }] }] },
  ],
}
const REAL = JSON.parse(readFileSync(new URL('../../questionnaire/questions.json', import.meta.url), 'utf8')) as Bank
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const doc = (id: string) => fake.docs.get(`questionnaire_responses/${id}`)!
const notifications = () => fake.writes.filter(write => write.path.startsWith('notifications/'))
const create = async (answers: Data = { 'sales.name': 'A' }) => {
  const reply = await call(qSave, { moduleId: 'sales', respondent: { name: 'Asha' }, answers })
  expect(reply.statusCode).toBe(200)
  return { id: reply.body.id as string, editKey: reply.body.editKey as string }
}
const upload = (auth: { id: string; editKey: string }, extra: Data = {}) => call(qUploadUrl, { ...auth, questionId: 'salesdocs', name: 'price.pdf', size: 1000, type: 'application/pdf', ...extra })

beforeEach(() => {
  fake.reset()
  fake.docs.set('shared_documents/questionnaire', { doc: BANK })
  vi.mocked(timingSafeEqual).mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { vi.restoreAllMocks() })

describe('edit key', () => {
  it('a new response stores only the SHA-256 of a 64-hex key, never the key', async () => {
    const { id, editKey } = await create()
    expect(editKey).toMatch(/^[0-9a-f]{64}$/)
    expect(doc(id).editKeyHash).toBe(sha(editKey))
    expect(JSON.stringify(doc(id))).not.toContain(editKey)
  })
  it('qload with the right key returns the response without the hash', async () => {
    const auth = await create()
    const reply = await call(qLoad, auth)
    expect(reply.statusCode).toBe(200)
    expect(reply.body).toMatchObject({ ok: true, id: auth.id, moduleId: 'sales', answers: { 'sales.name': 'A' }, locked: false })
    expect(JSON.stringify(reply.body)).not.toContain(sha(auth.editKey))
  })
  it('a wrong key is refused with 403 and compared in constant time', async () => {
    const auth = await create()
    const reply = await call(qLoad, { id: auth.id, editKey: 'f'.repeat(64) })
    expect(reply.statusCode).toBe(403)
    expect(timingSafeEqual).toHaveBeenCalled()
  })
  it('a missing, empty or non-string key is refused before any read', async () => {
    const { id } = await create()
    for (const editKey of [undefined, '', 12345, ['k'], null]) expect((await call(qLoad, { id, editKey })).statusCode, String(editKey)).toBe(400)
  })
  it("another response's key is refused for load, save, upload and submit", async () => {
    const one = await create()
    const two = await create()
    const crossed = { id: one.id, editKey: two.editKey }
    expect((await call(qLoad, crossed)).statusCode).toBe(403)
    expect((await call(qSave, { ...crossed, respondent: { name: 'X' }, answers: {} })).statusCode).toBe(403)
    expect((await upload(crossed)).statusCode).toBe(403)
    expect((await call(qSubmit, crossed)).statusCode).toBe(403)
    expect(doc(one.id).respondent.name).toBe('Asha')
  })
  it('malformed ids are refused and never reach Firestore paths', async () => {
    for (const id of ['../shared_documents/access', 'short', 'a'.repeat(41), 'abc/def12345', 'abcdefghij\n']) expect((await call(qLoad, { id, editKey: 'k' })).statusCode, id).toBe(400)
  })
  it('an id that does not exist is 403, same as a wrong key', async () => {
    expect((await call(qLoad, { id: 'Nope1234567890', editKey: 'k' })).statusCode).toBe(403)
  })
  it('a stored response without editKeyHash is never editable', async () => {
    fake.docs.set('questionnaire_responses/NoHash12345', { moduleId: 'sales', answers: {} })
    expect((await call(qLoad, { id: 'NoHash12345', editKey: '' + 'x' })).statusCode).toBe(403)
  })
})

describe('qsave', () => {
  it('refuses an unknown module and unknown or foreign question ids', async () => {
    expect((await call(qSave, { moduleId: 'nope', respondent: { name: 'A' }, answers: {} })).statusCode).toBe(400)
    expect((await call(qSave, { moduleId: 'sales', respondent: { name: 'A' }, answers: { 'sales.nope': 'x' } })).statusCode).toBe(400)
    expect((await call(qSave, { moduleId: 'sales', respondent: { name: 'A' }, answers: { 'hr.size': 5 } })).statusCode).toBe(400)
    expect([...fake.docs.keys()].filter(path => path.startsWith('questionnaire_responses/'))).toEqual([])
  })
  it('refuses a missing name and an over-long respondent field', async () => {
    expect((await call(qSave, { moduleId: 'sales', respondent: {}, answers: {} })).statusCode).toBe(400)
    expect((await call(qSave, { moduleId: 'sales', respondent: { name: 'A', email: 'x'.repeat(201) }, answers: {} })).statusCode).toBe(400)
  })
  it('refuses a bad shape and does not change the stored answers', async () => {
    const auth = await create()
    const reply = await call(qSave, { ...auth, respondent: { name: 'A' }, answers: { 'sales.contacts': [['only one cell']] } })
    expect(reply.statusCode).toBe(400)
    expect(doc(auth.id).answers).toEqual({ 'sales.name': 'A' })
  })
  it('a new response ignores client-sent files, status and locked', async () => {
    const reply = await call(qSave, { moduleId: 'sales', respondent: { name: 'A' }, answers: {}, files: { salesdocs: [{ path: 'questionnaire/X/salesdocs/evil.pdf', name: 'e', size: 1, type: '' }] }, status: 'submitted', locked: true })
    expect(doc(reply.body.id)).toMatchObject({ files: {}, status: 'draft', locked: false })
  })
  it('an update cannot switch module; answers are checked against the stored module', async () => {
    const auth = await create()
    expect((await call(qSave, { ...auth, moduleId: 'hr', respondent: { name: 'A' }, answers: { 'hr.size': 5 } })).statusCode).toBe(400)
    expect((await call(qSave, { ...auth, moduleId: 'hr', respondent: { name: 'A' }, answers: { 'sales.name': 'B' } })).statusCode).toBe(200)
    expect(doc(auth.id).moduleId).toBe('sales')
  })
  it('an update cannot invent, move or alter file entries; it can only drop them', async () => {
    const auth = await create()
    const real = { path: `questionnaire/${auth.id}/salesdocs/u1-a.pdf`, name: 'a.pdf', size: 10, type: 'application/pdf' }
    fake.docs.set(`questionnaire_responses/${auth.id}`, { ...doc(auth.id), files: { salesdocs: [real] } })
    const forged = { path: 'questionnaire/OTHER1234567/salesdocs/x.pdf', name: 'x', size: 1, type: '' }
    await call(qSave, { ...auth, respondent: { name: 'A' }, answers: {}, files: { salesdocs: [{ ...real, name: 'renamed.exe', size: 999 }, forged], 'sales.sources': [forged] } })
    expect(doc(auth.id).files).toEqual({ salesdocs: [real] })
    await call(qSave, { ...auth, respondent: { name: 'A' }, answers: {} })
    expect(doc(auth.id).files).toEqual({ salesdocs: [real] })
    await call(qSave, { ...auth, respondent: { name: 'A' }, answers: {}, files: { salesdocs: [] } })
    expect(doc(auth.id).files).toEqual({ salesdocs: [] })
  })
  it('empty answers are dropped, not stored', async () => {
    const auth = await create()
    await call(qSave, { ...auth, respondent: { name: 'A' }, answers: { 'sales.name': 'B', 'sales.notes': '', 'sales.sources': [], 'sales.contacts': null } })
    expect(doc(auth.id).answers).toEqual({ 'sales.name': 'B' })
  })
  it('a save that races an upload keeps the uploaded file entry', async () => {
    const auth = await create()
    let release!: () => void
    const paused = new Promise<void>(resolve => { release = resolve })
    let reachedUpdate!: () => void
    const atUpdate = new Promise<void>(resolve => { reachedUpdate = resolve })
    fake.gate.beforeUpdate = async () => { fake.gate.beforeUpdate = null; reachedUpdate(); await paused }
    const saving = call(qSave, { ...auth, respondent: { name: 'A' }, answers: { 'sales.name': 'B' } })
    await atUpdate
    expect((await upload(auth)).statusCode).toBe(200)
    release()
    await saving
    expect(doc(auth.id).files.salesdocs).toHaveLength(1)
  })
  it('a submitted response cannot be saved back into a state with required answers missing', async () => {
    const auth = await create({ 'sales.name': 'A', 'sales.contacts': [['Ravi', '98']] })
    expect((await call(qSubmit, auth)).statusCode).toBe(200)
    await call(qSave, { ...auth, respondent: { name: 'A' }, answers: { 'sales.name': 'A' } })
    const stored = doc(auth.id)
    expect(stored.status !== 'submitted' || missingRequired(BANK, 'sales', stored.answers).length === 0).toBe(true)
  })
})

describe('guard: CORS, method, body size, rate', () => {
  it('OPTIONS is a 204 preflight with CORS * and does not count as a call', async () => {
    const reply = await call(qSave, undefined, { method: 'OPTIONS' })
    expect(reply.statusCode).toBe(204)
    expect(reply.headers['access-control-allow-origin']).toBe('*')
    expect(reply.headers['access-control-allow-headers']).toBe('Content-Type')
  })
  it('wrong methods get 405', async () => {
    expect((await call(qSave, {}, { method: 'GET' })).statusCode).toBe(405)
    expect((await call(qConfig, {}, { method: 'POST' })).statusCode).toBe(405)
    expect((await call(qSubmit, {}, { method: 'PUT' })).statusCode).toBe(405)
  })
  it('a body over 1 MB is 413 by header or by size; exactly 1 MB by header passes the guard', async () => {
    for (const fn of [qLoad, qSave, qUploadUrl, qSubmit]) {
      expect((await call(fn, {}, { headers: { 'content-length': String(1024 * 1024 + 1) } })).statusCode).toBe(413)
    }
    expect((await call(qSave, { moduleId: 'sales', respondent: { name: 'A' }, answers: { 'sales.notes': 'x'.repeat(1024 * 1024) } })).statusCode).toBe(413)
    expect((await call(qLoad, {}, { headers: { 'content-length': String(1024 * 1024) } })).statusCode).toBe(400)
  })
  it('the 61st request in a minute from one IP gets 429, other IPs are unaffected', async () => {
    for (let i = 0; i < 60; i += 1) expect((await call(qConfig, undefined, { ip: '198.51.100.1' })).statusCode).toBe(200)
    expect((await call(qConfig, undefined, { ip: '198.51.100.1' })).statusCode).toBe(429)
    expect((await call(qConfig, undefined, { ip: '198.51.100.2' })).statusCode).toBe(200)
  })
  it('a client cannot dodge the limit by sending its own X-Forwarded-For first entry', async () => {
    const codes: number[] = []
    for (let i = 0; i < 61; i += 1) codes.push((await call(qConfig, undefined, { ip: '169.254.1.1', headers: { 'x-forwarded-for': `1.2.3.${i}, 203.0.113.9` } })).statusCode)
    expect(codes[60]).toBe(429)
  })
})

describe('locked', () => {
  it('save, upload and submit get 423 but qload still works', async () => {
    const auth = await create({ 'sales.name': 'A', 'sales.contacts': [['a', 'b']] })
    fake.docs.set(`questionnaire_responses/${auth.id}`, { ...doc(auth.id), locked: true })
    expect((await call(qSave, { ...auth, respondent: { name: 'B' }, answers: {} })).statusCode).toBe(423)
    expect((await upload(auth)).statusCode).toBe(423)
    expect((await call(qSubmit, auth)).statusCode).toBe(423)
    const loaded = await call(qLoad, auth)
    expect(loaded.statusCode).toBe(200)
    expect(loaded.body).toMatchObject({ locked: true, respondent: { name: 'Asha' } })
    expect(doc(auth.id).status).toBe('draft')
    expect(notifications()).toHaveLength(0)
  })
  it('a wrong key on a locked response is 403, not 423', async () => {
    const auth = await create()
    fake.docs.set(`questionnaire_responses/${auth.id}`, { ...doc(auth.id), locked: true })
    expect((await call(qSubmit, { id: auth.id, editKey: 'nope' })).statusCode).toBe(403)
  })
})

describe('quploadurl', () => {
  it('grants a signed write URL under questionnaire/{id}/{qid}/ and records the entry', async () => {
    const auth = await create()
    const reply = await upload(auth)
    expect(reply.statusCode).toBe(200)
    expect(reply.body.file.path).toMatch(new RegExp(`^questionnaire/${auth.id}/salesdocs/[0-9a-f-]{36}-price\\.pdf$`))
    expect(fake.signed[0]).toMatchObject({ path: reply.body.file.path, options: { action: 'write', contentType: 'application/pdf' } })
    expect(doc(auth.id).files.salesdocs).toEqual([reply.body.file])
  })
  it('an empty or generic type signs as application/octet-stream', async () => {
    const auth = await create()
    expect((await upload(auth, { name: 'a.csv', type: '' })).body.contentType).toBe('application/octet-stream')
    expect((await upload(auth, { name: 'a.csv', type: 'application/octet-stream' })).statusCode).toBe(200)
  })
  it('refuses bad extensions, mismatched MIME and bad sizes without recording anything', async () => {
    const auth = await create()
    const bads: Data[] = [
      { name: 'a.exe', type: 'application/octet-stream' }, { name: 'a.pdf.exe' }, { name: 'a.svg', type: 'image/svg+xml' }, { name: 'a.pdf', type: 'text/html' },
      { size: 0 }, { size: -5 }, { size: 25 * 1024 * 1024 + 1 }, { size: 'abc' }, { size: undefined }, { name: undefined }, { name: 42 },
    ]
    for (const extra of bads) expect((await upload(auth, extra)).statusCode, JSON.stringify(extra)).toBe(400)
    expect((await upload(auth, { size: 25 * 1024 * 1024 })).statusCode).toBe(200)
    expect(doc(auth.id).files.salesdocs).toHaveLength(1)
  })
  it('refuses questions without upload, from another module, unknown or path-like', async () => {
    const auth = await create()
    for (const questionId of ['sales.name', 'hr.size', 'sales.nope', '../hr.size', 'salesdocs/../../x', undefined]) expect((await upload(auth, { questionId })).statusCode, String(questionId)).toBe(400)
    expect(fake.signed).toHaveLength(0)
  })
  it('sanitises hostile file names; the path always has exactly four safe segments', async () => {
    const auth = await create()
    const names = ['../../etc/passwd.pdf', '..\\..\\Windows\\evil.pdf', 'C:\\Users\\me\\Price List.xlsx', 'प्रस्ताव.pdf', 'Ｐｒｉｃｅ.pdf', 'na\u0000me.pdf', 'a'.repeat(5000) + '.pdf', '.pdf']
    for (const name of names) {
      const type = name.endsWith('xlsx') ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf'
      fake.docs.set(`questionnaire_responses/${auth.id}`, { ...doc(auth.id), files: {} })
      const reply = await upload(auth, { name, type })
      expect(reply.statusCode, name).toBe(200)
      const segments = reply.body.file.path.split('/')
      expect(segments.slice(0, 3), name).toEqual(['questionnaire', auth.id, 'salesdocs'])
      expect(segments, name).toHaveLength(4)
      expect(segments[3], name).toMatch(/^[0-9a-f-]{36}-[A-Za-z0-9][A-Za-z0-9._-]*$/)
      expect(segments[3].length, name).toBeLessThanOrEqual(37 + 60 + 5)
      expect(reply.body.file.name.length, name).toBeLessThanOrEqual(200)
    }
  })
  it('allows 10 files per question and refuses the 11th', async () => {
    const auth = await create()
    for (let i = 0; i < 10; i += 1) expect((await upload(auth)).statusCode).toBe(200)
    expect((await upload(auth)).statusCode).toBe(400)
    expect(doc(auth.id).files.salesdocs).toHaveLength(10)
  })
  it('a dropped file frees a slot again', async () => {
    const auth = await create()
    for (let i = 0; i < 10; i += 1) await upload(auth)
    await call(qSave, { ...auth, respondent: { name: 'A' }, answers: {}, files: { salesdocs: doc(auth.id).files.salesdocs.slice(1) } })
    expect((await upload(auth)).statusCode).toBe(200)
  })
  it('files for a module-prefixed (dotted) question id are stored under that id and keep accumulating', async () => {
    const auth = await create()
    const first = await upload(auth, { questionId: 'sales.sources' })
    const second = await upload(auth, { questionId: 'sales.sources' })
    expect(first.statusCode).toBe(200)
    expect(second.statusCode).toBe(200)
    expect(doc(auth.id).files['sales.sources']).toEqual([first.body.file, second.body.file])
    const loaded = await call(qLoad, auth)
    expect(Object.keys(loaded.body.files)).toEqual(['sales.sources'])
  })
  it('the 11th file on a dotted question id is refused', async () => {
    const auth = await create()
    for (let i = 0; i < 10; i += 1) await upload(auth, { questionId: 'sales.sources' })
    expect((await upload(auth, { questionId: 'sales.sources' })).statusCode).toBe(400)
  })
  it('the signed URL itself enforces the 25 MB limit (the declared size is client-controlled)', async () => {
    const auth = await create()
    await upload(auth, { size: 1 })
    const headers = (fake.signed[0].options.extensionHeaders ?? {}) as Record<string, string>
    expect(headers['x-goog-content-length-range']).toBeDefined()
  })
})

describe('qsubmit', () => {
  it('fails listing every missing required question', async () => {
    const auth = await create({})
    fake.docs.set(`questionnaire_responses/${auth.id}`, { ...doc(auth.id), answers: {} })
    const reply = await call(qSubmit, auth)
    expect(reply.statusCode).toBe(400)
    expect(reply.body.missing).toEqual(['sales.name', 'sales.contacts'])
    expect(doc(auth.id).status).toBe('draft')
    expect(notifications()).toHaveLength(0)
  })
  it('a required table holding only blank rows is still missing', async () => {
    const auth = await create({ 'sales.name': 'A', 'sales.contacts': [['', '']] })
    const reply = await call(qSubmit, auth)
    expect(reply.statusCode).toBe(400)
    expect(reply.body.missing).toEqual(['sales.contacts'])
  })
  it('submits once and writes exactly one admin notification; re-submits do not notify again', async () => {
    const auth = await create({ 'sales.name': 'A', 'sales.contacts': [['Ravi', '98']] })
    expect((await call(qSubmit, auth)).statusCode).toBe(200)
    expect(doc(auth.id).status).toBe('submitted')
    expect(notifications()).toHaveLength(1)
    expect(notifications()[0]).toMatchObject({ op: 'set', path: `notifications/q-${auth.id}-submitted`, data: { kind: 'questionnaire_submitted', toEmail: 'info@sterlitee.com', read: false } })
    expect(notifications()[0].data.title).toContain('Sales team')
    expect(notifications()[0].data.title).toContain('Asha')
    expect((await call(qSubmit, auth)).statusCode).toBe(200)
    expect((await call(qSubmit, auth)).statusCode).toBe(200)
    expect(notifications()).toHaveLength(1)
  })
  it('two submits racing still produce a single notification document', async () => {
    const auth = await create({ 'sales.name': 'A', 'sales.contacts': [['Ravi', '98']] })
    await Promise.all([call(qSubmit, auth), call(qSubmit, auth)])
    expect(new Set(notifications().map(write => write.path)).size).toBe(1)
    expect([...fake.docs.keys()].filter(path => path.startsWith('notifications/'))).toHaveLength(1)
  })
})

describe('qconfig', () => {
  it('serves the Firestore bank when it is valid, uncached', async () => {
    const reply = await call(qConfig)
    expect(reply.statusCode).toBe(200)
    expect(reply.body.title).toBe('Test bank')
    expect(reply.headers['cache-control']).toBe('no-store')
  })
  it('falls back to the bundled bank when the doc is missing or malformed', async () => {
    for (const stored of [undefined, {}, { doc: null }, { doc: 'x' }, { doc: { modules: 'x' } }, { doc: [] }]) {
      fake.docs.delete('shared_documents/questionnaire')
      if (stored) fake.docs.set('shared_documents/questionnaire', stored)
      const reply = await call(qConfig)
      expect(reply.statusCode, JSON.stringify(stored)).toBe(200)
      expect(reply.body, JSON.stringify(stored)).toEqual(REAL)
    }
  })
  it('falls back when modules exist but are not module objects', async () => {
    for (const modules of [[null], [{ id: 'x' }], [{ id: 'x', sections: 'y' }]]) {
      fake.docs.set('shared_documents/questionnaire', { doc: { version: 1, title: 'Broken', modules } })
      const reply = await call(qConfig)
      expect(reply.body.title, JSON.stringify(modules)).toBe(REAL.title)
    }
  })
  it('save and submit use the same fallback bank as qconfig', async () => {
    fake.docs.delete('shared_documents/questionnaire')
    const mod = REAL.modules[0]
    const reply = await call(qSave, { moduleId: mod.id, respondent: { name: 'A' }, answers: {} })
    expect(reply.statusCode).toBe(200)
    const submitted = await call(qSubmit, { id: reply.body.id, editKey: reply.body.editKey })
    expect(submitted.body.missing ?? []).toEqual(missingRequired(REAL, mod.id, {}))
  })
})
