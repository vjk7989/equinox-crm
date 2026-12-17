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

import { hrFnf, hrPayrollApprove, hrPayrollCompute, monthDates, monthsLeftInYear, structureFor } from './payroll'
import { hrDecide, hrSubmit } from './requests'

const NOW = Date.parse('2026-12-17T06:30:00.000Z')
const HR = 'hr@example.com'
const EMP = 'emp@example.com'
const PEER = 'peer@example.com'
const ACCOUNTS = 'accounts@example.com'
const MONTH = '2026-11'
const SALARY = { basic: 30000, hra: 12000, allowances: [{ name: 'Special', amount: 8000 }], epf: true, esi: false, pt: true, tds: true }

const compute = (email = HR, month: unknown = MONTH) => callAs(hrPayrollCompute, email, { month })
const approve = (email = HR, month: unknown = MONTH) => callAs(hrPayrollApprove, email, { month })
const seedAttendance = (empId: string, month: string, status = 'present') => {
  for (const date of monthDates(month)) put(`hr_attendance/${empId}_${date}`, { empId, date, status, paid: status === 'absent' ? 0 : 1, minutes: 480, late: false, source: 'auto', email: EMP })
}
const slip = (month = MONTH, empId = 'E1') => get(`hr_payslips/${month}_${empId}`)

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  put(`allowlist/${HR}`, { role: 'hr' })
  put(`allowlist/${EMP}`, { role: 'sales' })
  put(`allowlist/${ACCOUNTS}`, { role: 'accounts' })
  put('shared_documents/hr_settings', { doc: { statutory: { verified: true }, entities: [{ id: 'sterlitee', name: 'Sterlitee Regal Park', address: 'Test Road' }] } })
  put('hr_employees/E1', { name: 'Emp One', email: EMP, joinDate: '2026-01-01', status: 'confirmed', designation: 'Executive' })
  put('hr_private/E1', { salary: SALARY })
  seedAttendance('E1', MONTH)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('helpers', () => {
  it('monthDates covers the whole month incl. leap February', () => {
    expect(monthDates('2026-11')).toHaveLength(30)
    expect(monthDates('2028-02').at(-1)).toBe('2028-02-29')
  })

  it('monthsLeftInYear counts the current month in an April-March year', () => {
    expect([monthsLeftInYear('2026-04'), monthsLeftInYear('2026-12'), monthsLeftInYear('2027-01'), monthsLeftInYear('2027-03')]).toEqual([12, 4, 3, 1])
  })

  it('structureFor picks the latest revision effective by month end, else the stored salary', () => {
    const data = { salary: { basic: 1 }, history: [{ effectiveDate: '2026-11-30', structure: { basic: 3 } }, { effectiveDate: '2026-06-01', structure: { basic: 2 } }, { effectiveDate: '2026-12-01', structure: { basic: 4 } }] }
    expect(structureFor(data, '2026-11')?.basic).toBe(3)
    expect(structureFor(data, '2026-05')?.basic).toBe(1)
    expect(structureFor({ salary: { basic: 0 } }, '2026-11')).toBeNull()
    expect(structureFor(undefined, '2026-11')).toBeNull()
  })
})

