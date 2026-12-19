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

describe('hrOffboard callable', () => {
  it('HR only; email required; never yourself or the owner', async () => {
    expect(await codeOf(callAs(hrOffboard, EMP, { email: EMP }))).toBe('permission-denied')
    expect(await codeOf(callAs(hrOffboard, HR, {}))).toBe('invalid-argument')
    expect(await codeOf(callAs(hrOffboard, HR, { email: ' HR@example.com ' }))).toBe('failed-precondition')
    expect(await codeOf(callAs(hrOffboard, HR, { email: 'info@sterlitee.com' }))).toBe('failed-precondition')
    expect(get(`allowlist/${EMP}`)).toBeDefined()
  })

  it('offboards by (case-insensitive) email', async () => {
    const result = await callAs(hrOffboard, HR, { email: 'Emp@Example.com' })
    expect(result).toMatchObject({ email: EMP, reassignedTo: 'Mgr', alreadyExited: false })
  })
})

describe('offboardEmployee', () => {
  it('disables the account and ends sessions, removes the allowlist entry, deactivates access keeping other override keys', async () => {
    await offboardEmployee(fake.db as never, { email: EMP })
    expect(fake.auth.users.get(EMP)!.disabled).toBe(true)
    expect(fake.auth.revoked).toEqual(['u1'])
    expect(get(`allowlist/${EMP}`)).toBeUndefined()
    expect(get('shared_documents/access')!.doc.overrides[EMP]).toEqual({ roleId: 'sales', note: 'keep', status: 'Deactivated' })
    expect(get('shared_documents/access')!.doc.users).toEqual([{ email: EMP, roleId: 'sales' }])
  })

  it('marks the employee and the exit record exited, keeping the last working day', async () => {
    await offboardEmployee(fake.db as never, { email: EMP })
    expect(get('hr_employees/E1')).toMatchObject({ status: 'exited', exitedAt: NOW, lastWorkingDay: '2026-12-17' })
    expect(get('hr_exits/E1')).toMatchObject({ status: 'exited', exitedAt: NOW, clearances: { hr: { by: HR } } })
  })

  it('without a last working day it becomes today; without an exit record none is created', async () => {
    put('hr_employees/E1', { ...get('hr_employees/E1'), lastWorkingDay: '' })
    fake.docs.delete('hr_exits/E1')
    await offboardEmployee(fake.db as never, { email: EMP })
    expect(get('hr_employees/E1')!.lastWorkingDay).toBe('2026-12-17')
    expect(get('hr_exits/E1')).toBeUndefined()
  })

  it('hands open work to the manager and leaves closed work alone', async () => {
    const result = await offboardEmployee(fake.db as never, { email: EMP })
    expect(result.moved).toEqual({ leads: 1, deals: 1, visits: 2, tasks: 2 })
    expect([execOf('leads', 'L1'), execOf('leads', 'L2'), execOf('leads', 'L3'), execOf('leads', 'L4')]).toEqual(['Mgr', 'Emp', 'Other', 'Emp'])
    expect([execOf('deals', 'D1'), execOf('deals', 'D2')]).toEqual(['Mgr', 'Emp'])
    expect([execOf('visits', 'V1'), execOf('visits', 'V2'), execOf('visits', 'V3')]).toEqual(['Mgr', 'Mgr', 'Emp'])
    expect([execOf('tasks', 'T1'), execOf('tasks', 'T2'), execOf('tasks', 'T3')]).toEqual(['Mgr', 'Mgr', 'Emp'])
    expect([emailOf('leads', 'L1'), emailOf('leads', 'L2'), emailOf('leads', 'L3')]).toEqual([MGR, EMP, 'other@example.com'])
  })

  it('an explicit reassignTo wins over the manager', async () => {
    put('shared_documents/access', { doc: { users: [{ name: 'Someone', email: 'someone@example.com', roleId: 'sales', status: 'Active' }], overrides: {} }, updatedAt: 'old' })
    const result = await offboardEmployee(fake.db as never, { email: EMP, reassignTo: ' Someone ' })
    expect(result.reassignedTo).toBe('Someone')
    expect(execOf('leads', 'L1')).toBe('Someone')
    expect(emailOf('leads', 'L1')).toBe('someone@example.com')
  })

  it('final lead statuses come from lead_settings when configured', async () => {
    put('shared_documents/lead_settings', { doc: { statuses: [{ id: 'pre-fresh', isFinal: true }, { id: 'sm-sold' }] } })
    const result = await offboardEmployee(fake.db as never, { email: EMP })
    expect(execOf('leads', 'L1')).toBe('Emp')
    expect(execOf('leads', 'L2')).toBe('Mgr')
    expect(result.moved.leads).toBe(2)
  })

  it('closed deals are the stages the admin flagged closed, even when renamed', async () => {
    put('shared_documents/crm_settings', { doc: { lists: { dealStages: [{ id: 'Possession', label: 'Handed over', active: true, closed: false }, { id: 'Negotiation', label: 'Negotiation', active: true, closed: true }] } } })
    const result = await offboardEmployee(fake.db as never, { email: EMP })
    expect(execOf('deals', 'D1')).toBe('Emp')
    expect(execOf('deals', 'D2')).toBe('Mgr')
    expect(result.moved.deals).toBe(1)
  })

  it('a manager known only by managerEmail still receives the open work', async () => {
    put('hr_employees/E1', { ...get('hr_employees/E1'), managerEmpId: undefined })
    const result = await offboardEmployee(fake.db as never, { email: EMP })
    expect(result.reassignedTo).toBe('Mgr')
    expect(execOf('leads', 'L1')).toBe('Mgr')
  })

  it('no manager and no reassignTo: nothing is moved, but the account is still closed', async () => {
    put('hr_employees/E1', { ...get('hr_employees/E1'), managerEmpId: undefined, managerEmail: undefined })
    const result = await offboardEmployee(fake.db as never, { email: EMP })
    expect(result.moved).toEqual({ leads: 0, deals: 0, tasks: 0, visits: 0 })
    expect(get(`allowlist/${EMP}`)).toBeUndefined()
    expect(get('hr_employees/E1')!.status).toBe('exited')
  })

  it('is idempotent: a second run moves nothing, rewrites no shared document and reports alreadyExited', async () => {
    await offboardEmployee(fake.db as never, { email: EMP })
    const snapshot = structuredClone(Object.fromEntries(fake.docs))
    fake.writes.length = 0
    const again = await offboardEmployee(fake.db as never, { email: EMP })
    expect(again).toMatchObject({ alreadyExited: true, moved: { leads: 0, deals: 0, tasks: 0, visits: 0 } })
    expect(sharedWrites()).toEqual([])
    expect(Object.fromEntries(fake.docs)).toEqual(snapshot)
  })

  it('someone with no employee record (CRM-only user) is still locked out and deactivated', async () => {
    put('allowlist/crm@example.com', { role: 'sales' })
    const result = await offboardEmployee(fake.db as never, { email: 'crm@example.com' })
    expect(result).toMatchObject({ email: 'crm@example.com', reassignedTo: '', alreadyExited: false })
    expect(get('allowlist/crm@example.com')).toBeUndefined()
    expect(get('shared_documents/access')!.doc.overrides['crm@example.com']).toEqual({ status: 'Deactivated' })
  })

  it('an invitee without an Auth user is fine; other Auth errors abort before any write', async () => {
    fake.auth.users.clear()
    await expect(offboardEmployee(fake.db as never, { email: EMP })).resolves.toMatchObject({ email: EMP })
    fake.reset()
    put('allowlist/emp@example.com', { role: 'sales' })
    fake.auth.fail = new Error('auth down')
    await expect(offboardEmployee(fake.db as never, { email: EMP })).rejects.toThrow('auth down')
    expect(get('allowlist/emp@example.com')).toBeDefined()
  })

  it('refuses an empty email or the owner', async () => {
    expect(await codeOf(offboardEmployee(fake.db as never, { email: '' }))).toBe('failed-precondition')
    expect(await codeOf(offboardEmployee(fake.db as never, { email: 'Info@Sterlitee.com' }))).toBe('failed-precondition')
  })
})

describe('setAccountDisabled', () => {
  it('re-enabling does not revoke sessions', async () => {
    fake.auth.users.set(EMP, { uid: 'u1', disabled: true })
    await setAccountDisabled(EMP, false)
    expect(fake.auth.users.get(EMP)!.disabled).toBe(false)
    expect(fake.auth.revoked).toEqual([])
  })
})
