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

import { hrClear, hrDecide, hrSubmit } from './requests'

const NOW = Date.parse('2026-12-17T06:30:00.000Z') // Thursday, IST
const HR = 'hr@example.com'
const ADMIN = 'boss@example.com'
const EMP = 'emp@example.com'
const MGR = 'mgr@example.com'
const SKIP = 'skip@example.com'
const PEER = 'peer@example.com'
const ACCOUNTS = 'accounts@example.com'
const HEAD = 'head@example.com'

const requestsOf = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('hr_requests/')).map(([, data]) => data as Record<string, any>)
const submit = (email: string, type: string, payload: Record<string, unknown>) => callAs(hrSubmit, email, { type, payload })
const decideAs = (email: string, id: string, decision: string, note?: string) => callAs(hrDecide, email, { id, decision, note })
const pendingPerson = (email: string) => ({ approver: { kind: 'person', email }, status: 'pending' })
const pendingRole = (role: string) => ({ approver: { kind: 'role', role }, status: 'pending' })

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  for (const [email, role] of [[HR, 'hr'], [ADMIN, 'admin'], [EMP, 'sales'], [MGR, 'sales'], [SKIP, 'sales'], [PEER, 'sales'], [ACCOUNTS, 'accounts'], [HEAD, 'sales']]) put(`allowlist/${email}`, { role })
  put('hr_employees/E1', { name: 'Emp One', email: EMP, managerEmpId: 'M1', managerEmail: MGR, joinDate: '2026-01-01', status: 'confirmed' })
  put('hr_employees/M1', { name: 'Mgr One', email: MGR, managerEmpId: 'S1', managerEmail: SKIP, joinDate: '2025-01-01', status: 'confirmed' })
  put('hr_employees/S1', { name: 'Skip One', email: SKIP, joinDate: '2024-01-01', status: 'confirmed' })
  put('hr_employees/P1', { name: 'Peer One', email: PEER, managerEmail: 'other@example.com', joinDate: '2026-07-01', status: 'probation', probationEnd: '2026-12-31' })
  put('shared_documents/hr_settings', { doc: { holidays: [{ date: '2026-12-25', name: 'Christmas' }], departments: [{ id: 'it', name: 'IT', headEmail: HEAD }] } })
  put('shared_documents/access', { doc: { users: [{ email: ACCOUNTS, roleId: 'accounts' }, { email: PEER, roleId: 'sales' }] } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('hrSubmit: auth and validation', () => {
  it('rejects signed-out, unverified and uninvited callers', async () => {
    expect(await codeOf(callAs(hrSubmit, null, { type: 'leave' }))).toBe('unauthenticated')
    expect(await codeOf(callAs(hrSubmit, EMP, { type: 'leave' }, false))).toBe('unauthenticated')
    expect(await codeOf(callAs(hrSubmit, 'nobody@example.com', { type: 'leave' }))).toBe('permission-denied')
  })

  it.each([undefined, 'holiday', 'LEAVE', 3])('unknown type %j → invalid-argument', async type => {
    expect(await codeOf(callAs(hrSubmit, EMP, { type, payload: {} }))).toBe('invalid-argument')
  })

  it('a caller without an employee record cannot file own requests', async () => {
    expect(await codeOf(submit(ACCOUNTS, 'leave', { leaveTypeId: 'casual', from: '2026-12-21', to: '2026-12-21' }))).toBe('failed-precondition')
  })

  it.each([
    ['unknown leave type', { leaveTypeId: 'beach', from: '2026-12-21', to: '2026-12-21' }],
    ['bad from date', { leaveTypeId: 'casual', from: '21/12/2026', to: '2026-12-21' }],
    ['missing to date', { leaveTypeId: 'casual', from: '2026-12-21' }],
    ['to before from', { leaveTypeId: 'casual', from: '2026-12-22', to: '2026-12-21' }],
  ])('leave: %s → invalid-argument', async (_label, payload) => {
    expect(await codeOf(submit(EMP, 'leave', payload))).toBe('invalid-argument')
  })

  it.each([0, -5, '100', Number.NaN, 1e8 + 1, undefined])('advance amount %j → invalid-argument', async amount => {
    expect(await codeOf(submit(EMP, 'advance', { amount }))).toBe('invalid-argument')
  })

  it('advance instalments are clamped to 1..36 and amount rounded to paise', async () => {
    await submit(EMP, 'advance', { amount: 1000.456, instalments: 99 })
    await submit(EMP, 'advance', { amount: 1000, instalments: 0 })
    expect(requestsOf().map(item => [item.payload.amount, item.payload.instalments])).toEqual(expect.arrayContaining([[1000.46, 36], [1000, 1]]))
  })
})

describe('hrSubmit: leave', () => {
  it('creates a pending request with manager then HR, and the manager in approverEmails', async () => {
    const result = await submit(EMP, 'leave', { leaveTypeId: 'casual', from: '2026-12-21', to: '2026-12-22', reason: 'family' })
    expect(result).toEqual({ id: expect.any(String), status: 'pending' })
    const stored = get(`hr_requests/${result.id}`)!
    expect(stored).toMatchObject({ id: result.id, type: 'leave', employeeEmail: EMP, status: 'pending', approverEmails: [MGR], createdAt: NOW })
    expect(stored.steps).toEqual([pendingPerson(MGR), pendingRole('hr')])
    expect(stored.payload).toEqual({ empId: 'E1', leaveTypeId: 'casual', from: '2026-12-21', to: '2026-12-22', halfDay: false, days: 2, reason: 'family' })
  })

  it('weekly offs and holidays inside the range are not counted', async () => {
    const { id } = await submit(EMP, 'leave', { leaveTypeId: 'casual', from: '2026-12-24', to: '2026-12-28' })
    expect(get(`hr_requests/${id}`)!.payload.days).toBe(3)
  })

  it('half day applies only to a single date', async () => {
    const one = await submit(EMP, 'leave', { leaveTypeId: 'casual', from: '2026-12-21', to: '2026-12-21', halfDay: true })
    const range = await submit(EMP, 'leave', { leaveTypeId: 'sick', from: '2026-12-29', to: '2026-12-30', halfDay: true })
    expect(get(`hr_requests/${one.id}`)!.payload).toMatchObject({ halfDay: true, days: 0.5 })
    expect(get(`hr_requests/${range.id}`)!.payload).toMatchObject({ halfDay: false, days: 2 })
  })

  it('a range with no working days is refused', async () => {
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'casual', from: '2026-12-27', to: '2026-12-27' }))).toBe('failed-precondition')
  })

  it('overlap with a pending or approved leave is refused; a rejected one or an adjacent range is fine', async () => {
    put('hr_requests/old', { type: 'leave', employeeEmail: EMP, status: 'pending', payload: { leaveTypeId: 'sick', from: '2026-12-21', to: '2026-12-22', days: 2 } })
    put('hr_requests/gone', { type: 'leave', employeeEmail: EMP, status: 'rejected', payload: { leaveTypeId: 'sick', from: '2026-12-23', to: '2026-12-23', days: 1 } })
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'casual', from: '2026-12-22', to: '2026-12-23' }))).toBe('failed-precondition')
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'casual', from: '2026-12-20', to: '2026-12-21' }))).toBe('failed-precondition')
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'casual', from: '2026-12-23', to: '2026-12-23' }))).toBe('resolved')
  })

  it("another employee's leave on the same dates does not overlap", async () => {
    put('hr_requests/other', { type: 'leave', employeeEmail: PEER, status: 'approved', payload: { leaveTypeId: 'casual', from: '2026-12-21', to: '2026-12-21', days: 1 } })
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'casual', from: '2026-12-21', to: '2026-12-21' }))).toBe('resolved')
  })

  it('balance: paid leave beyond the accrued balance is refused, exactly the balance is allowed', async () => {
    // Joined 1 Jan: 12 casual days accrued by December; 11 already taken this year.
    put('hr_requests/taken', { type: 'leave', employeeEmail: EMP, status: 'approved', payload: { leaveTypeId: 'casual', from: '2026-03-02', to: '2026-03-16', days: 11 } })
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'casual', from: '2026-12-21', to: '2026-12-22' }))).toBe('failed-precondition')
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'casual', from: '2026-12-21', to: '2026-12-21' }))).toBe('resolved')
  })

  it('pending requests of the same type count against the balance; other types and other years do not', async () => {
    put('hr_requests/p', { type: 'leave', employeeEmail: EMP, status: 'pending', payload: { leaveTypeId: 'casual', from: '2026-02-02', to: '2026-02-13', days: 12 } })
    put('hr_requests/s', { type: 'leave', employeeEmail: EMP, status: 'approved', payload: { leaveTypeId: 'sick', from: '2026-04-01', to: '2026-04-12', days: 12 } })
    put('hr_requests/y', { type: 'leave', employeeEmail: EMP, status: 'approved', payload: { leaveTypeId: 'sick', from: '2025-04-01', to: '2025-04-12', days: 12 } })
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'casual', from: '2026-12-21', to: '2026-12-21' }))).toBe('failed-precondition')
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'earned', from: '2026-12-21', to: '2026-12-21' }))).toBe('resolved')
  })

  it('an unpaid leave type is not limited by balance', async () => {
    put('shared_documents/hr_settings', { doc: { leaveTypes: [{ id: 'lop', name: 'Unpaid', perYear: 0, accrual: 'yearly', carryForwardCap: 0, paid: false }] } })
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'lop', from: '2026-12-21', to: '2026-12-24' }))).toBe('resolved')
  })
})

