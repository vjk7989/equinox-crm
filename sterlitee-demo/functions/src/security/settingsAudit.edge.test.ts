import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeDb } from './fakeDb.testutil'
import { settingsAudit } from './settingsAudit'
import { AUDITED_DOCS, MAX_ROWS, MAX_VALUE_BYTES, settingsChanges } from './settingsAuditLib'

let db = fakeDb()
const getUser = vi.fn(async (_uid: string): Promise<{ email?: string }> => ({ email: 'Boss@x.com' }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db }))
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ getUser }) }))

const snapshot = (doc: unknown) => ({ data: () => (doc === undefined ? undefined : { doc }) })
const fire = (before: unknown, after: unknown, extra: object = {}) =>
  (settingsAudit as unknown as { run: (value: object) => Promise<void> }).run({
    id: 'evt1', time: '2026-12-22T10:00:00.000Z', authType: 'unknown', authId: 'uid1', params: { id: 'crm_settings' }, data: { before: snapshot(before), after: snapshot(after) }, ...extra,
  })
const audit = () => db.list('settings_audit')
const logged = (before: unknown, after: unknown) => JSON.stringify(settingsChanges(before, after))

beforeEach(() => {
  db = fakeDb()
  getUser.mockReset().mockResolvedValue({ email: 'Boss@x.com' })
})

describe('secrets never reach the audit', () => {
  it.each(['Password', 'db_password', 'PASSWD', 'passcode', 'smtpPwd', 'pass', 'client_secret', 'refreshToken', 'verify_token', 'api-key', 'API_KEY', 'accessKeyId', 'privateKey', 'credentials', 'Authorization', 'otp', 'loginOtp'])('key %s', key => {
    expect(logged({}, { [key]: 'LEAK' })).not.toContain('LEAK')
    expect(logged({ [key]: 'LEAK' }, {})).not.toContain('LEAK')
    expect(logged({}, { list: [[{ [key]: { deep: ['LEAK'] } }]] })).not.toContain('LEAK')
    expect(logged({ list: [{ id: 'a', [key]: 'LEAK1' }] }, { list: [{ id: 'a', [key]: 'LEAK2' }] })).not.toContain('LEAK')
  })

  // webhookKey is the name the MCUBE integration already uses.
  it.each(['webhookKey', 'authKey', 'signingKey', 'encryptionKey', 'bearer', 'jwt'])('key %s', key => {
    expect(logged({}, { [key]: 'LEAK' })).not.toContain('LEAK')
  })

  it.each([
    ['link parameter', 'https://x.test/h?a=1&access_token=LEAK'],
    ['upper-case parameter', 'https://x.test/h?API_KEY=LEAK'],
    ['client_secret parameter', 'https://x.test/h?client_secret=LEAK'],
    ['refresh_token parameter', 'https://x.test/h?refresh_token=LEAK'],
    ['fragment', 'https://x.test/cb#access_token=LEAK'],
    ['user and password in a link', 'https://user:LEAK@x.test/h'],
    ['JSON string', '{"access_token":"LEAK"}'],
    ['JSON string with spaces', '{ "password" : "LEAK" }'],
    ['Bearer header', 'Bearer LEAK'],
  ])('string value: %s', (_name, value) => {
    expect(logged({}, { note: value })).not.toContain('LEAK')
  })

  it('name and value pairs', () => {
    expect(logged({}, { headers: [{ name: 'Authorization', value: 'LEAK' }] })).not.toContain('LEAK')
  })

  it('a secret moved to an innocent key', () => {
    expect(logged({ apiToken: 'LEAK-123456' }, { integration: 'LEAK-123456' })).not.toContain('LEAK')
  })

  it('redacts before cutting at 2 KB', () => {
    expect(logged({}, { note: `${'a'.repeat(MAX_VALUE_BYTES - 30)}?token=LEAK` })).not.toContain('LEAK')
  })
})

