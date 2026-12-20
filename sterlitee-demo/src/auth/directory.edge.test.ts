import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  MAX_CUSTOM_USERS, MAX_EMAIL_LENGTH, MAX_NAME_LENGTH, addUser, buildDirectory, deleteRole, loadAccessData, removeUser,
  sanitizeAccessData, saveAccessData, saveRole, setUserRole, setUserStatus, type AccessData, type StoredRole,
} from './directory'

const entry = (over: Record<string, unknown> = {}) => ({ name: 'QA One', email: 'qa1@sterlitee.com', roleId: 'admin', status: 'Active', ...over })
const doc = (users: unknown[]) => ({ roles: [], overrides: {}, removed: [], users })
// Firestore/localStorage round trip: what is written comes back as plain JSON.
const roundTrip = (data: AccessData) => sanitizeAccessData(JSON.parse(JSON.stringify(data)))
const dirUser = (data: AccessData, email: string) => buildDirectory(data).users.find(user => user.email === email)!

describe('B. sanitizeAccessData keeps extra fields', () => {
  it('keeps extras of every JSON type', () => {
    const extras = { qaTest: true, count: 0, note: '', tag: null, prefs: { theme: 'dark', deep: { a: [1, 2] } }, list: ['x'], phone: '+91 98' }
    const [user] = sanitizeAccessData(doc([entry(extras)])).users
    expect(user).toEqual({ ...entry(), ...extras })
  })

  it('keeps qaTest false (falsy extras are not dropped)', () => {
    expect(sanitizeAccessData(doc([entry({ qaTest: false })])).users[0].qaTest).toBe(false)
  })

  it('is idempotent across repeated load/save', () => {
    const once = sanitizeAccessData(doc([entry({ qaTest: true, meta: { by: 'x' } })]))
    expect(roundTrip(roundTrip(once))).toEqual(once)
  })

  it('still normalises known fields even when extras are present', () => {
    const [user] = sanitizeAccessData(doc([entry({ name: '  ' + 'N'.repeat(80) + '  ', email: '  QA1@Sterlitee.COM ', qaTest: true })])).users
    expect(user.name).toBe('N'.repeat(MAX_NAME_LENGTH))
    expect(user.email).toBe('qa1@sterlitee.com')
    expect(user.qaTest).toBe(true)
  })

  it('caps email length after lower-casing', () => {
    const long = 'A'.repeat(150) + '@sterlitee.com'
    expect(sanitizeAccessData(doc([entry({ email: long })])).users[0].email).toBe(long.toLowerCase().slice(0, MAX_EMAIL_LENGTH))
  })

  it.each([
    ['name', 42], ['name', '   '], ['name', null], ['email', 123], ['email', ''], ['email', { v: 'a@b.c' }],
    ['roleId', 7], ['roleId', ''], ['status', 'active'], ['status', 'Bogus'], ['status', true],
  ])('drops an entry whose known field %s has a wrong value %j', (key, value) => {
    expect(sanitizeAccessData(doc([entry({ [key]: value })])).users).toEqual([])
  })

  it('a stored builtIn flag cannot make a custom user built-in', () => {
    const data = sanitizeAccessData(doc([entry({ builtIn: true })]))
    expect(dirUser(data, 'qa1@sterlitee.com').builtIn).toBe(false)
  })

  it('a case-variant key does not override the normalised email', () => {
    const [user] = sanitizeAccessData(doc([entry({ email: 'X@Y.com', Email: 'other@y.com' })])).users
    expect(user.email).toBe('x@y.com')
  })

  it('drops null, primitive and array entries but keeps valid ones with their extras', () => {
    const data = sanitizeAccessData(doc([null, undefined, 0, 'x', [], [entry()], entry({ qaTest: true })]))
    expect(data.users).toEqual([{ ...entry(), qaTest: true }])
  })

  it('users not an array gives no users', () => {
    expect(sanitizeAccessData({ users: { 0: entry() } }).users).toEqual([])
    expect(sanitizeAccessData(null).users).toEqual([])
  })

  it('__proto__ extra from JSON does not pollute prototypes', () => {
    const raw = JSON.parse('{"users":[{"name":"A","email":"a@x.com","roleId":"admin","status":"Active","__proto__":{"polluted":true},"constructor":"c"}]}')
    const [user] = sanitizeAccessData(raw).users
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.getPrototypeOf(user)).toBe(Object.prototype)
    expect((user as Record<string, unknown>).polluted).toBeUndefined()
    expect(user.constructor).toBe('c')
    expect(user).toMatchObject({ name: 'A', email: 'a@x.com', roleId: 'admin', status: 'Active' })
  })

  it('a __proto__ extra cannot smuggle known fields past validation', () => {
    const raw = JSON.parse('{"users":[{"name":"A","email":"a@x.com","status":"Active","__proto__":{"roleId":"admin"}}]}')
    expect(sanitizeAccessData(raw).users).toEqual([])
  })

  it('huge entries keep extras but known fields stay capped', () => {
    const blob = 'z'.repeat(200_000)
    const [user] = sanitizeAccessData(doc([entry({ name: 'n'.repeat(5000), blob })])).users
    expect(user.name).toHaveLength(MAX_NAME_LENGTH)
    expect(user.blob).toBe(blob)
  })

  it('user count cap still applies and extras survive on the kept entries', () => {
    const many = Array.from({ length: MAX_CUSTOM_USERS + 5 }, (_, i) => entry({ email: `u${i}@x.com`, qaTest: i }))
    const users = sanitizeAccessData(doc(many)).users
    expect(users).toHaveLength(MAX_CUSTOM_USERS)
    expect(users[MAX_CUSTOM_USERS - 1].qaTest).toBe(MAX_CUSTOM_USERS - 1)
  })
})

