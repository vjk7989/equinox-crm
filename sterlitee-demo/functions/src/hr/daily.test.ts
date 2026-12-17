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

import { hrDaily, runHrDaily } from './daily'
import { istInstant } from './attendanceLib'

const NOW = Date.parse('2026-12-17T18:00:00.000Z') // 23:30 IST, Thursday
const TODAY = '2026-12-17'
const YESTERDAY = '2026-12-16'
const SENDER = 'info@sterlitee.com'
const EMP = 'emp@example.com'
const MGR = 'mgr@example.com'

const run = (now = NOW) => runHrDaily(fake.db as never, now)
const day = (empId: string, date: string) => get(`hr_attendance/${empId}_${date}`)
const mailTo = (to: string) => fake.mail.mock.calls.filter(call => call[1] === to)
const ping = (email: string, date: string, from: string, to: string) => put(`hr_presence/${email}_${date}`, { email, date, firstPing: istInstant(date, from), lastPing: istInstant(date, to) })

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  put('shared_documents/hr_settings', { doc: { holidays: [{ date: '2026-12-25', name: 'Christmas' }] } })
  put('hr_employees/E1', { name: 'Emp One', email: EMP, managerEmail: MGR, joinDate: '2026-01-01', status: 'confirmed' })
  put(`allowlist/${EMP}`, { role: 'sales' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('attendance', () => {
  it('derives today and yesterday from presence pings; nobody seen is absent', async () => {
    ping(EMP, TODAY, '09:20', '18:40')
    await run()
    expect(day('E1', TODAY)).toMatchObject({ date: TODAY, status: 'present', minutes: 560, late: false, paid: 1, source: 'auto', empId: 'E1', email: EMP, managerEmail: MGR })
    expect(day('E1', YESTERDAY)).toMatchObject({ status: 'absent', paid: 0, source: 'auto' })
  })

  it('late arrival past grace and short days are classified', async () => {
    ping(EMP, TODAY, '09:46', '18:46')
    ping(EMP, YESTERDAY, '10:00', '15:00')
    await run()
    expect(day('E1', TODAY)).toMatchObject({ status: 'late', late: true })
    expect(day('E1', YESTERDAY)).toMatchObject({ status: 'half-day', paid: 0.5 })
  })

  it('login/logout events in activity_log count as presence', async () => {
    put('activity_log/a1', { email: EMP, event: 'login', at: new Date(istInstant(TODAY, '09:00')).toISOString() })
    put('activity_log/a2', { email: EMP, event: 'logout', at: new Date(istInstant(TODAY, '17:30')).toISOString() })
    put('activity_log/a3', { email: EMP, event: 'lead_edit', at: new Date(istInstant(TODAY, '22:00')).toISOString() })
    await run()
    expect(day('E1', TODAY)).toMatchObject({ status: 'present', minutes: 510 })
  })

  it('corrected and locked days are never overwritten', async () => {
    put(`hr_attendance/E1_${TODAY}`, { empId: 'E1', date: TODAY, status: 'present', paid: 1, source: 'hr', correction: { reason: 'client visit', by: MGR } })
    put(`hr_attendance/E1_${YESTERDAY}`, { empId: 'E1', date: YESTERDAY, status: 'present', paid: 1, source: 'auto', locked: true })
    await run()
    expect(day('E1', TODAY)).toMatchObject({ status: 'present', source: 'hr', correction: { reason: 'client visit' } })
    expect(day('E1', YESTERDAY)).toMatchObject({ status: 'present', locked: true })
  })

  it('approved leave covers the day; pending leave does not; half-day leave is half-leave', async () => {
    put('hr_requests/L1', { type: 'leave', employeeEmail: EMP, status: 'approved', payload: { leaveTypeId: 'casual', from: TODAY, to: TODAY } })
    put('hr_requests/L2', { type: 'leave', employeeEmail: EMP, status: 'pending', payload: { leaveTypeId: 'casual', from: YESTERDAY, to: YESTERDAY } })
    await run()
    expect(day('E1', TODAY)).toMatchObject({ status: 'leave', paid: 1 })
    expect(day('E1', YESTERDAY)).toMatchObject({ status: 'absent' })

    put('hr_requests/L2', { type: 'leave', employeeEmail: EMP, status: 'approved', payload: { leaveTypeId: 'casual', from: YESTERDAY, to: YESTERDAY, halfDay: true } })
    await run(NOW + 1000)
    expect(day('E1', YESTERDAY)).toMatchObject({ status: 'half-leave', paid: 0.5 })
  })

  it('holidays and weekly offs are paid', async () => {
    vi.setSystemTime(Date.parse('2026-12-25T18:00:00.000Z'))
    await run(Date.parse('2026-12-25T18:00:00.000Z'))
    expect(day('E1', '2026-12-25')).toMatchObject({ status: 'holiday', paid: 1 })
    expect(day('E1', '2026-12-24')).toMatchObject({ status: 'absent' })
    await run(Date.parse('2026-12-27T18:00:00.000Z'))
    expect(day('E1', '2026-12-27')).toMatchObject({ status: 'weekly-off', paid: 1 })
  })

  it('skips people not active, before joining, after leaving, or without an email', async () => {
    put('hr_employees/E2', { name: 'Exited', email: 'x@example.com', joinDate: '2025-01-01', status: 'exited' })
    put('hr_employees/E3', { name: 'Pre', email: 'p@example.com', joinDate: '2027-01-01', status: 'pre-joining' })
    put('hr_employees/E4', { name: 'New', email: 'n@example.com', joinDate: TODAY, status: 'probation' })
    put('hr_employees/E5', { name: 'Leaver', email: 'l@example.com', joinDate: '2025-01-01', status: 'notice', lastWorkingDay: YESTERDAY })
    put('hr_employees/E6', { name: 'No mail', joinDate: '2025-01-01', status: 'confirmed' })
    await run()
    expect(day('E2', TODAY)).toBeUndefined()
    expect(day('E3', TODAY)).toBeUndefined()
    expect(day('E4', TODAY)).toBeDefined()
    expect(day('E4', YESTERDAY)).toBeUndefined()
    expect(day('E5', YESTERDAY)).toBeDefined()
    expect(day('E5', TODAY)).toBeUndefined()
    expect(day('E6', TODAY)).toBeUndefined()
  })

  it('is idempotent: a second run the same night writes the same days', async () => {
    ping(EMP, TODAY, '09:20', '18:40')
    await run()
    const first = structuredClone([day('E1', TODAY), day('E1', YESTERDAY)])
    await run()
    expect([day('E1', TODAY), day('E1', YESTERDAY)]).toEqual(first)
  })
})

describe('payslip emails', () => {
  beforeEach(() => {
    put('hr_payroll_runs/2026-11', { month: '2026-11', status: 'approved', emailedAt: null })
    put('hr_payslips/2026-11_E1', { month: '2026-11', email: EMP, name: 'Emp One', pdfPath: 'hr/E1/payslips/2026-11.pdf', released: true })
    fake.files.set('hr/E1/payslips/2026-11.pdf', { data: Buffer.from('%PDF-1.7 test') })
  })

  it('on/after the email day: sends each slip once with the PDF, then marks the run', async () => {
    await run()
    const calls = mailTo(EMP).filter(call => String(call[2]).startsWith('Payslip'))
    expect(calls).toHaveLength(1)
    const [from, , subject, , attachments] = calls[0] as [string, string, string, string, { filename: string; contentType: string; data: Buffer }[]]
    expect([from, subject]).toEqual([SENDER, 'Payslip for 2026-11'])
    expect(attachments[0]).toMatchObject({ filename: 'payslip-2026-11.pdf', contentType: 'application/pdf' })
    expect(Buffer.from(attachments[0].data).toString()).toBe('%PDF-1.7 test')
    expect(get('hr_payslips/2026-11_E1')!.emailedAt).toBe(NOW)
    expect(get('hr_payroll_runs/2026-11')!.emailedAt).toBe(NOW)
    await run(NOW + 60_000)
    expect(mailTo(EMP).filter(call => String(call[2]).startsWith('Payslip'))).toHaveLength(1)
  })

  it('before the email day nothing is sent', async () => {
    put('shared_documents/hr_settings', { doc: { payslipEmailDay: 20 } })
    await run()
    expect(fake.mail.mock.calls.filter(call => String(call[2]).startsWith('Payslip'))).toEqual([])
  })

  it('a draft (computed) run is never emailed', async () => {
    put('hr_payroll_runs/2026-11', { month: '2026-11', status: 'computed' })
    await run()
    expect(fake.mail.mock.calls.filter(call => String(call[2]).startsWith('Payslip'))).toEqual([])
  })

  it('a failed send leaves the slip and run unmarked so the next night retries', async () => {
    fake.mail.mockImplementation(async (...args: unknown[]) => { if (String(args[2]).startsWith('Payslip')) throw new Error('gmail down'); return 'x' })
    await run()
    expect(get('hr_payslips/2026-11_E1')!.emailedAt).toBeUndefined()
    expect(get('hr_payroll_runs/2026-11')!.emailedAt).toBeNull()
    fake.mail.mockImplementation(async () => 'ok')
    await run(NOW + 86_400_000)
    expect(get('hr_payslips/2026-11_E1')!.emailedAt).toBeDefined()
  })

  it('already-emailed slips are skipped', async () => {
    put('hr_payslips/2026-11_E1', { ...get('hr_payslips/2026-11_E1'), emailedAt: 1 })
    await run()
    expect(fake.mail.mock.calls.filter(call => String(call[2]).startsWith('Payslip'))).toEqual([])
  })
})

describe('offboarding at the last working day', () => {
  it('offboards people whose last working day has come; not those leaving later', async () => {
    put('hr_employees/E2', { name: 'Leaver', email: 'leaver@example.com', joinDate: '2025-01-01', status: 'notice', lastWorkingDay: TODAY })
    put('hr_employees/E3', { name: 'Later', email: 'later@example.com', joinDate: '2025-01-01', status: 'notice', lastWorkingDay: '2026-12-18' })
    put('allowlist/leaver@example.com', { role: 'sales' })
    put('allowlist/later@example.com', { role: 'sales' })
    fake.auth.users.set('leaver@example.com', { uid: 'u2', disabled: false })
    await run()
    expect(get('hr_employees/E2')!.status).toBe('exited')
    expect(get('allowlist/leaver@example.com')).toBeUndefined()
    expect(fake.auth.users.get('leaver@example.com')!.disabled).toBe(true)
    expect(get('hr_employees/E3')!.status).toBe('notice')
    expect(get('allowlist/later@example.com')).toBeDefined()
  })

  it('an offboarding failure does not stop the other steps', async () => {
    put('hr_employees/E2', { name: 'Leaver', email: 'leaver@example.com', joinDate: '2025-01-01', status: 'notice', lastWorkingDay: TODAY })
    fake.auth.fail = new Error('auth down')
    put('hr_payroll_runs/2026-11', { month: '2026-11', status: 'approved' })
    put('hr_payslips/2026-11_E1', { month: '2026-11', email: EMP, pdfPath: 'p.pdf' })
    fake.files.set('p.pdf', { data: Buffer.from('%PDF') })
    await run()
    expect(get('hr_employees/E2')!.status).toBe('notice')
    expect(get('hr_payslips/2026-11_E1')!.emailedAt).toBe(NOW)
  })
})

describe('probation reviews and document expiry (once per day)', () => {
  beforeEach(() => {
    put('hr_employees/P1', { name: 'Pro Bation', email: 'p1@example.com', managerEmail: MGR, joinDate: '2026-07-01', status: 'probation', probationEnd: '2026-12-31' })
    put('hr_employees/P2', { name: 'Far Off', email: 'p2@example.com', managerEmail: MGR, joinDate: '2026-09-01', status: 'probation', probationEnd: '2027-03-01' })
    put('hr_private/E1', { documents: [{ type: 'Passport', expiry: '2027-01-16' }, { type: 'Visa', expiry: '2027-01-17' }] })
  })

  const probationRequests = () => [...fake.docs.entries()].filter(([path, data]) => path.startsWith('hr_requests/') && (data as { type?: string }).type === 'probation').map(([, data]) => data as Record<string, any>)

  it('opens one probation review for someone within the reminder window and emails the manager', async () => {
    await run()
    const requests = probationRequests()
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ type: 'probation', status: 'pending', approverEmails: [MGR], payload: { empId: 'P1', outcome: 'confirm', proposed: true, probationEnd: '2026-12-31' } })
    expect(requests[0].steps.map((step: { approver: unknown }) => step.approver)).toEqual([{ kind: 'person', email: MGR }, { kind: 'role', role: 'hr' }])
    expect(get('hr_employees/P1')!.probationRequestFor).toBe('2026-12-31')
    expect(mailTo(MGR).map(call => call[2])).toEqual(['Probation review due: Pro Bation'])
  })

  it('re-running the same night or the next night does not open a second review', async () => {
    await run()
    await run()
    await run(NOW + 86_400_000)
    expect(probationRequests()).toHaveLength(1)
    expect(mailTo(MGR)).toHaveLength(1)
  })

  it('a new probation end (after an extension) opens a new review', async () => {
    await run()
    put('hr_employees/P1', { ...get('hr_employees/P1'), probationEnd: '2027-01-01' })
    await run(NOW + 86_400_000)
    expect(probationRequests()).toHaveLength(2)
  })

  it('documents expiring exactly 30 days out are announced to HR sender and the employee, once', async () => {
    await run()
    await run()
    expect(mailTo(SENDER).map(call => call[2])).toEqual(['Document expiring: Emp One - Passport'])
    expect(mailTo(EMP).map(call => call[2])).toEqual(['Your Passport expires on 2027-01-16'])
    expect(get(`hr_daily/${TODAY}`)!.done).toEqual(expect.arrayContaining(['probation', 'expiry']))
  })

  it('the scheduled handler runs the same job', async () => {
    await (hrDaily as unknown as () => Promise<void>)()
    expect(probationRequests()).toHaveLength(1)
  })
})

