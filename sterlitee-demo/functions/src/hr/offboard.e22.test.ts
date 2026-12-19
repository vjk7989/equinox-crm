import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// In-memory Firestore/Storage/Auth stand-ins. Transactions buffer writes, apply them on success and refuse reads after writes (like Firestore).
const fake = vi.hoisted(() => {
  type Data = Record<string, any>
  const docs = new Map<string, Data>()
  const writes: { op: string; path: string; data?: unknown }[] = []
  const files = new Map<string, { data: Buffer; contentType?: string }>()
  const auth = { users: new Map<string, { uid: string; disabled: boolean }>(), revoked: [] as string[], fail: null as null | Error }
  let auto = 0
  const isPlain = (value: unknown): value is Data => typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array) && !('__arrayUnion' in (value as Data)) && !('__fieldPath' in (value as Data))
  const resolve = (current: unknown, value: unknown): unknown => {
    if (value && typeof value === 'object' && '__arrayUnion' in (value as Data)) {
      const base = Array.isArray(current) ? [...current] : []
      for (const item of (value as Data).__arrayUnion) if (!base.some(existing => JSON.stringify(existing) === JSON.stringify(item))) base.push(item)
      return base
    }
    if (isPlain(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolve(undefined, item)]))
    return value
  }
  const merge = (target: Data, patch: Data): Data => {
    const out: Data = { ...target }
    for (const [key, value] of Object.entries(patch)) out[key] = isPlain(value) && isPlain(out[key]) ? merge(out[key], value) : resolve(out[key], value)
    return out
  }
  const setPath = (target: Data, segments: string[], value: unknown) => {
    let node = target
    segments.slice(0, -1).forEach(segment => { node[segment] = isPlain(node[segment]) ? { ...node[segment] } : {}; node = node[segment] })
    const last = segments[segments.length - 1]
    node[last] = resolve(node[last], value)
  }
  const getPath = (data: Data | undefined, field: string) => field.split('.').reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Data)[key] : undefined), data)
  const apply = {
    set: (path: string, data: Data, options?: { merge?: boolean }) => { docs.set(path, structuredClone(options?.merge ? merge(docs.get(path) ?? {}, data) : (resolve(undefined, data) as Data))); writes.push({ op: options?.merge ? 'merge' : 'set', path, data }) },
    update: (path: string, args: unknown[]) => {
      if (!docs.has(path)) throw new Error(`NOT_FOUND: ${path}`)
      const next = structuredClone(docs.get(path)!)
      const pairs: [string[], unknown][] = isPlain(args[0]) ? Object.entries(args[0] as Data).map(([key, value]) => [key.split('.'), value]) : [[(args[0] as { segments: string[] }).segments, args[1]]]
      for (const [segments, value] of pairs) setPath(next, segments, value)
      docs.set(path, next)
      writes.push({ op: 'update', path, data: args.length === 1 ? args[0] : args })
    },
    delete: (path: string) => { docs.delete(path); writes.push({ op: 'delete', path }) },
    create: (path: string, data: Data) => { if (docs.has(path)) throw new Error(`ALREADY_EXISTS: ${path}`); docs.set(path, structuredClone(resolve(undefined, data) as Data)); writes.push({ op: 'create', path, data }) },
  }
  type Ref = ReturnType<typeof docRef>
  const snapshot = (path: string) => ({ exists: docs.has(path), id: path.split('/').pop()!, ref: docRef(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  function docRef(path: string) {
    return {
      path, id: path.split('/').pop()!, __doc: true,
      get: async () => snapshot(path),
      set: async (data: Data, options?: { merge?: boolean }) => apply.set(path, data, options),
      update: async (...args: unknown[]) => apply.update(path, args),
      delete: async () => apply.delete(path),
      create: async (data: Data) => apply.create(path, data),
    }
  }
  type Filter = [string, string, unknown]
  const matches = (data: Data, [field, op, value]: Filter) => {
    const actual = getPath(data, field) as any
    if (op === '==') return actual === value
    if (op === 'array-contains') return Array.isArray(actual) && actual.includes(value)
    if (actual === undefined) return false
    return op === '>=' ? actual >= (value as any) : op === '<=' ? actual <= (value as any) : op === '<' ? actual < (value as any) : op === '>' ? actual > (value as any) : false
  }
  function query(name: string, filters: Filter[] = [], max = Infinity): any {
    return {
      __query: true,
      where: (field: string, op: string, value: unknown) => query(name, [...filters, [field, op, value]], max),
      limit: (count: number) => query(name, filters, count),
      orderBy: () => query(name, filters, max),
      get: async () => {
        const found = [...docs.keys()].filter(path => path.startsWith(`${name}/`) && path.split('/').length === name.split('/').length + 1).sort()
          .filter(path => filters.every(filter => matches(docs.get(path)!, filter))).slice(0, max).map(snapshot)
        return { docs: found, empty: !found.length, size: found.length }
      },
    }
  }
  const collection = (name: string) => ({ ...query(name), doc: (id?: string) => docRef(`${name}/${id ?? `auto-${++auto}`}`) })
  const writer = () => {
    const pending: (() => void)[] = []
    return {
      pending,
      api: {
        set: (ref: Ref, data: Data, options?: { merge?: boolean }) => { pending.push(() => apply.set(ref.path, data, options)) },
        update: (ref: Ref, ...args: unknown[]) => { pending.push(() => apply.update(ref.path, args)) },
        delete: (ref: Ref) => { pending.push(() => apply.delete(ref.path)) },
        create: (ref: Ref, data: Data) => { pending.push(() => apply.create(ref.path, data)) },
      },
    }
  }
  const db = {
    doc: (path: string) => docRef(path),
    collection,
    batch: () => {
      const { pending, api } = writer()
      return { ...api, commit: async () => { pending.forEach(run => run()) } }
    },
    runTransaction: async <T,>(work: (tx: unknown) => Promise<T>): Promise<T> => {
      const { pending, api } = writer()
      const tx = {
        get: async (target: { __query?: boolean; path?: string; get: () => Promise<unknown> }) => {
          if (pending.length) throw new Error('Firestore transactions require all reads to be executed before all writes.')
          return target.get()
        },
        ...api,
      }
      const result = await work(tx)
      pending.forEach(run => run())
      return result
    },
  }
  const bucket = {
    file: (path: string) => ({
      save: async (data: Buffer, options?: { contentType?: string }) => { files.set(path, { data: Buffer.from(data), contentType: options?.contentType }) },
      download: async () => { const file = files.get(path); if (!file) throw new Error(`No such object: ${path}`); return [file.data] },
    }),
  }
  const authApi = {
    getUserByEmail: async (email: string) => {
      if (auth.fail) throw auth.fail
      const user = auth.users.get(email)
      if (!user) throw Object.assign(new Error('no user'), { code: 'auth/user-not-found' })
      return { uid: user.uid, email }
    },
    updateUser: async (uid: string, patch: { disabled?: boolean }) => { for (const user of auth.users.values()) if (user.uid === uid && patch.disabled !== undefined) user.disabled = patch.disabled },
    revokeRefreshTokens: async (uid: string) => { auth.revoked.push(uid) },
  }
  const FieldValue = { arrayUnion: (...items: unknown[]) => ({ __arrayUnion: items }) }
  class FieldPath { segments: string[]; __fieldPath = true; constructor(...segments: string[]) { this.segments = segments } }
  const mail = vi.fn(async (..._args: unknown[]) => 'msg-1')
  const reset = () => { docs.clear(); writes.length = 0; files.clear(); auth.users.clear(); auth.revoked.length = 0; auth.fail = null; auto = 0; mail.mockReset(); mail.mockImplementation(async () => 'msg-1') }
  return { docs, writes, files, auth, db, bucket, authApi, FieldValue, FieldPath, mail, reset }
})

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: fake.FieldValue, FieldPath: fake.FieldPath }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => fake.bucket }) }))
vi.mock('firebase-admin/auth', () => ({ getAuth: () => fake.authApi }))
vi.mock('firebase-admin/app', () => ({ applicationDefault: () => ({ getAccessToken: async () => ({ access_token: 'adc' }) }), initializeApp: vi.fn() }))
vi.mock('firebase-functions/v2/https', async importOriginal => ({ ...(await importOriginal<typeof import('firebase-functions/v2/https')>()), onCall: (first: unknown, second?: unknown) => second ?? first }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))
vi.mock('../gmailApi', () => ({ sendMail: fake.mail }))