describe('hrSubmit: other types and chains', () => {
  it('resignation: manager then HR', async () => {
    const { id } = await submit(EMP, 'resignation', { reason: 'moving', lastWorkingDay: '2027-01-15' })
    expect(get(`hr_requests/${id}`)).toMatchObject({ steps: [pendingPerson(MGR), pendingRole('hr')], approverEmails: [MGR], payload: { empId: 'E1', reason: 'moving', lastWorkingDay: '2027-01-15' } })
  })

  it('employee without a manager goes straight to HR with an empty approverEmails', async () => {
    const { id } = await submit(SKIP, 'reimbursement', { amount: 500, description: 'Taxi' })
    expect(get(`hr_requests/${id}`)).toMatchObject({ steps: [pendingRole('hr')], approverEmails: [] })
  })

  it('requisition: needs HR or someone with reports; chain HR then admin; title required', async () => {
    expect(await codeOf(submit(EMP, 'requisition', { title: 'Sales exec' }))).toBe('permission-denied')
    expect(await codeOf(submit(MGR, 'requisition', { title: '  ' }))).toBe('invalid-argument')
    const { id } = await submit(MGR, 'requisition', { title: 'Sales exec', openings: 500 })
    expect(get(`hr_requests/${id}`)).toMatchObject({ steps: [pendingRole('hr'), pendingRole('admin')], approverEmails: [], payload: { title: 'Sales exec', openings: 100 } })
  })

  it('probation: only HR or the manager; outcome validated; terminate needs a last working day', async () => {
    expect(await codeOf(submit(PEER, 'probation', { empId: 'E1', outcome: 'confirm' }))).toBe('permission-denied')
    expect(await codeOf(submit(MGR, 'probation', { empId: 'E404', outcome: 'confirm' }))).toBe('invalid-argument')
    expect(await codeOf(submit(MGR, 'probation', { empId: 'E1', outcome: 'promote' }))).toBe('invalid-argument')
    expect(await codeOf(submit(MGR, 'probation', { empId: 'E1', outcome: 'terminate' }))).toBe('invalid-argument')
  })

  it("probation by the manager: the manager's own step is approved as Proposed; HR is next", async () => {
    const { id, status } = await submit(MGR, 'probation', { empId: 'E1', outcome: 'extend', extendDays: 1000 })
    const stored = get(`hr_requests/${id}`)!
    expect(status).toBe('pending')
    expect(stored.steps[0]).toMatchObject({ approver: { kind: 'person', email: MGR }, status: 'approved', actedBy: MGR, note: 'Proposed' })
    expect(stored.steps[1]).toEqual(pendingRole('hr'))
    expect(stored.approverEmails).toEqual([])
    expect(stored.payload).toMatchObject({ outcome: 'extend', extendDays: 365 })
  })

  it('revision: manager (auto-approved), skip-level, HR, admin; structure validated', async () => {
    expect(await codeOf(submit(MGR, 'revision', { empId: 'E1', effectiveDate: '2027-01-01', structure: { basic: 0 } }))).toBe('invalid-argument')
    expect(await codeOf(submit(MGR, 'revision', { empId: 'E1', effectiveDate: 'soon', structure: { basic: 10 } }))).toBe('invalid-argument')
    const { id } = await submit(MGR, 'revision', { empId: 'E1', effectiveDate: '2027-01-01', structure: { basic: 30000, hra: 12000, allowances: [{ name: 'Travel', amount: 2000 }, { name: '', amount: 5 }], epf: true } })
    const stored = get(`hr_requests/${id}`)!
    expect(stored.steps.map((step: { approver: unknown; status: string }) => [step.approver, step.status])).toEqual([
      [{ kind: 'person', email: MGR }, 'approved'], [{ kind: 'person', email: SKIP }, 'pending'], [{ kind: 'role', role: 'hr' }, 'pending'], [{ kind: 'role', role: 'admin' }, 'pending'],
    ])
    expect(stored.approverEmails).toEqual([SKIP])
    expect(stored.payload.structure).toEqual({ basic: 30000, hra: 12000, allowances: [{ name: 'Travel', amount: 2000 }], epf: true, esi: false, pt: false, tds: false })
  })

  it('a manager submitting their own leave never approves their own step', async () => {
    const { id } = await submit(MGR, 'leave', { leaveTypeId: 'casual', from: '2026-12-21', to: '2026-12-21' })
    expect(get(`hr_requests/${id}`)!.steps).toEqual([pendingPerson(SKIP), pendingRole('hr')])
  })
})