describe('hrPayrollCompute', () => {
  it('HR only; month must be YYYY-MM', async () => {
    expect(await codeOf(compute(EMP))).toBe('permission-denied')
    expect(await codeOf(compute(ACCOUNTS))).toBe('permission-denied')
    for (const month of ['2026-13', '2026-1', 202611, '', null]) expect(await codeOf(compute(HR, month))).toBe('invalid-argument')
  })

  it('refuses until statutory settings are verified, writing nothing', async () => {
    put('shared_documents/hr_settings', { doc: { statutory: { verified: false } } })
    expect(await codeOf(compute())).toBe('failed-precondition')
    put('shared_documents/hr_settings', { doc: {} })
    expect(await codeOf(compute())).toBe('failed-precondition')
    expect(slip()).toBeUndefined()
    expect(get(`hr_payroll_runs/${MONTH}`)).toBeUndefined()
  })

  it('refuses an approved month', async () => {
    put(`hr_payroll_runs/${MONTH}`, { month: MONTH, status: 'approved' })
    expect(await codeOf(compute())).toBe('failed-precondition')
  })

  it('writes payslips with email, empId, month and a draft run', async () => {
    const result = await compute()
    expect(result).toMatchObject({ month: MONTH, count: 1, skipped: [] })
    expect(slip()).toMatchObject({ id: `${MONTH}_E1`, employeeId: 'E1', empId: 'E1', email: EMP, name: 'Emp One', month: MONTH, runStatus: 'computed', released: false, gross: 50000, paidDays: 30, lopDays: 0 })
    expect(slip()!.deductions.map((line: { name: string }) => line.name)).toEqual(expect.arrayContaining(['EPF', 'Professional tax']))
    expect(get(`hr_payroll_runs/${MONTH}`)).toMatchObject({ month: MONTH, status: 'computed', computedAt: NOW, totals: { count: 1, gross: 50000 } })
  })

  it('employer EDLI is a contribution amount, not the PF wage', async () => {
    await compute()
    // EDLI is 0.5% of the PF wage (capped at 15,000), i.e. at most Rs. 75.
    expect(slip()!.employer.edli).toBeLessThanOrEqual(75)
  })

  it('absent days are loss of pay', async () => {
    put('hr_attendance/E1_2026-11-02', { empId: 'E1', date: '2026-11-02', status: 'absent', paid: 0, minutes: 0, late: false, source: 'auto' })
    await compute()
    expect(slip()).toMatchObject({ paidDays: 29, lopDays: 1, gross: Math.round(30000 * 29 / 30) + Math.round(12000 * 29 / 30) + Math.round(8000 * 29 / 30) })
  })

  it('a past day with no attendance record is absent; future days are paid', async () => {
    fake.docs.delete('hr_attendance/E1_2026-11-03')
    await compute()
    expect(slip()!.lopDays).toBe(1)
    await compute('hr@example.com', '2026-12')
    expect(slip('2026-12')).toMatchObject({ lopDays: expect.any(Number) })
    expect(slip('2026-12')!.paidDays).toBeGreaterThanOrEqual(14)
  })

  it('skips staff without a salary structure and excludes non-active, not-yet-joined or already-left staff', async () => {
    put('hr_employees/E2', { name: 'No Salary', email: PEER, joinDate: '2026-01-01', status: 'confirmed' })
    put('hr_employees/E3', { name: 'Left', email: 'left@example.com', joinDate: '2025-01-01', status: 'exited', lastWorkingDay: '2026-10-31' })
    put('hr_private/E3', { salary: SALARY })
    put('hr_employees/E4', { name: 'Future', email: 'f@example.com', joinDate: '2026-12-01', status: 'pre-joining' })
    put('hr_private/E4', { salary: SALARY })
    put('hr_employees/E5', { name: 'Notice', email: 'n@example.com', joinDate: '2025-01-01', status: 'notice', lastWorkingDay: '2026-10-31' })
    put('hr_private/E5', { salary: SALARY })
    const result = await compute()
    expect(result.skipped).toEqual([{ empId: 'E2', name: 'No Salary', reason: 'No salary structure' }])
    expect(result.count).toBe(1)
    for (const id of ['E2', 'E3', 'E4', 'E5']) expect(slip(MONTH, id)).toBeUndefined()
  })

  it('recompute replaces slips and deletes ones for people no longer included', async () => {
    put('hr_employees/E2', { name: 'Two', email: PEER, joinDate: '2026-01-01', status: 'confirmed' })
    put('hr_private/E2', { salary: SALARY })
    await compute()
    expect(slip(MONTH, 'E2')).toBeDefined()
    put('hr_employees/E2', { ...get('hr_employees/E2'), status: 'exited', lastWorkingDay: '2026-10-31' })
    await compute()
    expect(slip(MONTH, 'E2')).toBeUndefined()
    expect(slip()).toBeDefined()
  })

  it('includes approved unpaid claims (with ref) and recovers approved advances by instalment', async () => {
    put('hr_requests/C1', { type: 'reimbursement', employeeEmail: EMP, status: 'approved', payload: { amount: 750, description: 'Taxi' } })
    put('hr_requests/C2', { type: 'reimbursement', employeeEmail: EMP, status: 'pending', payload: { amount: 999 } })
    put('hr_requests/C3', { type: 'reimbursement', employeeEmail: EMP, status: 'approved', payload: { amount: 111, paidInRun: '2026-10' } })
    put('hr_requests/A1', { type: 'advance', employeeEmail: EMP, status: 'approved', payload: { amount: 12000, instalments: 3 } })
    await compute()
    expect(slip()!.reimbursements).toEqual([{ name: 'Taxi', amount: 750, ref: 'C1' }])
    expect(slip()!.advanceRecoveries).toEqual([{ id: 'A1', amount: 4000 }])
  })
})