type Callable = (request: { auth?: { token: Record<string, unknown> }; data?: unknown }) => Promise<any>
const callAs = (handler: unknown, email: string | null, data: unknown, verified = true) =>
  (handler as Callable)({ ...(email ? { auth: { token: { email, email_verified: verified } } } : {}), data })
const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise
  } catch (error) {
    return String((error as { code?: string }).code ?? (error as Error).message)
  }
  return 'resolved'
}
const put = (path: string, data: Record<string, unknown>) => fake.docs.set(path, structuredClone(data))
const get = (path: string) => fake.docs.get(path) as Record<string, any> | undefined

import { hrOffboard, offboardEmployee, setAccountDisabled } from './offboard'

const NOW = Date.parse('2026-12-17T06:30:00.000Z')
const HR = 'hr@example.com'
const EMP = 'emp@example.com'
const MGR = 'mgr@example.com'

const EXEC_EMAILS: Record<string, string> = { Emp: EMP, Mgr: MGR, Other: 'other@example.com' }
// Rows live in per-record crm_* collections and are owned by execEmail; exec stays as the display name.
const seed = (collection: string, rows: Record<string, unknown>[]) => rows.forEach(({ id, ...rest }) => put(`${collection}/${String(id)}`, { ...rest, execEmail: EXEC_EMAILS[String(rest.exec)] }))
const execOf = (name: string, id: string) => get(`crm_${name}/${id}`)!.exec
const emailOf = (name: string, id: string) => get(`crm_${name}/${id}`)!.execEmail
const sharedWrites = () => fake.writes.filter(write => write.path.startsWith('shared_documents/'))

