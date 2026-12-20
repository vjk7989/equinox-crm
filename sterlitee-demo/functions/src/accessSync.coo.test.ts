import { beforeEach, describe, expect, it, vi } from 'vitest'

// B6: accessSyncOnLogin flips Invited -> Active on the first login, nothing else.
type Handler = (event: { data?: { data: () => unknown } }) => Promise<void>
const firestore = vi.hoisted(() => ({ stored: undefined as unknown, set: vi.fn(), get: vi.fn(), doc: vi.fn() }))
const trigger = vi.hoisted(() => ({ path: '', handler: null as unknown }))

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({
    doc: (path: string) => { firestore.doc(path); return { path } },
    runTransaction: async (run: (tx: unknown) => Promise<void>) => run({
      get: async (ref: unknown) => { firestore.get(ref); return { data: () => firestore.stored } },
      set: (ref: unknown, value: unknown) => firestore.set(ref, value),
    }),
  }),
}))
vi.mock('firebase-functions/v2/firestore', () => ({
  onDocumentCreated: (path: string, handler: unknown) => { trigger.path = path; trigger.handler = handler; return handler },
}))

const { activateInvited } = await import('./accessSync')
const handler = () => trigger.handler as Handler
const fire = (entry: unknown) => handler()({ data: { data: () => entry } })
const access = () => ({
  roles: [],
  users: [
    { name: 'A', email: 'a@x.com', roleId: 'sales', status: 'Invited' },
    { name: 'B', email: 'b@x.com', roleId: 'sales', status: 'Active' },
    { name: 'D', email: 'd@x.com', roleId: 'sales', status: 'Deactivated' },
  ],
  overrides: { 'admin@x.com': { roleId: 'admin', status: 'Invited' }, 'off@x.com': { status: 'Deactivated' } },
  removed: [],
})

beforeEach(() => {
  vi.clearAllMocks()
  firestore.stored = { doc: access() }
})

describe('B6 activateInvited edge cases', () => {
  it('matches a stored user email case-insensitively', () => {
    const data = { users: [{ email: 'Asha@X.com', status: 'Invited' }] }
    const next = activateInvited(data, 'asha@x.com') as { users: Array<{ status: string }> } | null
    expect(next?.users[0].status).toBe('Active')
  })

  it('matches a stored user email with surrounding whitespace', () => {
    const next = activateInvited({ users: [{ email: ' asha@x.com ', status: 'Invited' }] }, 'asha@x.com') as { users: Array<{ status: string }> } | null
    expect(next?.users[0].status).toBe('Active')
  })

  it('matches an override key case-insensitively', () => {
    const next = activateInvited({ overrides: { 'Admin@X.com': { status: 'Invited' } } }, 'admin@x.com') as { overrides: Record<string, { status: string }> } | null
    expect(next?.overrides['Admin@X.com']?.status).toBe('Active')
  })

  it('flips both users[] and overrides when the same email is in both', () => {
    const next = activateInvited({ users: [{ email: 'a@x.com', status: 'Invited' }], overrides: { 'a@x.com': { status: 'Invited' } } }, 'a@x.com') as { users: Array<{ status: string }>; overrides: Record<string, { status: string }> }
    expect(next.users[0].status).toBe('Active')
    expect(next.overrides['a@x.com'].status).toBe('Active')
  })

  it('keeps every other field of the user, the override and the document', () => {
    const next = activateInvited(access(), 'a@x.com') as ReturnType<typeof access>
    expect(next.users[0]).toEqual({ name: 'A', email: 'a@x.com', roleId: 'sales', status: 'Active' })
    expect(next.users.slice(1)).toEqual(access().users.slice(1))
    expect(next.overrides).toEqual(access().overrides)
    expect(next.roles).toEqual([])
    expect(next.removed).toEqual([])
  })

  it('never changes Deactivated (users or overrides) or unknown statuses', () => {
    expect(activateInvited(access(), 'd@x.com')).toBeNull()
    expect(activateInvited(access(), 'off@x.com')).toBeNull()
    expect(activateInvited({ users: [{ email: 'z@x.com', status: 'Disabled' }] }, 'z@x.com')).toBeNull()
    expect(activateInvited({ users: [{ email: 'z@x.com', status: 'invited' }] }, 'z@x.com')).toBeNull()
  })

  it('already Active -> null (repeat login writes nothing)', () => {
    expect(activateInvited(access(), 'b@x.com')).toBeNull()
  })

  it('empty email -> null even when a user with blank email is Invited', () => {
    expect(activateInvited({ users: [{ email: '', status: 'Invited' }] }, '')).toBeNull()
  })

  it('malformed documents are safe', () => {
    for (const bad of [null, 0, true, [], { users: 'x' }, { users: [null, 1, 'a', { email: 5 }] }, { overrides: 'x' }, { overrides: null }, { overrides: { 'a@x.com': null } }, { overrides: { 'a@x.com': 'Invited' } }]) {
      expect(() => activateInvited(bad, 'a@x.com')).not.toThrow()
      expect(activateInvited(bad, 'a@x.com')).toBeNull()
    }
  })

  it('does not mutate its input', () => {
    const data = access()
    const before = JSON.stringify(data)
    activateInvited(data, 'a@x.com')
    activateInvited(data, 'admin@x.com')
    expect(JSON.stringify(data)).toBe(before)
  })
})