describe('B. every edit path keeps extras', () => {
  const base = () => sanitizeAccessData(doc([
    entry({ email: 'qa1@sterlitee.com', qaTest: true }),
    entry({ name: 'QA Two', email: 'qa2@sterlitee.com', roleId: 'admin', status: 'Invited', qaTest: true, note: { by: 'ops' } }),
  ]))
  const extrasOf = (data: AccessData) => data.users.map(user => [user.email, user.qaTest, user.note])

  it('invite (addUser) keeps extras on existing and new entries', () => {
    const data = roundTrip(addUser(base(), { name: ' New ', email: ' NEW@sterlitee.com ', roleId: 'admin', status: 'Invited', qaTest: true }))
    expect(data.users.find(user => user.email === 'new@sterlitee.com')).toMatchObject({ name: 'New', qaTest: true })
    expect(extrasOf(data).slice(0, 2)).toEqual([['qa1@sterlitee.com', true, undefined], ['qa2@sterlitee.com', true, { by: 'ops' }]])
  })

  it('deactivate keeps extras on target and others', () => {
    const start = base()
    const data = roundTrip(setUserStatus(start, dirUser(start, 'qa2@sterlitee.com'), 'Deactivated'))
    expect(data.users[1]).toMatchObject({ status: 'Deactivated', qaTest: true, note: { by: 'ops' } })
    expect(data.users[0].qaTest).toBe(true)
  })

  it('reactivate keeps extras', () => {
    let data = base()
    data = roundTrip(setUserStatus(data, dirUser(data, 'qa1@sterlitee.com'), 'Deactivated'))
    data = roundTrip(setUserStatus(data, dirUser(data, 'qa1@sterlitee.com'), 'Active'))
    expect(data.users[0]).toMatchObject({ status: 'Active', qaTest: true })
  })

  it('role change keeps extras and does not copy directory-only fields', () => {
    const role: StoredRole = { id: 'hr-role', label: 'HR', description: '', home: 'my-hr', view: ['my-hr'], create: [], ownOnly: false }
    let data = roundTrip(saveRole(base(), role))
    data = roundTrip(setUserRole(data, dirUser(data, 'qa1@sterlitee.com'), 'hr-role'))
    expect(data.users[0]).toMatchObject({ roleId: 'hr-role', qaTest: true })
    expect(data.users[0]).not.toHaveProperty('builtIn')
    expect(data.users[1]).toMatchObject({ qaTest: true, note: { by: 'ops' } })
  })

  it('removing one user keeps extras on the rest', () => {
    const start = base()
    expect(extrasOf(roundTrip(removeUser(start, dirUser(start, 'qa1@sterlitee.com'))))).toEqual([['qa2@sterlitee.com', true, { by: 'ops' }]])
  })

  it('role add/delete leaves user extras alone', () => {
    const role: StoredRole = { id: 'r1', label: 'R1', description: '', home: 'dashboard', view: ['dashboard'], create: [], ownOnly: true }
    const data = roundTrip(deleteRole(roundTrip(saveRole(base(), role)), 'r1'))
    expect(extrasOf(data)).toEqual(extrasOf(base()))
  })

  it('patching the built-in admin goes to overrides and leaves custom extras alone', () => {
    const start = base()
    const admin = buildDirectory(start).users.find(user => user.builtIn)!
    const data = roundTrip(setUserStatus(start, admin, 'Deactivated'))
    expect(extrasOf(data)).toEqual(extrasOf(start))
  })
})

describe('B. local save/load keeps extras', () => {
  let store: Record<string, string>
  const saved = (globalThis as { localStorage?: unknown }).localStorage
  beforeEach(() => {
    store = {}
    ;(globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v }, removeItem: (k: string) => { delete store[k] } }
  })
  afterEach(() => { (globalThis as { localStorage?: unknown }).localStorage = saved })

  it('saveAccessData then loadAccessData keeps qaTest and nested extras', () => {
    saveAccessData(sanitizeAccessData(doc([entry({ qaTest: true, meta: { a: 1 } })])))
    expect(loadAccessData().users[0]).toMatchObject({ qaTest: true, meta: { a: 1 } })
  })
})