describe('hrPayrollApprove', () => {
  beforeEach(() => {
    put('hr_requests/C1', { type: 'reimbursement', employeeEmail: EMP, status: 'approved', payload: { amount: 750, description: 'Taxi' } })
    put('hr_requests/A1', { type: 'advance', employeeEmail: EMP, status: 'approved', payload: { amount: 12000, instalments: 3 } })
    put('hr_attendance/E1_2026-12-01', { empId: 'E1', date: '2026-12-01', status: 'present', paid: 1, source: 'auto' })
  })

  it('HR only; needs a computed run', async () => {
    expect(await codeOf(approve(EMP))).toBe('permission-denied')
    expect(await codeOf(approve())).toBe('failed-precondition')
  })

  it('releases payslips with a PDF, locks the month attendance, pays claims and records recoveries', async () => {
    await compute()
    expect(await approve()).toEqual({ month: MONTH, status: 'approved', payslips: 1 })
    expect(slip()).toMatchObject({ runStatus: 'approved', released: true, pdfPath: `hr/E1/payslips/${MONTH}.pdf` })
    const pdf = fake.files.get(`hr/E1/payslips/${MONTH}.pdf`)!
    expect(pdf.contentType).toBe('application/pdf')
    expect(pdf.data.subarray(0, 5).toString('latin1')).toBe('%PDF-')
    expect(monthDates(MONTH).every(date => get(`hr_attendance/E1_${date}`)!.locked === true)).toBe(true)
    expect(get('hr_attendance/E1_2026-12-01')!.locked).toBeUndefined()
    expect(get('hr_requests/C1')!.payload.paidInRun).toBe(MONTH)
    expect(get('hr_requests/A1')!.payload.recoveredByMonth).toEqual({ [MONTH]: 4000 })
    expect(get(`hr_payroll_runs/${MONTH}`)).toMatchObject({ status: 'approved', approvedBy: HR, approvedAt: NOW, releasedAt: NOW, emailedAt: null })
  })

  it('is idempotent: a second approval is refused and changes nothing; the month cannot be recomputed', async () => {
    await compute()
    await approve()
    const before = structuredClone(Object.fromEntries(fake.docs))
    expect(await codeOf(approve())).toBe('failed-precondition')
    expect(await codeOf(compute())).toBe('failed-precondition')
    expect(Object.fromEntries(fake.docs)).toEqual(before)
  })

  it('next month continues the advance from what is left and does not pay the claim again', async () => {
    await compute()
    await approve()
    seedAttendance('E1', '2026-12')
    await compute(HR, '2026-12')
    expect(slip('2026-12')!.reimbursements).toEqual([])
    expect(slip('2026-12')!.advanceRecoveries).toEqual([{ id: 'A1', amount: 4000 }])
  })

  it('recomputing a draft month does not double count its own recovery', async () => {
    put('hr_requests/A1', { type: 'advance', employeeEmail: EMP, status: 'approved', payload: { amount: 12000, instalments: 3, recoveredByMonth: { '2026-10': 4000, [MONTH]: 4000 } } })
    await compute()
    expect(slip()!.advanceRecoveries).toEqual([{ id: 'A1', amount: 4000 }])
  })
})

