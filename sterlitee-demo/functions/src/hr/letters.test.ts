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

import { hrIssueLetter } from './letters'
import { fillTemplate, LETTER_PLACEHOLDERS, paragraphsOf } from './lettersLib'
import { renderLetter } from './pdf'

vi.mock('./pdf', async importOriginal => {
  const real = await importOriginal<typeof import('./pdf')>()
  return { ...real, renderLetter: vi.fn((...args: Parameters<typeof real.renderLetter>) => real.renderLetter(...args)) }
})

const NOW = Date.parse('2026-12-17T06:30:00.000Z')
const HR = 'hr@example.com'
const EMP = 'Emp@Example.com'
const TEMPLATE = 'Dear {{name}},\n\nYou join as {{ designation }} on {{joinDate}} with {{entity}} at a CTC of {{ctc}}.\nLast day: {{lastWorkingDay}}. Bonus: {{bonus}}.\n\nDated {{date}}'

const issue = (data: Record<string, unknown>, email = HR) => callAs(hrIssueLetter, email, data)
const letters = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('hr_letters/')).map(([, data]) => data as Record<string, any>)
const paragraphsRendered = () => vi.mocked(renderLetter).mock.calls.at(-1)![1] as string[]

beforeEach(() => {
  fake.reset()
  vi.mocked(renderLetter).mockClear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  put(`allowlist/${HR}`, { role: 'hr' })
  put('allowlist/emp@example.com', { role: 'sales' })
  put('shared_documents/hr_settings', { doc: { entities: [{ id: 'regal', name: 'Sterlitee Regal Park', address: 'Test Road' }], letterTemplates: [{ id: 'offer', name: 'Offer letter', body: TEMPLATE }], senderEmail: 'Info@Sterlitee.com' } })
  put('hr_employees/E1', { name: 'Emp <One>', email: EMP, designation: 'Executive', joinDate: '2026-01-05', status: 'confirmed', entity: 'regal' })
  put('hr_private/E1', { salary: { basic: 30000, hra: 12000, allowances: [{ name: 'Special', amount: 8000 }] } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('fillTemplate', () => {
  it('fills known placeholders, tolerates inner spaces, leaves unknown ones visible', () => {
    expect(fillTemplate('Hi {{name}} / {{ name }} / {{bonus}}', { name: 'A' })).toBe('Hi A / A / {{bonus}}')
  })

  it('an empty value keeps the placeholder visible instead of blanking it', () => {
    expect(fillTemplate('As {{designation}}', { designation: '' })).toBe('As {{designation}}')
  })

  it('does not resolve inherited keys like toString', () => {
    expect(fillTemplate('{{toString}}', {})).toBe('{{toString}}')
  })

  it('values are inserted literally (no $ pattern expansion)', () => {
    expect(fillTemplate('{{name}}', { name: '$& $1' })).toBe('$& $1')
  })

  it('lists every supported placeholder', () => {
    expect([...LETTER_PLACEHOLDERS]).toEqual(['name', 'designation', 'joinDate', 'entity', 'ctc', 'lastWorkingDay', 'date'])
  })

  it('paragraphsOf splits on blank lines and joins single line breaks', () => {
    expect(paragraphsOf('a\r\nb\n\n\n c \n\n')).toEqual(['a b', 'c'])
    expect(paragraphsOf('')).toEqual([])
  })
})

describe('hrIssueLetter', () => {
  it('HR only; validates input', async () => {
    expect(await codeOf(issue({ empId: 'E1', templateId: 'offer' }, 'emp@example.com'))).toBe('permission-denied')
    expect(await codeOf(issue({ empId: 'E1' }))).toBe('invalid-argument')
    expect(await codeOf(issue({ empId: 'E9', templateId: 'offer' }))).toBe('not-found')
    expect(await codeOf(issue({ empId: 'E1', templateId: 'nope' }))).toBe('not-found')
  })

  it('renders the template with placeholders filled and unknown/empty ones left visible', async () => {
    await issue({ empId: 'E1', templateId: 'offer' })
    expect(vi.mocked(renderLetter).mock.calls[0][0]).toBe('Offer letter')
    expect(vi.mocked(renderLetter).mock.calls[0][2]).toEqual({ name: 'Sterlitee Regal Park', address: 'Test Road' })
    expect(paragraphsRendered()).toEqual([
      'Dear Emp <One>,',
      'You join as Executive on 2026-01-05 with Sterlitee Regal Park at a CTC of Rs. 6,00,000. Last day: {{lastWorkingDay}}. Bonus: {{bonus}}.',
      'Dated 2026-12-17',
    ])
  })

  it('no salary on file → {{ctc}} stays visible', async () => {
    fake.docs.delete('hr_private/E1')
    await issue({ empId: 'E1', templateId: 'offer' })
    expect(paragraphsRendered()[1]).toContain('CTC of {{ctc}}')
  })

  it('stores the PDF and a letter record with the lower-cased email; no email by default', async () => {
    const result = await issue({ empId: 'E1', templateId: 'offer' })
    expect(result).toEqual({ id: expect.any(String), path: `hr/E1/letters/${result.id}.pdf`, emailed: false })
    const file = fake.files.get(result.path)!
    expect(file.data.subarray(0, 5).toString('latin1')).toBe('%PDF-')
    expect(get(`hr_letters/${result.id}`)).toMatchObject({ id: result.id, empId: 'E1', email: 'emp@example.com', templateId: 'offer', title: 'Offer letter', path: result.path, issuedBy: HR, issuedAt: NOW, emailedAt: null, emailedTo: '' })
    expect(fake.mail).not.toHaveBeenCalled()
  })

  it('email: true sends from the settings sender to the employee with the PDF attached', async () => {
    const result = await issue({ empId: 'E1', templateId: 'offer', email: true })
    expect(result.emailed).toBe(true)
    const [from, to, subject, html, attachments] = fake.mail.mock.calls[0] as [string, string, string, string, { filename: string; contentType: string; data: Uint8Array }[]]
    expect([from, to.toLowerCase(), subject]).toEqual(['info@sterlitee.com', 'emp@example.com', 'Offer letter'])
    expect(html).not.toContain('<One>')
    expect(attachments[0]).toMatchObject({ filename: 'Offer letter.pdf', contentType: 'application/pdf' })
    expect(Buffer.from(attachments[0].data).subarray(0, 5).toString('latin1')).toBe('%PDF-')
    expect(get(`hr_letters/${result.id}`)).toMatchObject({ emailedAt: NOW, emailedTo: expect.stringMatching(/^emp@example\.com$/i) })
  })

  it('email string sends to that address (lower-cased)', async () => {
    await issue({ empId: 'E1', templateId: 'offer', email: ' Other@Example.com ' })
    expect(fake.mail.mock.calls[0][1]).toBe('other@example.com')
  })

  it('invalid email is rejected before anything is stored', async () => {
    expect(await codeOf(issue({ empId: 'E1', templateId: 'offer', email: 'not-an-email' }))).toBe('invalid-argument')
    expect(letters()).toEqual([])
    expect(fake.files.size).toBe(0)
  })

  it('email: true with no employee email just issues the letter', async () => {
    put('hr_employees/E1', { ...get('hr_employees/E1'), email: '' })
    expect((await issue({ empId: 'E1', templateId: 'offer', email: true })).emailed).toBe(false)
    expect(fake.mail).not.toHaveBeenCalled()
  })

  it('a failed email still records the letter, with emailed false', async () => {
    fake.mail.mockRejectedValueOnce(new Error('gmail down'))
    const result = await issue({ empId: 'E1', templateId: 'offer', email: true })
    expect(result.emailed).toBe(false)
    expect(get(`hr_letters/${result.id}`)).toMatchObject({ emailedAt: null, emailedTo: '' })
  })

  it('no entities configured → "Sterlitee" header and {{entity}} visible', async () => {
    put('shared_documents/hr_settings', { doc: { letterTemplates: [{ id: 'offer', name: 'Offer letter', body: 'With {{entity}}' }] } })
    await issue({ empId: 'E1', templateId: 'offer' })
    expect(vi.mocked(renderLetter).mock.calls[0][2]).toEqual({ name: 'Sterlitee' })
    expect(paragraphsRendered()).toEqual(['With {{entity}}'])
  })
})
