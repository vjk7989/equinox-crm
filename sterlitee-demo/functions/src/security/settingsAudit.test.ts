import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeDb } from './fakeDb.testutil'
import { MAX_ROWS, MAX_VALUE_BYTES, settingsChanges } from './settingsAuditLib'
import { settingsAudit } from './settingsAudit'

let db = fakeDb()
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db }))
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ getUser: async () => ({ email: 'Boss@x.com' }) }) }))

const event = (before: object | undefined, after: object | undefined, extra: object = {}) => ({
  id: 'evt1', time: '2026-12-22T10:00:00.000Z', authType: 'unknown', authId: 'uid1', params: { id: 'crm_settings' },
  data: { before: { data: () => before && { doc: before, updatedAt: '1' } }, after: { data: () => after && { doc: after, updatedAt: '2' } } },
  ...extra,
})
const fire = (input: object) => (settingsAudit as unknown as { run: (value: object) => Promise<void> }).run(input)

beforeEach(() => { db = fakeDb() })

describe('settingsChanges', () => {
  it('gives one row per changed path, matching list rows by id', () => {
    const changes = settingsChanges({ a: { b: 1, c: 2 }, list: [{ id: 'x', n: 1 }, { id: 'y', n: 1 }] }, { a: { b: 1, c: 3 }, list: [{ id: 'x', n: 2 }, { id: 'y', n: 1 }] })
    expect(changes).toEqual([{ path: 'a.c', before: '2', after: '3' }, { path: 'list[x].n', before: '1', after: '2' }])
    expect(settingsChanges({ l: [{ id: 'x' }, { id: 'y' }] }, { l: [{ id: 'y' }, { id: 'x' }] })).toEqual([{ path: 'l', before: '["x","y"]', after: '["y","x"]' }])
  })

  it('redacts secrets by key name, nested and in links', () => {
    const changes = settingsChanges({}, { meta: { accessToken: 'S1', nested: [{ password: 'S2', clientSecret: 'S3' }] }, apiKey: 'S4', credentials: { user: 'S5' }, hook: 'https://x.test/?token=S6&a=1' })
    const text = JSON.stringify(changes)
    for (const secret of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6']) expect(text).not.toContain(secret)
    expect(text).toContain('a=1')
    expect(settingsChanges({ token: { a: 'S7' } }, { token: { a: 'S8' } })).toEqual([{ path: 'token.a', before: '"[redacted]"', after: '"[redacted]"' }])
  })

  it('cuts long values at 2 KB', () => {
    const [change] = settingsChanges({}, { note: 'é'.repeat(5000) })
    expect(Buffer.byteLength(change.after!)).toBeLessThanOrEqual(MAX_VALUE_BYTES)
  })
})

describe('settingsAudit trigger', () => {
  it('records the actor from the auth context', async () => {
    await fire(event({ by: 'a' }, { by: 'forged@x.com' }))
    expect(db.list('settings_audit')).toEqual([{ doc: 'crm_settings', path: 'by', before: '"a"', after: '"forged@x.com"', by: 'boss@x.com', at: '2026-12-22T10:00:00.000Z' }])
  })

  it('records server writes as system', async () => {
    await fire(event({ a: 1 }, { a: 2 }, { authType: 'service_account', authId: 'crm@p.iam.gserviceaccount.com' }))
    expect(db.list('settings_audit')[0].by).toBe('system')
  })

  it('writes no duplicate on a redelivered event', async () => {
    await fire(event({ a: 1 }, { a: 2 }))
    await fire(event({ a: 1 }, { a: 2 }))
    expect(db.list('settings_audit')).toHaveLength(1)
  })

  it('caps the rows and says so', async () => {
    const many = Object.fromEntries(Array.from({ length: MAX_ROWS + 7 }, (_, i) => [`k${i}`, i]))
    await fire(event(undefined, many))
    const rows = db.list('settings_audit')
    expect(rows).toHaveLength(MAX_ROWS + 1)
    expect(rows.at(-1)).toMatchObject({ path: '(capped)', skipped: 7 })
  })

  it('gives up on a write the database keeps refusing, but only once it is old', async () => {
    db.batch = () => ({ get: async () => {}, set: () => {}, update: () => {}, commit: async () => { throw Object.assign(new Error('too large'), { code: 3 }) } }) as never
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(fire(event({ a: 1 }, { a: 2 }, { time: new Date().toISOString() }))).rejects.toThrow('too large')
    await expect(fire(event({ a: 1 }, { a: 2 }, { time: new Date(Date.now() - 3_700_000).toISOString() }))).resolves.toBeUndefined()
  })

  it('ignores other documents and writes with no change', async () => {
    await fire(event({ a: 1 }, { a: 2 }, { params: { id: 'appearance' } }))
    await fire(event({ a: 1 }, { a: 1 }))
    expect(db.list('settings_audit')).toEqual([])
  })
})