describe('hrDecide', () => {
  const seedRequest = (id: string, extra: Record<string, unknown> = {}) => put(`hr_requests/${id}`, {
    id, type: 'leave', employeeEmail: EMP, status: 'pending', steps: [pendingPerson(MGR), pendingRole('hr')], approverEmails: [MGR], payload: { empId: 'E1', from: '2026-12-21', to: '2026-12-21', leaveTypeId: 'casual', days: 1 }, createdAt: NOW, ...extra,
  })

  it('validates input', async () => {
    expect(await codeOf(decideAs(MGR, '', 'approve'))).toBe('invalid-argument')
    expect(await codeOf(decideAs(MGR, 'R1', 'maybe'))).toBe('invalid-argument')
    expect(await codeOf(decideAs(MGR, 'R404', 'approve'))).toBe('not-found')
  })

  it('only the current approver may act; HR cannot skip the manager step', async () => {
    seedRequest('R1')
    for (const email of [PEER, SKIP, HR]) expect(await codeOf(decideAs(email, 'R1', 'approve'))).toBe('failed-precondition')
    expect(await codeOf(decideAs(EMP, 'R1', 'approve'))).toBe('failed-precondition')
    expect(get('hr_requests/R1')!.steps[0].status).toBe('pending')
  })

  it('manager approves → HR step is next and approverEmails empties; HR approves → approved', async () => {
    seedRequest('R1')
    expect(await decideAs(MGR, 'R1', 'approve', '  ok  ')).toEqual({ status: 'pending' })
    expect(get('hr_requests/R1')).toMatchObject({ status: 'pending', approverEmails: [], updatedAt: NOW })
    expect(get('hr_requests/R1')!.steps[0]).toMatchObject({ status: 'approved', actedBy: MGR, actedAt: NOW, note: 'ok' })
    expect(await codeOf(decideAs(MGR, 'R1', 'approve'))).toBe('failed-precondition')
    expect(await decideAs(HR, 'R1', 'approve')).toEqual({ status: 'approved' })
  })

  it('role step for hr: admin may act; a non-HR may not', async () => {
    seedRequest('R1', { steps: [{ ...pendingPerson(MGR), status: 'approved' }, pendingRole('hr')], approverEmails: [] })
    expect(await codeOf(decideAs(MGR, 'R1', 'approve'))).toBe('failed-precondition')
    expect(await decideAs(ADMIN, 'R1', 'approve')).toEqual({ status: 'approved' })
  })

  it('role step for admin: HR may not, admin may', async () => {
    seedRequest('R1', { type: 'requisition', steps: [{ ...pendingRole('hr'), status: 'approved' }, pendingRole('admin')], approverEmails: [], payload: { title: 'x' } })
    expect(await codeOf(decideAs(HR, 'R1', 'approve'))).toBe('failed-precondition')
    expect(await decideAs(ADMIN, 'R1', 'approve')).toEqual({ status: 'approved' })
  })

  it('reject closes the request; later decisions are refused', async () => {
    seedRequest('R1')
    expect(await decideAs(MGR, 'R1', 'reject', 'no cover')).toEqual({ status: 'rejected' })
    expect(get('hr_requests/R1')).toMatchObject({ status: 'rejected', approverEmails: [] })
    expect(get('hr_requests/R1')!.steps[1].status).toBe('pending')
    expect(await codeOf(decideAs(HR, 'R1', 'approve'))).toBe('failed-precondition')
  })

  it('approving a leave has no employee side effects', async () => {
    seedRequest('R1', { steps: [{ ...pendingPerson(MGR), status: 'approved' }, pendingRole('hr')], approverEmails: [] })
    const before = structuredClone(get('hr_employees/E1'))
    await decideAs(HR, 'R1', 'approve')
    expect(get('hr_employees/E1')).toEqual(before)
    expect(get('hr_exits/E1')).toBeUndefined()
  })

  describe('side effects on final approval', () => {
    const finalStep = (type: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      seedRequest('R1', { type, payload, steps: [{ ...pendingPerson(MGR), status: 'approved' }, pendingRole('hr')], approverEmails: [], ...extra })

    it('resignation → hr_exits (notice, LWD as requested, assets listed) and employee status notice', async () => {
      put('hr_assets/A1', { email: EMP, name: 'Laptop' })
      put('hr_assets/A2', { email: PEER, name: 'Phone' })
      finalStep('resignation', { empId: 'E1', reason: 'moving', lastWorkingDay: '2027-01-10' })
      await decideAs(HR, 'R1', 'approve')
      expect(get('hr_exits/E1')).toMatchObject({ empId: 'E1', email: EMP, managerEmail: MGR, requestId: 'R1', reason: 'moving', resignedOn: '2026-12-17', noticeDays: 30, lastWorkingDay: '2027-01-10', status: 'notice', clearances: {}, assets: [{ id: 'A1', name: 'Laptop', returned: false }] })
      expect(get('hr_employees/E1')).toMatchObject({ status: 'notice', lastWorkingDay: '2027-01-10' })
    })

    it('resignation without (or with a past) last working day → resignedOn + notice days', async () => {
      finalStep('resignation', { empId: 'E1', lastWorkingDay: '2026-12-01' })
      await decideAs(HR, 'R1', 'approve')
      expect(get('hr_exits/E1')!.lastWorkingDay).toBe('2027-01-16')
    })

    it('probation employee gets the shorter probation notice; per-employee notice overrides', async () => {
      put('hr_employees/E1', { ...get('hr_employees/E1'), status: 'probation' })
      finalStep('resignation', { empId: 'E1' })
      await decideAs(HR, 'R1', 'approve')
      expect(get('hr_exits/E1')).toMatchObject({ noticeDays: 15, lastWorkingDay: '2027-01-01' })

      put('hr_employees/P1', { ...get('hr_employees/P1'), noticeDays: 7, managerEmail: MGR })
      seedRequest('R2', { type: 'resignation', employeeEmail: PEER, payload: { empId: 'P1' }, steps: [pendingRole('hr')], approverEmails: [] })
      await decideAs(HR, 'R2', 'approve')
      expect(get('hr_exits/P1')).toMatchObject({ noticeDays: 7, lastWorkingDay: '2026-12-24' })
    })

    it('resignedOn uses the submission date, not the approval date', async () => {
      finalStep('resignation', { empId: 'E1' }, { createdAt: Date.parse('2026-12-01T06:30:00.000Z') })
      await decideAs(HR, 'R1', 'approve')
      expect(get('hr_exits/E1')).toMatchObject({ resignedOn: '2026-12-01', lastWorkingDay: '2026-12-31' })
    })

    it('probation confirm → confirmed', async () => {
      finalStep('probation', { empId: 'P1', outcome: 'confirm' })
      await decideAs(HR, 'R1', 'approve')
      expect(get('hr_employees/P1')!.status).toBe('confirmed')
    })

    it('probation extend → probationEnd moves by extendDays (from today when unset)', async () => {
      finalStep('probation', { empId: 'P1', outcome: 'extend', extendDays: 30 })
      await decideAs(HR, 'R1', 'approve')
      expect(get('hr_employees/P1')).toMatchObject({ status: 'probation', probationEnd: '2027-01-30' })

      put('hr_employees/E1', { ...get('hr_employees/E1'), status: 'probation', probationEnd: undefined })
      seedRequest('R2', { type: 'probation', employeeEmail: MGR, payload: { empId: 'E1', outcome: 'extend', extendDays: 10 }, steps: [pendingRole('hr')], approverEmails: [] })
      await decideAs(HR, 'R2', 'approve')
      expect(get('hr_employees/E1')!.probationEnd).toBe('2026-12-27')
    })

    it('probation terminate → notice with the given last working day', async () => {
      finalStep('probation', { empId: 'P1', outcome: 'terminate', lastWorkingDay: '2026-12-31' })
      await decideAs(HR, 'R1', 'approve')
      expect(get('hr_employees/P1')).toMatchObject({ status: 'notice', lastWorkingDay: '2026-12-31' })
    })

    it('revision → history appended (existing kept); salary applied when effective today or earlier', async () => {
      put('hr_private/E1', { salary: { basic: 20000 }, history: [{ effectiveDate: '2026-01-01', structure: { basic: 20000 } }], pan: 'TEST' })
      finalStep('revision', { empId: 'E1', effectiveDate: '2026-12-17', structure: { basic: 25000 }, reason: 'hike' })
      await decideAs(HR, 'R1', 'approve')
      const stored = get('hr_private/E1')!
      expect(stored.history).toHaveLength(2)
      expect(stored.history[1]).toMatchObject({ effectiveDate: '2026-12-17', structure: { basic: 25000 }, requestId: 'R1', reason: 'hike' })
      expect(stored.salary).toEqual({ basic: 25000 })
      expect(stored.pan).toBe('TEST')
    })

    it('future-dated revision only appends history', async () => {
      put('hr_private/E1', { salary: { basic: 20000 } })
      finalStep('revision', { empId: 'E1', effectiveDate: '2027-04-01', structure: { basic: 25000 } })
      await decideAs(HR, 'R1', 'approve')
      expect(get('hr_private/E1')).toMatchObject({ salary: { basic: 20000 }, history: [expect.objectContaining({ effectiveDate: '2027-04-01' })] })
    })

    it('a rejected final step has no side effects', async () => {
      finalStep('resignation', { empId: 'E1' })
      await decideAs(HR, 'R1', 'reject')
      expect(get('hr_exits/E1')).toBeUndefined()
      expect(get('hr_employees/E1')!.status).toBe('confirmed')
    })
  })
})

describe('hrClear', () => {
  beforeEach(() => {
    put('hr_exits/E1', { empId: 'E1', managerEmail: MGR, status: 'notice', clearances: { it: { by: HEAD } } })
  })
  const clear = (email: string, dept: string, note?: string) => callAs(hrClear, email, { empId: 'E1', dept, note })

  it('validates input and needs an exit record', async () => {
    expect(await codeOf(callAs(hrClear, HR, { empId: 'E1' }))).toBe('invalid-argument')
    expect(await codeOf(callAs(hrClear, HR, { empId: 'P1', dept: 'hr' }))).toBe('not-found')
  })

  it("'manager': the reporting manager or HR only", async () => {
    expect(await codeOf(clear(PEER, 'manager'))).toBe('permission-denied')
    expect(await codeOf(clear(ACCOUNTS, 'manager'))).toBe('permission-denied')
    expect(await clear(MGR, 'Manager', 'handover done')).toEqual({ ok: true })
    expect(get('hr_exits/E1')!.clearances.manager).toEqual({ by: MGR, at: NOW, note: 'handover done' })
    expect(get('hr_exits/E1')!.clearances.it).toEqual({ by: HEAD })
  })

  it("'accounts' follows the allowlist role, not the access doc", async () => {
    put(`allowlist/${PEER}`, { role: 'accounts' })
    put(`allowlist/${ACCOUNTS}`, { role: 'sales' })
    expect(await clear(PEER, 'accounts')).toEqual({ ok: true })
    expect(await codeOf(clear(ACCOUNTS, 'accounts'))).toBe('permission-denied')
  })

  it("'accounts': the accounts CRM role or HR only", async () => {
    expect(await codeOf(clear(MGR, 'accounts'))).toBe('permission-denied')
    expect(await codeOf(clear(PEER, 'accounts'))).toBe('permission-denied')
    expect(await clear(ACCOUNTS, 'accounts')).toEqual({ ok: true })
    expect(await clear(HR, 'accounts')).toEqual({ ok: true })
  })

  it("'hr': HR or admin only", async () => {
    expect(await codeOf(clear(MGR, 'hr'))).toBe('permission-denied')
    expect(await codeOf(clear(ACCOUNTS, 'hr'))).toBe('permission-denied')
    expect(await clear(ADMIN, 'hr')).toEqual({ ok: true })
  })

  it('a settings department is signed by its head (matched by id or name), stored under its id', async () => {
    expect(await codeOf(clear(MGR, 'it'))).toBe('permission-denied')
    expect(await clear(HEAD, 'IT')).toEqual({ ok: true })
    expect(get('hr_exits/E1')!.clearances.it.by).toBe(HEAD)
    expect(await codeOf(clear(HR, 'facilities'))).toBe('invalid-argument')
  })
})

describe('hrSubmit: regularize (attendance fix)', () => {
  const fix = (payload: Record<string, unknown>) => submit(EMP, 'regularize', { date: '2026-12-15', in: '09:30', out: '18:30', reason: 'forgot to log in', ...payload })

  it('valid fix → pending, manager then HR, payload kept', async () => {
    const { id } = await fix({})
    expect(get(`hr_requests/${id}`)).toMatchObject({ type: 'regularize', steps: [pendingPerson(MGR), pendingRole('hr')], payload: { empId: 'E1', date: '2026-12-15', in: '09:30', out: '18:30', reason: 'forgot to log in' } })
  })

  it('today is allowed, tomorrow is not', async () => {
    expect(await codeOf(fix({ date: '2026-12-17' }))).toBe('resolved')
    expect(await codeOf(fix({ date: '2026-12-18' }))).toBe('invalid-argument')
  })

  it('window boundary: exactly maxDaysBack ok, one more day refused; window is admin-editable', async () => {
    expect(await codeOf(fix({ date: '2026-11-17' }))).toBe('resolved')
    expect(await codeOf(fix({ date: '2026-11-16' }))).toBe('failed-precondition')
    put('shared_documents/hr_settings', { doc: { regularize: { enabled: true, maxDaysBack: 2 } } })
    expect(await codeOf(fix({ date: '2026-12-14' }))).toBe('failed-precondition')
  })

  it('before joining is refused', async () => {
    put('hr_employees/E1', { ...get('hr_employees/E1'), joinDate: '2026-12-16' })
    expect(await codeOf(fix({ date: '2026-12-15' }))).toBe('invalid-argument')
  })

  it.each([['9:30', '18:30'], ['09:30', '24:00'], ['09:60', '18:30'], ['', '18:30'], ['0930', '1830']])('bad times in=%j out=%j → invalid-argument', async (inTime, out) => {
    expect(await codeOf(fix({ in: inTime, out }))).toBe('invalid-argument')
  })

  it('out must be after in', async () => {
    expect(await codeOf(fix({ in: '18:30', out: '09:30' }))).toBe('invalid-argument')
    expect(await codeOf(fix({ in: '09:30', out: '09:30' }))).toBe('invalid-argument')
  })

  it('a reason is required', async () => {
    expect(await codeOf(fix({ reason: '   ' }))).toBe('invalid-argument')
  })

  it('a pending fix for the same date blocks another; a rejected one does not', async () => {
    put('hr_requests/X', { type: 'regularize', employeeEmail: EMP, status: 'rejected', payload: { date: '2026-12-15' } })
    expect(await codeOf(fix({}))).toBe('resolved')
    expect(await codeOf(fix({}))).toBe('failed-precondition')
  })

  it('a locked day is refused', async () => {
    put('hr_attendance/E1_2026-12-15', { empId: 'E1', date: '2026-12-15', status: 'absent', locked: true })
    expect(await codeOf(fix({}))).toBe('failed-precondition')
  })

  it('switched off → failed-precondition', async () => {
    put('shared_documents/hr_settings', { doc: { regularize: { enabled: false } } })
    expect(await codeOf(fix({}))).toBe('failed-precondition')
  })

  it('approval writes the day as an HR correction with the request id; email/managerEmail kept', async () => {
    put('hr_attendance/E1_2026-12-15', { empId: 'E1', date: '2026-12-15', status: 'absent', paid: 0, source: 'auto' })
    const { id } = await fix({})
    await decideAs(MGR, id, 'approve')
    expect(get('hr_attendance/E1_2026-12-15')!.status).toBe('absent')
    await decideAs(HR, id, 'approve')
    expect(get('hr_attendance/E1_2026-12-15')).toMatchObject({ empId: 'E1', date: '2026-12-15', status: 'present', minutes: 540, paid: 1, source: 'hr', email: EMP, managerEmail: MGR, correction: { by: HR, at: NOW, reason: 'forgot to log in', requestId: id } })
  })

  it('if payroll locked the day after submission, approval is refused and nothing changes', async () => {
    const { id } = await fix({})
    await decideAs(MGR, id, 'approve')
    put('hr_attendance/E1_2026-12-15', { empId: 'E1', date: '2026-12-15', status: 'absent', locked: true })
    expect(await codeOf(decideAs(HR, id, 'approve'))).toBe('failed-precondition')
    expect(get(`hr_requests/${id}`)!.status).toBe('pending')
    expect(get('hr_attendance/E1_2026-12-15')).toMatchObject({ status: 'absent', locked: true })
  })

  it('rejection writes no attendance', async () => {
    const { id } = await fix({})
    await decideAs(MGR, id, 'reject')
    expect(get('hr_attendance/E1_2026-12-15')).toBeUndefined()
  })
})

describe('hrSubmit: comp-off', () => {
  beforeEach(() => {
    put('shared_documents/hr_settings', { doc: { holidays: [{ date: '2026-12-03', name: 'Test holiday' }, { date: '2026-12-25', name: 'Christmas' }] } })
  })
  const claim = (payload: Record<string, unknown>, email = EMP) => submit(email, 'compoff', { date: '2026-12-13', reason: 'site event', ...payload })

  it('a past Sunday or holiday can be claimed; chain manager then HR', async () => {
    const { id } = await claim({})
    expect(get(`hr_requests/${id}`)).toMatchObject({ type: 'compoff', steps: [pendingPerson(MGR), pendingRole('hr')], payload: { empId: 'E1', date: '2026-12-13', halfDay: false } })
    expect(await codeOf(claim({ date: '2026-12-03' }))).toBe('resolved')
  })

  it('a normal working day is refused', async () => {
    expect(await codeOf(claim({ date: '2026-12-16' }))).toBe('failed-precondition')
  })

  it('a future date is refused', async () => {
    expect(await codeOf(claim({ date: '2026-12-20' }))).toBe('invalid-argument')
    expect(await codeOf(claim({ date: '2026-12-25' }))).toBe('invalid-argument')
  })

  it('claim window boundary (default 30 days; admin-editable)', async () => {
    expect(await codeOf(claim({ date: '2026-11-15' }))).toBe('failed-precondition')
    expect(await codeOf(claim({ date: '2026-11-22' }))).toBe('resolved')
    put('shared_documents/hr_settings', { doc: { compOff: { claimWindowDays: 3 } } })
    expect(await codeOf(claim({ date: '2026-12-13' }))).toBe('failed-precondition')
  })

  it('duplicate claim for the same date is refused unless the earlier one was rejected', async () => {
    put('hr_requests/X', { type: 'compoff', employeeEmail: EMP, status: 'rejected', payload: { date: '2026-12-13' } })
    expect(await codeOf(claim({}))).toBe('resolved')
    expect(await codeOf(claim({}))).toBe('failed-precondition')
  })

  it('half day refused when the policy disallows it', async () => {
    expect(await codeOf(claim({ halfDay: true }))).toBe('resolved')
    put('shared_documents/hr_settings', { doc: { compOff: { halfDayAllowed: false } } })
    expect(await codeOf(claim({ date: '2026-12-06', halfDay: true }))).toBe('failed-precondition')
  })

  it('switched off → failed-precondition, and comp-off leave is no longer a leave type', async () => {
    put('shared_documents/hr_settings', { doc: { compOff: { enabled: false } } })
    expect(await codeOf(claim({}))).toBe('failed-precondition')
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'compoff', from: '2026-12-21', to: '2026-12-21' }))).toBe('invalid-argument')
  })

  it('comp-off leave is limited to approved credits (half-day claims count 0.5)', async () => {
    put('hr_requests/C1', { type: 'compoff', employeeEmail: EMP, status: 'approved', payload: { date: '2026-12-06' } })
    put('hr_requests/C2', { type: 'compoff', employeeEmail: EMP, status: 'approved', payload: { date: '2026-12-13', halfDay: true } })
    put('hr_requests/C3', { type: 'compoff', employeeEmail: EMP, status: 'pending', payload: { date: '2026-11-29' } })
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'compoff', from: '2026-12-21', to: '2026-12-22' }))).toBe('failed-precondition')
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'compoff', from: '2026-12-21', to: '2026-12-21' }))).toBe('resolved')
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'compoff', from: '2026-12-22', to: '2026-12-22', halfDay: true }))).toBe('resolved')
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'compoff', from: '2026-12-23', to: '2026-12-23', halfDay: true }))).toBe('failed-precondition')
  })

  it('without any credit, comp-off leave is refused', async () => {
    expect(await codeOf(submit(EMP, 'leave', { leaveTypeId: 'compoff', from: '2026-12-21', to: '2026-12-21' }))).toBe('failed-precondition')
  })
})