describe('hrFnf', () => {
  beforeEach(() => {
    put('hr_exits/E1', { empId: 'E1', lastWorkingDay: '2026-11-15', resignedOn: '2026-11-01', noticeDays: 30, assets: [{ id: 'A', returned: false, recovery: 2000 }, { id: 'B', returned: true, recovery: 500 }] })
  })

  it('HR only; needs an exit with a last working day and a salary', async () => {
    expect(await codeOf(callAs(hrFnf, EMP, { empId: 'E1' }))).toBe('permission-denied')
    expect(await codeOf(callAs(hrFnf, HR, {}))).toBe('invalid-argument')
    expect(await codeOf(callAs(hrFnf, HR, { empId: 'E9' }))).toBe('not-found')
    put('hr_exits/E1', { empId: 'E1', lastWorkingDay: 'soon' })
    expect(await codeOf(callAs(hrFnf, HR, { empId: 'E1' }))).toBe('failed-precondition')
  })

  it('settles salary to the last working day, notice shortfall, unreturned assets and outstanding advances', async () => {
    put('hr_requests/A1', { type: 'advance', employeeEmail: EMP, status: 'approved', payload: { amount: 12000, recoveredByMonth: { '2026-10': 4000 } } })
    put('hr_requests/C1', { type: 'reimbursement', employeeEmail: EMP, status: 'approved', payload: { amount: 750 } })
    const result = await callAs(hrFnf, HR, { empId: 'E1' })
    const line = (list: { name: string; amount: number }[], name: string) => list.find(item => item.name === name)?.amount
    expect(line(result.earnings, 'Salary up to last working day')).toBe(25000)
    expect(line(result.earnings, 'Pending reimbursements')).toBe(750)
    expect(line(result.deductions, 'Outstanding advances')).toBe(8000)
    expect(line(result.deductions, 'Notice shortfall')).toBe(Math.round((50000 / 30) * 16))
    expect(line(result.deductions, 'Asset recoveries')).toBe(2000)
    expect(result.net).toBe(result.total - result.deductions.reduce((sum: number, item: { amount: number }) => sum + item.amount, 0))
    expect(get('hr_exits/E1')!.fnf).toMatchObject({ net: result.net, computedAt: NOW })
    expect(get('hr_exits/E1')!.assets).toHaveLength(2)
  })
})

