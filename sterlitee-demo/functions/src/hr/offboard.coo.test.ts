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

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  put(`allowlist/${HR}`, { role: 'hr' })
  put(`allowlist/${EMP}`, { role: 'sales' })
  put('hr_employees/E1', { name: 'Emp One', crmName: 'Emp', email: EMP, managerEmpId: 'M1', managerEmail: MGR, joinDate: '2025-01-01', status: 'notice', lastWorkingDay: '2026-12-17' })
  put('hr_employees/M1', { name: 'Mgr One', crmName: 'Mgr', email: MGR, joinDate: '2024-01-01', status: 'confirmed' })
  put('hr_exits/E1', { empId: 'E1', status: 'notice', clearances: { hr: { by: HR } } })
  put('shared_documents/access', { doc: { users: [{ email: EMP, roleId: 'sales' }], overrides: { [EMP]: { roleId: 'sales', note: 'keep' } } }, updatedAt: 'old' })
  seed('crm_leads', ([{ id: 'L1', exec: 'Emp', status: 'pre-fresh' }, { id: 'L2', exec: 'Emp', status: 'sm-sold' }, { id: 'L3', exec: 'Other', status: 'pre-fresh' }, { id: 'L4', exec: 'Emp', status: 'pre-false-enquiry' }]))
  seed('crm_deals', ([{ id: 'D1', exec: 'Emp', stage: 'Negotiation' }, { id: 'D2', exec: 'Emp', stage: 'Possession' }]))
  seed('crm_visits', ([{ id: 'V1', exec: 'Emp', status: 'Scheduled' }, { id: 'V2', exec: 'Emp', status: 'Rescheduled' }, { id: 'V3', exec: 'Emp', status: 'Completed' }]))
  seed('crm_tasks', ([{ id: 'T1', exec: 'Emp', status: 'Open' }, { id: 'T2', exec: 'Emp' }, { id: 'T3', exec: 'Emp', status: 'Done' }]))
  fake.auth.users.set(EMP, { uid: 'u1', disabled: false })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// B2: offboard hands over open work by execEmail across 4 collections; nothing moves without a target email.
const access = (users: Record<string, unknown>[]) => put('shared_documents/access', { doc: { users, overrides: {} }, updatedAt: 'old' })
const crmWrites = () => fake.writes.filter(write => write.path.startsWith('crm_'))

describe('B2 offboard edge cases', () => {
  it('reassignTo naming nobody known: nothing moved (no target email), account still closed', async () => {
    const result = await offboardEmployee(fake.db as never, { email: EMP, reassignTo: 'Ghost Person' })
    expect(result.moved).toEqual({ leads: 0, deals: 0, tasks: 0, visits: 0 })
    expect(crmWrites()).toEqual([])
    expect(get(`allowlist/${EMP}`)).toBeUndefined()
  })

  it('reassignTo an ambiguous name (two active users) resolves to no email: nothing moved', async () => {
    access([{ name: 'Priya', email: 'p1@example.com', roleId: 'sales', status: 'Active' }, { name: 'priya', email: 'p2@example.com', roleId: 'sales', status: 'Active' }])
    const result = await offboardEmployee(fake.db as never, { email: EMP, reassignTo: 'Priya' })
    expect(result.moved).toEqual({ leads: 0, deals: 0, tasks: 0, visits: 0 })
    expect(crmWrites()).toEqual([])
  })

  it('reassignTo an Invited / Deactivated user resolves to no email: nothing moved', async () => {
    access([{ name: 'New', email: 'new@example.com', roleId: 'sales', status: 'Invited' }, { name: 'Gone', email: 'gone@example.com', roleId: 'sales', status: 'Deactivated' }])
    for (const name of ['New', 'Gone']) {
      const result = await offboardEmployee(fake.db as never, { email: EMP, reassignTo: name })
      expect(result.moved).toEqual({ leads: 0, deals: 0, tasks: 0, visits: 0 })
    }
    expect(crmWrites()).toEqual([])
  })

  it('reassigning to the leaver themself moves nothing', async () => {
    access([{ name: 'Emp', email: EMP, roleId: 'sales', status: 'Active' }])
    const result = await offboardEmployee(fake.db as never, { email: EMP, reassignTo: 'Emp' })
    expect(result.moved).toEqual({ leads: 0, deals: 0, tasks: 0, visits: 0 })
  })

  it('closed deals (Lost / Cancelled / Possession) and no-show/cancelled visits are skipped', async () => {
    seed('crm_deals', [{ id: 'D3', exec: 'Emp', stage: 'Lost' }, { id: 'D4', exec: 'Emp', stage: 'Booking cancelled' }])
    seed('crm_visits', [{ id: 'V4', exec: 'Emp', status: 'No-show' }, { id: 'V5', exec: 'Emp', status: 'Cancelled' }])
    const result = await offboardEmployee(fake.db as never, { email: EMP })
    expect([execOf('deals', 'D2'), execOf('deals', 'D3'), execOf('deals', 'D4')]).toEqual(['Emp', 'Emp', 'Emp'])
    expect([execOf('visits', 'V4'), execOf('visits', 'V5')]).toEqual(['Emp', 'Emp'])
    expect(result.moved.deals).toBe(1)
  })

  it('rows are matched by execEmail, not by the exec display name', async () => {
    put('crm_leads/L9', { exec: 'Emp', status: 'pre-fresh', execEmail: 'someone-else@example.com' })
    put('crm_leads/L10', { exec: 'Renamed', status: 'pre-fresh', execEmail: EMP })
    await offboardEmployee(fake.db as never, { email: EMP })
    expect(execOf('leads', 'L9')).toBe('Emp')
    expect(execOf('leads', 'L10')).toBe('Mgr')
    expect(emailOf('leads', 'L10')).toBe(MGR)
  })

  it('a row whose stored execEmail has different case is still handed over', async () => {
    put('crm_leads/L11', { exec: 'Emp', status: 'pre-fresh', execEmail: 'Emp@Example.com' })
    await offboardEmployee(fake.db as never, { email: EMP })
    expect(execOf('leads', 'L11')).toBe('Mgr')
  })

  it('only exec and execEmail are changed on moved rows', async () => {
    await offboardEmployee(fake.db as never, { email: EMP })
    const updates = crmWrites().filter(write => write.op === 'update')
    expect(updates.length).toBeGreaterThan(0)
    for (const write of updates) expect(Object.keys(write.data as object).sort()).toEqual(['exec', 'execEmail'])
  })
})