describe('B6 accessSyncOnLogin trigger', () => {
  it('listens on activity_log document creation', () => {
    expect(trigger.path).toBe('activity_log/{id}')
  })

  it('login for an Invited user writes Active to shared_documents/access', async () => {
    await fire({ event: 'login', email: 'a@x.com' })
    expect(firestore.doc).toHaveBeenCalledWith('shared_documents/access')
    expect(firestore.set).toHaveBeenCalledTimes(1)
    const [ref, value] = firestore.set.mock.calls[0] as [{ path: string }, { doc: ReturnType<typeof access>; updatedAt: string }]
    expect(ref.path).toBe('shared_documents/access')
    expect(value.doc.users[0].status).toBe('Active')
    expect(Number.isNaN(Date.parse(value.updatedAt))).toBe(false)
  })

  it('login email is normalised (case and whitespace) before matching', async () => {
    await fire({ event: 'login', email: '  A@X.COM ' })
    expect(firestore.set).toHaveBeenCalledTimes(1)
  })

  it.each(['logout', 'login_failed', 'settings_saved', 'export', 'record_deleted', 'bulk_update', 'LOGIN', undefined])('event %s writes nothing', async event => {
    await fire({ event, email: 'a@x.com' })
    expect(firestore.set).not.toHaveBeenCalled()
  })

  it('repeat login (already Active) writes nothing', async () => {
    await fire({ event: 'login', email: 'b@x.com' })
    expect(firestore.set).not.toHaveBeenCalled()
  })

  it('two logins in a row: second writes nothing', async () => {
    firestore.set.mockImplementation((_ref, value: unknown) => { firestore.stored = value })
    await fire({ event: 'login', email: 'a@x.com' })
    await fire({ event: 'login', email: 'a@x.com' })
    expect(firestore.set).toHaveBeenCalledTimes(1)
  })

  it('unknown email, Deactivated user: no write', async () => {
    await fire({ event: 'login', email: 'nobody@x.com' })
    await fire({ event: 'login', email: 'd@x.com' })
    await fire({ event: 'login', email: 'off@x.com' })
    expect(firestore.set).not.toHaveBeenCalled()
  })

  it('missing/non-string email, missing data, missing access doc: safe no-op', async () => {
    await fire({ event: 'login' })
    await fire({ event: 'login', email: 42 })
    await fire(undefined)
    await handler()({})
    firestore.stored = undefined
    await fire({ event: 'login', email: 'a@x.com' })
    firestore.stored = { doc: 'garbage' }
    await fire({ event: 'login', email: 'a@x.com' })
    expect(firestore.set).not.toHaveBeenCalled()
  })

  it('is exported from the functions index', async () => {
    const { readFileSync } = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    const index = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8')
    expect(index).toMatch(/export \{ accessSyncOnLogin \} from '\.\/accessSync'/)
  })
})

describe('activateInvited keeps extra fields', () => {
  it('leaves qaTest on the activated and the untouched entries', () => {
    const next = activateInvited({ users: [{ email: 'a@x.com', status: 'Invited', qaTest: true }, { email: 'b@x.com', status: 'Active', qaTest: true }] }, 'a@x.com') as { users: Array<{ status: string; qaTest: boolean }> }
    expect(next.users).toEqual([{ email: 'a@x.com', status: 'Active', qaTest: true }, { email: 'b@x.com', status: 'Active', qaTest: true }])
  })
})