const SETTINGS = 'shared_documents/crm_settings'
const stages = (...items: Record<string, unknown>[]) => ({ doc: { lists: { dealStages: items } } })
// Only deals matter here; the other collections are emptied so `moved` counts read clearly.
const seedDeals = (rows: Record<string, unknown>[]) => {
  for (const path of [...fake.docs.keys()]) if (/^crm_(deals|leads|visits|tasks)\//.test(path)) fake.docs.delete(path)
  seed('crm_deals', rows)
}
const movedDeals = (ids: string[]) => ids.filter(id => execOf('deals', id) === 'Mgr')

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  put(`allowlist/${EMP}`, { role: 'sales' })
  put('hr_employees/E1', { name: 'Emp One', crmName: 'Emp', email: EMP, managerEmpId: 'M1', managerEmail: MGR, joinDate: '2025-01-01', status: 'notice', lastWorkingDay: '2026-12-17' })
  put('hr_employees/M1', { name: 'Mgr One', crmName: 'Mgr', email: MGR, joinDate: '2024-01-01', status: 'confirmed' })
  put('shared_documents/access', { doc: { users: [{ email: EMP, roleId: 'sales' }], overrides: {} }, updatedAt: 'old' })
  fake.auth.users.set(EMP, { uid: 'u1', disabled: false })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('E2.2 offboarding: closed deal stages come from crm_settings', () => {
  const STANDARD = [{ id: 'D1', exec: 'Emp', stage: 'Negotiation' }, { id: 'D2', exec: 'Emp', stage: 'Possession' }, { id: 'D3', exec: 'Emp', stage: 'Registration' }]

  it('settings doc missing: the default closed stage (Possession) stays, the rest move', async () => {
    seedDeals(STANDARD)
    const result = await offboardEmployee(fake.db as never, { email: EMP })
    expect(result.moved.deals).toBe(2)
    expect(movedDeals(['D1', 'D2', 'D3'])).toEqual(['D1', 'D3'])
  })

  it.each([
    ['doc without lists', { doc: {} }],
    ['doc is null', { doc: null }],
    ['lists is a string', { doc: { lists: 'garbage' } }],
    ['lists is an array', { doc: { lists: [1, 2] } }],
    ['dealStages is not an array', { doc: { lists: { dealStages: 'Possession' } } }],
    ['dealStages holds junk entries', { doc: { lists: { dealStages: [null, 7, 'x', { id: 42 }, { id: 'not a custom id', closed: true }] } } }],
    ['no doc field at all', { updatedAt: 'x' }],
  ])('%s: defaults apply (Possession closed)', async (_label, data) => {
    put(SETTINGS, data as Record<string, unknown>)
    seedDeals(STANDARD)
    const result = await offboardEmployee(fake.db as never, { email: EMP })
    expect(movedDeals(['D1', 'D2', 'D3'])).toEqual(['D1', 'D3'])
    expect(result.moved.deals).toBe(2)
  })

  it('two stages flagged closed: neither moves', async () => {
    put(SETTINGS, stages({ id: 'Registration', closed: true }, { id: 'Possession', closed: true }))
    seedDeals(STANDARD)
    const result = await offboardEmployee(fake.db as never, { email: EMP })
    expect(movedDeals(['D1', 'D2', 'D3'])).toEqual(['D1'])
    expect(result.moved.deals).toBe(1)
  })

  it('a custom stage flagged closed counts as closed', async () => {
    put(SETTINGS, stages({ id: 'c-handover', label: 'Handed over', closed: true }))
    seedDeals([...STANDARD, { id: 'D4', exec: 'Emp', stage: 'c-handover' }])
    await offboardEmployee(fake.db as never, { email: EMP })
    expect(movedDeals(['D1', 'D2', 'D3', 'D4'])).toEqual(['D1', 'D3'])
  })

  it('admin unflags Possession and flags nothing else: every non-lost deal moves, including Possession', async () => {
    put(SETTINGS, stages({ id: 'Possession', closed: false }))
    seedDeals(STANDARD)
    const result = await offboardEmployee(fake.db as never, { email: EMP })
    expect(movedDeals(['D1', 'D2', 'D3'])).toEqual(['D1', 'D2', 'D3'])
    expect(result.moved.deals).toBe(3)
  })

  it('literal Possession is no longer special once the admin moves the closed flag elsewhere', async () => {
    put(SETTINGS, stages({ id: 'Possession', closed: false }, { id: 'Agreement', closed: true }))
    seedDeals([...STANDARD, { id: 'D4', exec: 'Emp', stage: 'Agreement' }])
    await offboardEmployee(fake.db as never, { email: EMP })
    expect(movedDeals(['D1', 'D2', 'D3', 'D4'])).toEqual(['D1', 'D2', 'D3'])
  })

  it('a non-boolean closed flag is ignored and the built-in default wins', async () => {
    put(SETTINGS, stages({ id: 'Possession', closed: 'no' }, { id: 'Registration', closed: 1 }))
    seedDeals(STANDARD)
    await offboardEmployee(fake.db as never, { email: EMP })
    expect(movedDeals(['D1', 'D2', 'D3'])).toEqual(['D1', 'D3'])
  })

  // Deals store the stage id (built-in ids equal their names). Matching is exact, so mis-cased or padded legacy values count as open.
  it('stage ids differing in case or whitespace are not treated as closed (exact id match)', async () => {
    seedDeals([{ id: 'D1', exec: 'Emp', stage: 'possession' }, { id: 'D2', exec: 'Emp', stage: ' Possession ' }, { id: 'D3', exec: 'Emp', stage: 'POSSESSION' }, { id: 'D4', exec: 'Emp', stage: 'Possession' }])
    await offboardEmployee(fake.db as never, { email: EMP })
    expect(movedDeals(['D1', 'D2', 'D3', 'D4'])).toEqual(['D1', 'D2', 'D3'])
  })

  it('a stage the list does not know, or no stage at all, counts as open and moves', async () => {
    seedDeals([{ id: 'D1', exec: 'Emp', stage: 'Archived' }, { id: 'D2', exec: 'Emp' }, { id: 'D3', exec: 'Emp', stage: '' }, { id: 'D4', exec: 'Emp', stage: 'c-deleted01' }])
    const result = await offboardEmployee(fake.db as never, { email: EMP })
    expect(result.moved.deals).toBe(4)
  })

  it('lost or cancelled deals never move, whatever the list flags', async () => {
    put(SETTINGS, stages({ id: 'Possession', closed: false }))
    seedDeals([{ id: 'D1', exec: 'Emp', stage: 'Lost' }, { id: 'D2', exec: 'Emp', stage: 'cancelled' }, { id: 'D3', exec: 'Emp', stage: 'Booking Cancelled' }, { id: 'D4', exec: 'Emp', stage: 'LOST' }, { id: 'D5', exec: 'Emp', stage: 'Negotiation' }])
    const result = await offboardEmployee(fake.db as never, { email: EMP })
    expect(movedDeals(['D1', 'D2', 'D3', 'D4', 'D5'])).toEqual(['D5'])
    expect(result.moved.deals).toBe(1)
  })

  // The lost/cancel regex reads the stage id, not its label: a custom stage labelled "Lost" with an opaque id is only closed if flagged.
  it('a custom stage labelled Lost but not flagged closed is treated as open (regex sees the id only)', async () => {
    put(SETTINGS, stages({ id: 'c-x9y8z7', label: 'Lost', closed: false }))
    seedDeals([{ id: 'D1', exec: 'Emp', stage: 'c-x9y8z7' }])
    const result = await offboardEmployee(fake.db as never, { email: EMP })
    expect(result.moved.deals).toBe(1)
  })

  it('a hidden (inactive) stage still flagged closed stays closed', async () => {
    put(SETTINGS, stages({ id: 'Registration', closed: true, active: false }))
    seedDeals(STANDARD)
    await offboardEmployee(fake.db as never, { email: EMP })
    expect(movedDeals(['D1', 'D2', 'D3'])).toEqual(['D1'])
  })

  it('reads crm_settings through the transaction, before any write, and never outside it', async () => {
    put(SETTINGS, stages({ id: 'Registration', closed: true }))
    seedDeals(STANDARD)
    const txReads: string[] = []
    const directReads: string[] = []
    // The fake tx.get delegates to ref.get synchronously; the flag tells those apart from reads made outside the transaction.
    let viaTx = false
    const runTransaction = fake.db.runTransaction
    const doc = fake.db.doc
    vi.spyOn(fake.db, 'doc').mockImplementation((path: string) => {
      const ref = doc(path)
      return { ...ref, get: async () => { if (!viaTx) directReads.push(path); return ref.get() } }
    })
    vi.spyOn(fake.db, 'runTransaction').mockImplementation(((work: (tx: any) => Promise<unknown>) => runTransaction(async (tx: any) => work({
      ...tx,
      get: async (target: { path?: string; __query?: boolean }) => { txReads.push(target.path ?? 'query'); viaTx = true; const read = tx.get(target); viaTx = false; return read },
    }))) as never)
    await offboardEmployee(fake.db as never, { email: EMP })
    expect(txReads).toContain(SETTINGS)
    expect(directReads).not.toContain(SETTINGS)
    expect(movedDeals(['D1', 'D2', 'D3'])).toEqual(['D1'])
  })

  it('does not write to crm_settings', async () => {
    put(SETTINGS, stages({ id: 'Registration', closed: true }))
    seedDeals(STANDARD)
    await offboardEmployee(fake.db as never, { email: EMP })
    expect(fake.writes.some(write => write.path === SETTINGS)).toBe(false)
  })

  it('no reassign target: nothing moves even with closed stages configured', async () => {
    put(SETTINGS, stages({ id: 'Registration', closed: true }))
    put('hr_employees/E1', { name: 'Emp One', crmName: 'Emp', email: EMP, joinDate: '2025-01-01', status: 'notice' })
    seedDeals(STANDARD)
    const result = await offboardEmployee(fake.db as never, { email: EMP })
    expect(result.moved.deals).toBe(0)
  })
})