describe('revision with designation / department', () => {
  it('kept in the payload on submit, applied to the employee only on final approval with history', async () => {
    put('hr_employees/E1', { ...get('hr_employees/E1'), designation: 'Executive', department: 'Sales' })
    const { id } = await submit(MGR, 'revision', { empId: 'E1', effectiveDate: '2027-04-01', structure: { basic: 30000 }, designation: 'Senior Executive', department: 'Marketing' })
    expect(get(`hr_requests/${id}`)!.payload).toMatchObject({ designation: 'Senior Executive', department: 'Marketing' })
    expect(get('hr_employees/E1')).toMatchObject({ designation: 'Executive', department: 'Sales' })
    await decideAs(SKIP, id, 'approve')
    await decideAs(HR, id, 'approve')
    expect(get('hr_employees/E1')).toMatchObject({ designation: 'Executive', department: 'Sales' })
    await decideAs(ADMIN, id, 'approve')
    expect(get('hr_employees/E1')).toMatchObject({ designation: 'Senior Executive', department: 'Marketing' })
    expect(get('hr_private/E1')!.history[0]).toMatchObject({ designation: 'Senior Executive', previousDesignation: 'Executive', department: 'Marketing', previousDepartment: 'Sales' })
  })

  it('a rejected revision changes nothing; a revision without designation leaves it alone', async () => {
    put('hr_employees/E1', { ...get('hr_employees/E1'), designation: 'Executive' })
    const { id } = await submit(MGR, 'revision', { empId: 'E1', effectiveDate: '2027-04-01', structure: { basic: 30000 }, designation: 'Lead' })
    await decideAs(SKIP, id, 'reject')
    expect(get('hr_employees/E1')!.designation).toBe('Executive')
    const second = await submit(MGR, 'revision', { empId: 'E1', effectiveDate: '2027-04-01', structure: { basic: 30000 } })
    for (const email of [SKIP, HR, ADMIN]) await decideAs(email, second.id, 'approve')
    expect(get('hr_employees/E1')!.designation).toBe('Executive')
  })
})