describe('incentives through payroll', () => {
  const ADMIN = 'boss@example.com'
  const incentive = (id: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    put(`hr_requests/${id}`, { id, type: 'incentive', employeeEmail: EMP, status: 'approved', payload: { empId: 'E1', amount: 5000, label: 'Incentive', ...payload }, ...extra })
  const incentiveLines = (month = MONTH) => (slip(month)!.earnings as { name: string; amount: number; ref?: string }[]).filter(line => line.ref)

  beforeEach(() => {
    put(`allowlist/${ADMIN}`, { role: 'admin' })
  })

  it('an incentive entered by HR and approved by admin is paid to the employee it is for', async () => {
    const { id } = await callAs(hrSubmit, HR, { type: 'incentive', payload: { empId: 'E1', month: MONTH, amount: 7000 } })
    await callAs(hrDecide, ADMIN, { id, decision: 'approve' })
    await compute()
    expect(incentiveLines()).toEqual([{ name: 'Incentive', amount: 7000, ref: id }])
    expect(slip()!.gross).toBe(57000)
  })

  it('an incentive entered by an admin (auto-approved) is paid to the recipient, not to the admin', async () => {
    put('hr_employees/A1', { name: 'Admin Person', email: ADMIN, joinDate: '2026-01-01', status: 'confirmed' })
    put('hr_private/A1', { salary: SALARY })
    seedAttendance('A1', MONTH)
    const { id } = await callAs(hrSubmit, ADMIN, { type: 'incentive', payload: { empId: 'E1', month: MONTH, amount: 7000 } })
    await compute()
    expect(incentiveLines()).toEqual([{ name: 'Incentive', amount: 7000, ref: id }])
    expect((slip(MONTH, 'A1')!.earnings as { ref?: string }[]).filter(line => line.ref)).toEqual([])
  })

  it('picks approved, unpaid incentives dated up to the month; not pending, later or already paid ones', async () => {
    incentive('I1', { month: MONTH, label: 'Q3 bonus' })
    incentive('I2', { month: '2026-09', amount: 1000 })
    incentive('I3', { month: '2026-12', amount: 2000 })
    incentive('I4', { month: MONTH, amount: 3000 }, { status: 'pending' })
    incentive('I5', { month: '2026-10', amount: 4000, paidInRun: '2026-10' })
    await compute()
    expect(incentiveLines().map(line => [line.ref, line.name, line.amount]).sort()).toEqual([['I1', 'Q3 bonus', 5000], ['I2', 'Incentive', 1000]])
  })

  it('skipped entirely when incentives are switched off', async () => {
    incentive('I1', { month: MONTH })
    put('shared_documents/hr_settings', { doc: { statutory: { verified: true }, incentives: { enabled: false } } })
    await compute()
    expect(incentiveLines()).toEqual([])
    expect(slip()!.gross).toBe(50000)
  })

  it('approve stamps paidInRun; the next month does not pay it again; recomputing the draft does not double count', async () => {
    incentive('I1', { month: MONTH })
    await compute()
    await compute()
    expect(incentiveLines()).toHaveLength(1)
    await approve()
    expect(get('hr_requests/I1')!.payload.paidInRun).toBe(MONTH)
    seedAttendance('E1', '2026-12')
    await compute(HR, '2026-12')
    expect(incentiveLines('2026-12')).toEqual([])
  })

  it('ESI eligibility in later months of the period follows regular gross, not a gross inflated by an earlier incentive', async () => {
    put('hr_private/E1', { salary: { basic: 12000, hra: 6000, allowances: [], epf: false, esi: true, pt: false, tds: false } })
    // October slip: regular 18,000 + incentive 6,000.
    put('hr_payslips/2026-10_E1', { employeeId: 'E1', month: '2026-10', gross: 24000, runStatus: 'approved', earnings: [{ name: 'Basic', amount: 12000 }, { name: 'HRA', amount: 6000 }, { name: 'Incentive', amount: 6000, ref: 'I0' }], deductions: [] })
    await compute()
    expect((slip()!.deductions as { name: string }[]).map(line => line.name)).toContain('ESI')
  })

  it('an incentive excluded from TDS (inTds false) is not taxed in later months through the year-to-date gross', async () => {
    const rich = { basic: 100000, hra: 40000, allowances: [], epf: false, esi: false, pt: false, tds: true }
    put('hr_private/E1', { salary: rich })
    put('shared_documents/hr_settings', { doc: { statutory: { verified: true }, incentives: { inTds: false } } })
    const october = (gross: number) => ({ employeeId: 'E1', month: '2026-10', gross, runStatus: 'approved', deductions: [] })
    put('hr_payslips/2026-10_E1', october(140000))
    await compute()
    const plain = slip()!.tdsTaxable
    put('hr_payslips/2026-10_E1', { ...october(340000), earnings: [{ name: 'Basic', amount: 100000 }, { name: 'HRA', amount: 40000 }, { name: 'Incentive', amount: 200000, ref: 'I0' }] })
    await compute()
    expect(slip()!.tdsTaxable).toBe(plain)
  })
})