describe('celebrations step', () => {
  beforeEach(() => {
    put('hr_employees/E1', { name: 'Emp One', email: EMP, managerEmail: MGR, joinDate: '2024-12-20', status: 'confirmed' })
    put('hr_employees/E2', { name: 'Two', email: 'two@example.com', joinDate: '2026-12-18', status: 'probation' })
    put('hr_employees/E3', { name: 'Gone', email: 'gone@example.com', joinDate: '2020-12-18', status: 'exited' })
    put('hr_employees/E4', { name: 'Leap', email: 'leap@example.com', joinDate: '2022-06-01', status: 'confirmed' })
    put('hr_private/E1', { personal: { dob: '1990-12-17', phone: '9876500001' } })
    put('hr_private/E2', { personal: { dob: '1995-12-30' } })
    put('hr_private/E3', { personal: { dob: '1980-12-18' } })
    put('hr_private/E4', { personal: { dob: 'not a date' } })
  })
  const upcoming = () => get('hr_celebrations/upcoming') as { items: Record<string, unknown>[]; updatedAt: number }

  it('lists birthdays (day and month only) and anniversaries of a year or more in the next 14 days, soonest first', async () => {
    await run()
    expect(upcoming().items).toEqual([
      { name: 'Emp One', kind: 'birthday', mmdd: '12-17' },
      { name: 'Emp One', kind: 'anniversary', mmdd: '12-20', years: 2 },
      { name: 'Two', kind: 'birthday', mmdd: '12-30' },
    ])
  })

  it('never includes years of birth, emails, phones or exited people', async () => {
    await run()
    const text = JSON.stringify(upcoming())
    for (const secret of ['1990', '1995', '1980', '@', '9876500001', 'Gone']) expect(text).not.toContain(secret)
    for (const item of upcoming().items) expect(Object.keys(item).sort()).toEqual(expect.arrayContaining(['kind', 'mmdd', 'name']))
  })

  it('is idempotent: re-running the same night produces the same items', async () => {
    await run()
    const first = structuredClone(upcoming().items)
    await run(NOW + 60_000)
    expect(upcoming().items).toEqual(first)
  })

  it('wraps into the next year near December end', async () => {
    put('hr_private/E4', { personal: { dob: '2000-01-02' } })
    const late = Date.parse('2026-12-28T18:00:00.000Z')
    vi.setSystemTime(late)
    await run(late)
    expect(upcoming().items).toContainEqual({ name: 'Leap', kind: 'birthday', mmdd: '01-02' })
  })

  it('29 February birthdays show on 28 February in other years', async () => {
    put('hr_private/E4', { personal: { dob: '2000-02-29' } })
    const feb = Date.parse('2027-02-20T18:00:00.000Z')
    vi.setSystemTime(feb)
    await run(feb)
    expect(upcoming().items).toContainEqual({ name: 'Leap', kind: 'birthday', mmdd: '02-28' })
  })
})