describe('paths and rows', () => {
  it.each(AUDITED_DOCS)('audits %s', async id => {
    await fire({ a: 1 }, { a: 2 }, { params: { id } })
    expect(audit()).toMatchObject([{ doc: id, path: 'a' }])
  })

  it('logs creation and deletion of a document', async () => {
    await fire(undefined, { a: 1 }, { id: 'create' })
    await fire({ a: 1 }, undefined, { id: 'delete' })
    expect(audit()).toMatchObject([{ path: 'a', before: null, after: '1' }, { path: 'a', before: '1', after: null }])
  })

  it('tells null, missing and empty apart', () => {
    expect(settingsChanges({ a: null, b: [] }, { b: {} })).toEqual([{ path: 'a', before: 'null', after: null }, { path: 'b', before: '[]', after: '{}' }])
    expect(settingsChanges(null, undefined)).toEqual([])
  })

  it('ignores key order', () => {
    expect(settingsChanges({ a: { x: 1, y: 2 } }, { a: { y: 2, x: 1 } })).toEqual([])
  })

  // Every shared document is saved with a fresh doc.updatedAt (toRemote in src/crm/crmSettings.ts, src/auth/documents.ts).
  it('does not log the save time as a change', () => {
    expect(settingsChanges({ updatedAt: 1, a: 1 }, { updatedAt: 2, a: 2 })).toEqual([{ path: 'a', before: '1', after: '2' }])
  })

  it('shows the real order when rows with numeric ids move', () => {
    expect(settingsChanges({ l: [{ id: '1' }, { id: '2' }] }, { l: [{ id: '2' }, { id: '1' }] })).toEqual([{ path: 'l', before: '["1","2"]', after: '["2","1"]' }])
  })

  // access.users rows have an email and no id (src/auth/directory.ts StoredUser).
  it('logs one role change without the whole staff list', () => {
    const users = Array.from({ length: 100 }, (_, i) => ({ name: `Person ${i}`, email: `p${i}@x.com`, roleId: 'executive', status: 'Active' }))
    const changed = users.map((user, i) => (i === 90 ? { ...user, roleId: 'manager' } : user))
    const changes = settingsChanges({ users }, { users: changed })
    expect(JSON.stringify(changes)).not.toContain('p1@x.com')
    expect(changes.some(change => change.before?.includes('executive') && change.after?.includes('manager'))).toBe(true)
  })

  it('writes at most 100 rows, and the capped row only above that', async () => {
    const keys = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, i]))
    await fire({}, keys(MAX_ROWS))
    expect(audit()).toHaveLength(MAX_ROWS)
    expect(audit().some(row => row.path === '(capped)')).toBe(false)
    db = fakeDb()
    await fire({}, keys(MAX_ROWS + 1))
    expect(audit()).toHaveLength(MAX_ROWS + 1)
    expect(audit().at(-1)).toMatchObject({ path: '(capped)', skipped: 1 })
  })

  it('keeps a value of exactly 2 KB and cuts one byte more', () => {
    const at = (size: number) => settingsChanges({}, { v: 'a'.repeat(size - 2) })[0].after!
    expect(at(MAX_VALUE_BYTES)).toMatch(/"$/)
    expect(at(MAX_VALUE_BYTES + 1)).not.toMatch(/"$/)
    expect(Buffer.byteLength(at(MAX_VALUE_BYTES + 1))).toBe(MAX_VALUE_BYTES)
  })

  it('handles a settings document near 1 MB', async () => {
    const big = (n: number) => ({ rows: Array.from({ length: 5000 }, (_, i) => ({ id: `r${i}`, text: 'x'.repeat(150), n })) })
    await fire(big(1), big(2))
    expect(audit()).toHaveLength(MAX_ROWS + 1)
    expect(audit().at(-1)).toMatchObject({ skipped: 4900 })
  })
})

describe('actor and delivery', () => {
  it('never uses a client field for the actor', async () => {
    await fire({ updatedBy: 'a' }, { updatedBy: 'forged@x.com', by: 'forged@x.com' })
    expect(audit().map(row => row.by)).toEqual(['boss@x.com', 'boss@x.com'])
  })

  it.each([
    ['console user email', { authId: 'Dev@X.com' }, 'dev@x.com'],
    ['no id', { authType: 'unauthenticated', authId: undefined }, 'unauthenticated'],
    ['system', { authType: 'system', authId: undefined }, 'system'],
  ])('actor: %s', async (_name, extra, by) => {
    await fire({ a: 1 }, { a: 2 }, extra)
    expect(audit()[0].by).toBe(by)
  })

  it('keeps the uid when the account is gone or has no email', async () => {
    getUser.mockRejectedValueOnce(new Error('gone')).mockResolvedValueOnce({})
    await fire({ a: 1 }, { a: 2 }, { id: 'e1' })
    await fire({ a: 1 }, { a: 2 }, { id: 'e2' })
    expect(audit().map(row => row.by)).toEqual(['uid1', 'uid1'])
  })

  it('keeps slashes in an event id out of the path, and separates events', async () => {
    await fire({ a: 1 }, { a: 2 }, { id: 'x/../y' })
    await fire({ a: 1 }, { a: 2 }, { id: 'z' })
    expect([...db.rows.keys()]).toEqual(['settings_audit/x_.._y-0', 'settings_audit/z-0'])
  })

  it('fails loudly when the audit cannot be written', async () => {
    const plain = db.batch
    db.batch = () => ({ ...plain(), commit: async () => { throw new Error('down') } })
    await expect(fire({ a: 1 }, { a: 2 })).rejects.toThrow('down')
  })
})