describe('hrSubmit: incentive', () => {
  const grant = (email: string, payload: Record<string, unknown> = {}) => submit(email, 'incentive', { empId: 'E1', month: '2026-11', amount: 15000, note: 'Q3 sales', ...payload })

  it('only HR or admin can enter one', async () => {
    for (const email of [EMP, MGR, ACCOUNTS]) expect(await codeOf(grant(email))).toBe('permission-denied')
  })

  it.each([['bad month', { month: '2026-13' }], ['month format', { month: '11-2026' }], ['zero amount', { amount: 0 }], ['negative amount', { amount: -1 }], ['unknown employee', { empId: 'E404' }]])('%s → invalid-argument', async (_label, payload) => {
    expect(await codeOf(grant(HR, payload))).toBe('invalid-argument')
  })

  it('HR entry waits for an admin (chain: admin); HR cannot approve that step, admin can', async () => {
    const { id, status } = await grant(HR)
    expect(status).toBe('pending')
    expect(get(`hr_requests/${id}`)).toMatchObject({ steps: [pendingRole('admin')], approverEmails: [], approverRoles: [], payload: { empId: 'E1', month: '2026-11', amount: 15000, label: 'Incentive', note: 'Q3 sales' } })
    expect(await codeOf(decideAs(HR, id, 'approve'))).toBe('failed-precondition')
    expect(await decideAs(ADMIN, id, 'approve')).toEqual({ status: 'approved' })
  })

  it('an admin entry approves its own admin step', async () => {
    const { id, status } = await grant(ADMIN)
    expect(status).toBe('approved')
    expect(get(`hr_requests/${id}`)!.steps[0]).toMatchObject({ status: 'approved', actedBy: ADMIN, note: 'Entered by admin' })
  })

  it('label defaults to the settings label', async () => {
    put('shared_documents/hr_settings', { doc: { incentives: { label: 'Sales bonus' } } })
    const { id } = await grant(HR)
    expect(get(`hr_requests/${id}`)!.payload.label).toBe('Sales bonus')
  })

  it('switched off → failed-precondition', async () => {
    put('shared_documents/hr_settings', { doc: { incentives: { enabled: false } } })
    expect(await codeOf(grant(ADMIN))).toBe('failed-precondition')
  })
})

describe('configurable approval chains', () => {
  const chains = (approvalChains: Record<string, unknown>) => put('shared_documents/hr_settings', { doc: { approvalChains } })
  const leave = (email = EMP) => submit(email, 'leave', { leaveTypeId: 'casual', from: '2026-12-21', to: '2026-12-21' })

  it('role:<id> step: approverRoles names the role; only that CRM role approves (not HR, not admin)', async () => {
    chains({ leave: ['role:accounts', 'hr'] })
    const { id } = await leave()
    expect(get(`hr_requests/${id}`)).toMatchObject({ steps: [pendingRole('accounts'), pendingRole('hr')], approverEmails: [], approverRoles: ['accounts'] })
    for (const email of [HR, ADMIN, MGR, PEER]) expect(await codeOf(decideAs(email, id, 'approve'))).toBe('failed-precondition')
    expect(await decideAs(ACCOUNTS, id, 'approve')).toEqual({ status: 'pending' })
    expect(get(`hr_requests/${id}`)).toMatchObject({ approverRoles: [], approverEmails: [] })
    expect(await decideAs(HR, id, 'approve')).toEqual({ status: 'approved' })
  })

  it('approverRoles / approverEmails follow the current step across transitions and clear on close', async () => {
    chains({ leave: ['manager', 'role:accounts', 'hr'] })
    const { id } = await leave()
    expect(get(`hr_requests/${id}`)).toMatchObject({ approverEmails: [MGR], approverRoles: [] })
    await decideAs(MGR, id, 'approve')
    expect(get(`hr_requests/${id}`)).toMatchObject({ approverEmails: [], approverRoles: ['accounts'] })
    await decideAs(ACCOUNTS, id, 'reject')
    expect(get(`hr_requests/${id}`)).toMatchObject({ status: 'rejected', approverEmails: [], approverRoles: [] })
  })

  it('managersManager step and order are honoured', async () => {
    chains({ advance: ['hr', 'managersManager', 'manager'] })
    const { id } = await submit(EMP, 'advance', { amount: 1000 })
    expect(get(`hr_requests/${id}`)!.steps.map((step: { approver: unknown }) => step.approver)).toEqual([{ kind: 'role', role: 'hr' }, { kind: 'person', email: SKIP }, { kind: 'person', email: MGR }])
  })

  it('invalid entries are dropped; an all-invalid chain falls back to the default', async () => {
    chains({ leave: ['bogus', 'role:', 'role:bad id', 'hr'], advance: ['nope'] })
    const first = await leave()
    expect(get(`hr_requests/${first.id}`)!.steps).toEqual([pendingRole('hr')])
    const second = await submit(EMP, 'advance', { amount: 1000 })
    expect(get(`hr_requests/${second.id}`)!.steps).toEqual([pendingPerson(MGR), pendingRole('hr')])
  })

  it('a chain that resolves to nobody (manager only, no manager) goes to HR instead of approving itself', async () => {
    chains({ reimbursement: ['manager'] })
    const { id, status } = await submit(SKIP, 'reimbursement', { amount: 500 })
    expect(status).toBe('pending')
    expect(get(`hr_requests/${id}`)!.steps).toEqual([pendingRole('hr')])
  })

  it('a role step is approved by whoever holds that role on the allowlist, even if the access doc says otherwise', async () => {
    chains({ leave: ['role:accounts'] })
    put(`allowlist/${PEER}`, { role: 'accounts' })
    const { id } = await leave()
    expect(await decideAs(PEER, id, 'approve')).toEqual({ status: 'approved' })
  })

  it('the access doc alone does not grant a role step when the allowlist role differs', async () => {
    chains({ leave: ['role:accounts'] })
    put(`allowlist/${ACCOUNTS}`, { role: 'sales' })
    const { id } = await leave()
    expect(await codeOf(decideAs(ACCOUNTS, id, 'approve'))).toBe('failed-precondition')
  })
})
