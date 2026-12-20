import { beforeEach, describe, expect, it, vi } from 'vitest'

// P4-17 edge cases. The fake runs transactions with optimistic concurrency (reads are versioned, a changed read retries the
// transaction), so concurrent agreement steps behave as they would on Firestore.
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const versions = new Map<string, number>()
  let auto = 0
  const bump = (path: string) => versions.set(path, (versions.get(path) ?? 0) + 1)
  const put = (path: string, data: Data) => { docs.set(path, structuredClone(data)); bump(path) }
  const snap = (path: string) => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const ref = (path: string): Record<string, unknown> & { path: string } => ({
    path,
    get: async () => snap(path),
    update: async (patch: Data) => {
      if (!docs.has(path)) throw new Error(`NOT_FOUND ${path}`)
      put(path, { ...(docs.get(path) as Data), ...structuredClone(patch) })
    },
    delete: async () => { throw new Error('delete must never be called') },
    collection: (name: string) => ({ doc: () => ref(`${path}/${name}/auto${++auto}`) }),
  })
  const runTransaction = async (run: (t: unknown) => Promise<unknown>) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const reads = new Map<string, number>()
      const writes: (() => void)[] = []
      const tx = {
        get: async (r: { path: string }) => {
          await Promise.resolve()
          reads.set(r.path, versions.get(r.path) ?? 0)
          return snap(r.path)
        },
        update: (r: { path: string }, patch: Data) => writes.push(() => {
          if (!docs.has(r.path)) throw new Error(`NOT_FOUND ${r.path}`)
          put(r.path, { ...(docs.get(r.path) as Data), ...structuredClone(patch) })
        }),
        create: (r: { path: string }, data: Data) => writes.push(() => {
          if (docs.has(r.path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
          put(r.path, data)
        }),
        set: (r: { path: string }, data: Data) => writes.push(() => put(r.path, data)),
      }
      const out = await run(tx)
      if ([...reads].some(([path, version]) => (versions.get(path) ?? 0) !== version)) continue
      for (const write of writes) write()
      return out
    }
    throw new Error('ABORTED: too much contention')
  }
  return {
    docs, put,
    actor: null as unknown,
    signed: [] as { path: string; opts: Record<string, any> }[],
    db: { doc: ref, runTransaction },
  }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({ bucket: () => ({ file: (path: string) => ({ getSignedUrl: async (opts: Record<string, any>) => { fake.signed.push({ path, opts }); return [`https://signed.example/${path}`] } }) }) }),
}))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (handler: unknown) => handler,
  HttpsError: class extends Error { constructor(public code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({
  requireActor: async () => {
    if (fake.actor instanceof Error) throw fake.actor
    return fake.actor
  },
}))

const b = await import('./bookings')
type Row = Record<string, any>
const call = (fn: unknown, data: unknown) => (fn as (r: unknown) => Promise<Row>)({ data })
const get = (path: string) => fake.docs.get(path) as Row
const logs = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_bookings/B-D1/log/')).map(([, data]) => data as Row)

const ACCOUNTS = { email: 'acc@x.com', isAdmin: false, isHr: false, role: 'accounts' }
const ADMIN = { email: 'boss@x.com', isAdmin: true, isHr: true, role: 'admin' }
const OWNER = { email: 'e@x.com', isAdmin: false, isHr: false, role: 'executive' }
const OTHER_EXEC = { email: 'other@x.com', isAdmin: false, isHr: false, role: 'executive' }
const HR = { email: 'hr@x.com', isAdmin: false, isHr: true, role: 'hr' }
const PORTAL = { email: 'buyer@gmail.com', isAdmin: false, isHr: false, role: 'customer' }
const MB = 1024 * 1024
const unauthenticated = () => Object.assign(new Error('Sign in first'), { code: 'unauthenticated' })

const settings = (doc: Row = {}) => fake.put('shared_documents/crm_settings', { doc })
const upload = (extra: Row = {}) => ({ bookingId: 'B-D1', action: 'upload', applicant: 0, docId: 'PAN', name: 'pan.pdf', type: 'application/pdf', size: 1000, ...extra })

beforeEach(() => {
  fake.docs.clear(); fake.signed.length = 0
  fake.actor = ACCOUNTS
  settings()
  fake.put('crm_customers/C-D1', { applicants: [{ role: 'primary', name: 'Asha', buyerType: 'Individual', pan: 'ABCDE1234F', phone: '9876543210' }], phones: ['9876543210'], pans: ['ABCDE1234F'], dealIds: ['D1'], kyc: {} })
  fake.put('crm_bookings/B-D1', { dealId: 'D1', customerId: 'C-D1', status: 'provisional', execEmail: 'e@x.com', kycComplete: false, archived: false, ats: { status: 'Not started', version: 0 }, atb: { status: 'Not started', version: 0 } })
})

describe('roles', () => {
  const everyCall = (): [string, unknown, Row][] => [
    ['bookingUpdateApplicants', b.bookingUpdateApplicants, { bookingId: 'B-D1', applicants: [{ name: 'A' }] }],
    ['bookingSetKyc upload', b.bookingSetKyc, upload()],
    ['bookingConfirm', b.bookingConfirm, { bookingId: 'B-D1' }],
    ['bookingAgreementStep', b.bookingAgreementStep, { bookingId: 'B-D1', track: 'ats', status: 'Drafted' }],
    ['bookingArchive', b.bookingArchive, { bookingId: 'B-D1', reason: 'Withdrew' }],
  ]
  it('an unauthenticated caller is refused everywhere and nothing is written', async () => {
    fake.actor = unauthenticated()
    const before = structuredClone(get('crm_bookings/B-D1'))
    for (const [, fn, data] of everyCall()) await expect(call(fn, data)).rejects.toMatchObject({ code: 'unauthenticated' })
    expect(get('crm_bookings/B-D1')).toEqual(before)
    expect(fake.signed).toHaveLength(0)
  })
  it('a portal customer is refused everywhere', async () => {
    fake.actor = PORTAL
    for (const [, fn, data] of everyCall()) await expect(call(fn, data)).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('HR is refused everywhere by default (isHr is not admin)', async () => {
    fake.actor = HR
    for (const [, fn, data] of everyCall()) await expect(call(fn, data)).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it("an executive cannot edit applicants or upload KYC on another executive's booking", async () => {
    fake.actor = OTHER_EXEC
    await expect(call(b.bookingUpdateApplicants, { bookingId: 'B-D1', applicants: [{ name: 'Mallory' }] })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(b.bookingSetKyc, upload())).rejects.toMatchObject({ code: 'permission-denied' })
    expect(get('crm_customers/C-D1').applicants[0].name).toBe('Asha')
  })
  it('the owning executive may edit and upload but not verify, waive, confirm, step or archive', async () => {
    fake.actor = OWNER
    expect((await call(b.bookingUpdateApplicants, { bookingId: 'B-D1', applicants: [{ name: 'Asha', buyerType: 'Individual' }] })).ok).toBe(true)
    expect((await call(b.bookingSetKyc, upload())).ok).toBe(true)
    await expect(call(b.bookingSetKyc, { bookingId: 'B-D1', action: 'verify', applicant: 0, docId: 'PAN' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(b.bookingSetKyc, { bookingId: 'B-D1', action: 'waive', applicant: 0, docId: 'PAN', reason: 'r' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(b.bookingConfirm, { bookingId: 'B-D1' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(b.bookingAgreementStep, { bookingId: 'B-D1', track: 'ats', status: 'Drafted' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(b.bookingArchive, { bookingId: 'B-D1', reason: 'r' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('owner matching is exact: an executive whose email differs only by being blank never matches an unowned booking', async () => {
    fake.put('crm_bookings/B-D1', { ...get('crm_bookings/B-D1'), execEmail: '' })
    fake.actor = { ...OTHER_EXEC, email: '' }
    await expect(call(b.bookingUpdateApplicants, { bookingId: 'B-D1', applicants: [{ name: 'A' }] })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('roles come from bookings.roles: an empty list locks out non-admins, admin is always allowed', async () => {
    settings({ bookings: { roles: { confirm: [], issueDocument: [], kycVerify: [] } } })
    fake.actor = ACCOUNTS
    await expect(call(b.bookingConfirm, { bookingId: 'B-D1' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(b.bookingAgreementStep, { bookingId: 'B-D1', track: 'ats', status: 'Drafted' })).rejects.toMatchObject({ code: 'permission-denied' })
    fake.actor = ADMIN
    expect((await call(b.bookingAgreementStep, { bookingId: 'B-D1', track: 'ats', status: 'Drafted' })).ok).toBe(true)
    expect((await call(b.bookingConfirm, { bookingId: 'B-D1' })).ok).toBe(true)
  })
  it('an admin can grant HR an action through settings; unknown role ids in settings grant nothing', async () => {
    settings({ bookings: { roles: { confirm: ['hr', 'customer'] } } })
    fake.actor = HR
    expect((await call(b.bookingConfirm, { bookingId: 'B-D1' })).ok).toBe(true)
    fake.put('crm_bookings/B-D1', { ...get('crm_bookings/B-D1'), status: 'provisional' })
    fake.actor = PORTAL
    await expect(call(b.bookingConfirm, { bookingId: 'B-D1' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('bookingUpdateApplicants', () => {
  const update = (applicants: unknown) => call(b.bookingUpdateApplicants, { bookingId: 'B-D1', applicants })
  it('accepts exactly 1 and exactly 4 applicants; refuses 0, 5, a missing list and a non-array', async () => {
    expect((await update([{ name: 'A' }])).ok).toBe(true)
    expect((await update([{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }])).ok).toBe(true)
    expect(get('crm_customers/C-D1').applicants.map((a: Row) => a.role)).toEqual(['primary', 'co-applicant', 'co-applicant', 'co-applicant'])
    for (const bad of [[], Array.from({ length: 5 }, (_, i) => ({ name: `N${i}` })), undefined, null, { 0: { name: 'A' } }, 'A']) {
      await expect(update(bad)).rejects.toMatchObject({ code: 'invalid-argument' })
    }
    expect(get('crm_customers/C-D1').applicants).toHaveLength(4)
  })
  it('refuses null and non-object entries and a whitespace-only name', async () => {
    for (const bad of [[null], ['Asha'], [{ name: '   ' }], [{ name: 'A' }, {}]]) await expect(update(bad)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('refuses a hidden buyer type and accepts a blank one', async () => {
    settings({ lists: { buyerTypes: [{ id: 'Individual', label: 'Individual', active: true }, { id: 'NRI', label: 'NRI', active: false }] } })
    await expect(update([{ name: 'A', buyerType: 'NRI' }])).rejects.toMatchObject({ code: 'invalid-argument' })
    expect((await update([{ name: 'A', buyerType: '' }])).ok).toBe(true)
    expect((await update([{ name: 'A', buyerType: ' Individual ' }])).ok).toBe(true)
    expect(get('crm_customers/C-D1').applicants[0].buyerType).toBe('Individual')
  })
  it('re-derives phones from +91, spaces and a leading 0, deduplicating the keys', async () => {
    await update([{ name: 'A', phone: '+91 98765 43210', pan: ' abcde1234f ' }, { name: 'B', phone: '090000-00001', pan: 'PQRSX6789Z' }, { name: 'C', phone: '' }])
    const customer = get('crm_customers/C-D1')
    expect(customer.phones).toEqual(['9876543210', '9000000001'])
    expect(customer.pans).toEqual(['ABCDE1234F', 'PQRSX6789Z'])
    expect(customer.applicants.map((a: Row) => a.phone)).toEqual(['9876543210', '9000000001', ''])
  })
  it('drops keys of applicants that were removed', async () => {
    await update([{ name: 'Ravi', phone: '9000000001', pan: 'PQRSX6789Z' }])
    expect(get('crm_customers/C-D1')).toMatchObject({ phones: ['9000000001'], pans: ['PQRSX6789Z'] })
  })
  it('refuses duplicate applicants with the same valid PAN or the same 10-digit phone', async () => {
    await expect(update([{ name: 'Asha', pan: 'ABCDE1234F' }, { name: 'Ravi', pan: 'abcde 1234f' }])).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(update([{ name: 'Asha', phone: '+91 98765 43210' }, { name: 'Ravi', phone: '098765-43210' }])).rejects.toMatchObject({ code: 'invalid-argument' })
    expect((await update([{ name: 'Asha', phone: '' }, { name: 'Ravi', phone: '' }])).ok).toBe(true)
  })
  it('KYC follows the same applicant by id or PAN and is dropped when the applicant is gone', async () => {
    fake.put('crm_customers/C-D1', { ...get('crm_customers/C-D1'), kyc: { 0: { PAN: { status: 'verified' } } } })
    await update([{ name: 'Asha' }])
    expect(get('crm_customers/C-D1').kyc).toEqual({ 0: { PAN: { status: 'verified' } } })
    const id = get('crm_customers/C-D1').applicants[0].applicantId
    await update([{ name: 'Ravi', pan: 'PQRSX6789Z' }, { name: 'Asha', applicantId: id }])
    expect(get('crm_customers/C-D1').kyc).toEqual({ 1: { PAN: { status: 'verified' } } })
    await update([{ name: 'Someone', applicantId: id }])
    expect(get('crm_customers/C-D1').kyc).toEqual({ 0: { PAN: { status: 'verified' } } })
    await update([{ name: 'New person' }])
    expect(get('crm_customers/C-D1').kyc).toEqual({})
  })
  it('refuses a PAN over 10 characters', async () => {
    await expect(update([{ name: 'A', pan: 'ABCDE12345F' }])).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  // BUG bookings.ts:73: the PAN is only trimmed and upper-cased, never checked against AAAAA9999A, so junk such as 'NA' becomes a
  // customer match key (dealTriggers matches on pans). Fix: after normalising, reject a non-empty PAN failing /^[A-Z]{5}[0-9]{4}[A-Z]$/.
  it('refuses an invalid PAN format', async () => {
    await expect(update([{ name: 'A', pan: 'NA' }])).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(update([{ name: 'A', pan: '12345ABCDE' }])).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  // BUG bookings.ts:73: 'abcde 1234f' is refused as too long, while the deal trigger (dealTriggers.ts panOf) strips spaces and accepts it,
  // so the same PAN is valid in one place and not the other. Fix: strip /[^A-Za-z0-9]/ before the length check, as panOf does.
  it('accepts a PAN typed with inner whitespace and stores it normalised', async () => {
    await update([{ name: 'A', pan: 'abcde 1234f' }])
    expect(get('crm_customers/C-D1').pans).toEqual(['ABCDE1234F'])
  })
  // BUG bookings.ts:77: KYC is keyed by applicant index and the update leaves customer.kyc untouched, so reordering or replacing applicants
  // hands one person's verified documents to another and reports KYC complete. Fix: re-key kyc to follow each applicant (by PAN or a
  // stable applicant id) and drop entries whose applicant changed.
  it('reordering applicants does not move verified KYC onto a different person', async () => {
    fake.put('crm_customers/C-D1', { ...get('crm_customers/C-D1'), kyc: { 0: { PAN: { status: 'verified' }, Aadhaar: { status: 'verified' }, 'Address proof': { status: 'verified' } } } })
    const out = await update([{ name: 'Ravi', buyerType: 'Individual', pan: 'PQRSX6789Z' }, { name: 'Asha', buyerType: 'Individual', pan: 'ABCDE1234F' }])
    expect(out.kyc.missing.some((m: Row) => m.name === 'Ravi')).toBe(true)
  })
  it('refuses an archived booking and a malformed id', async () => {
    await expect(call(b.bookingUpdateApplicants, { bookingId: 'B-../C-D1', applicants: [{ name: 'A' }] })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(b.bookingUpdateApplicants, { bookingId: 'C-D1', applicants: [{ name: 'A' }] })).rejects.toMatchObject({ code: 'invalid-argument' })
    fake.put('crm_bookings/B-D1', { ...get('crm_bookings/B-D1'), archived: true })
    await expect(update([{ name: 'A' }])).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

describe('bookingSetKyc upload', () => {
  it('refuses a wrong MIME type, including near-misses', async () => {
    for (const type of ['image/gif', 'application/x-msdownload', 'text/html', 'image/jpg ', 'application/pdf; charset=binary', 'APPLICATION/PDF', '']) {
      await expect(call(b.bookingSetKyc, upload({ type }))).rejects.toMatchObject({ code: 'invalid-argument' })
    }
    expect(fake.signed).toHaveLength(0)
  })
  it('accepts PDF, JPG and PNG', async () => {
    for (const [type, name] of [['application/pdf', 'a.pdf'], ['image/jpeg', 'a.jpg'], ['image/png', 'a.png']]) expect((await call(b.bookingSetKyc, upload({ type, name }))).contentType).toBe(type)
  })
  // BUG bookings.ts:108-111: only the declared MIME type is checked; the file name keeps any extension, so 'invoice.pdf.exe' is stored
  // under that name. Fix: require the name's extension to match the type (.pdf / .jpg|.jpeg / .png) or rewrite it from the type.
  it('stores the extension from the declared type and drops any other', async () => {
    const out = await call(b.bookingSetKyc, upload({ name: 'invoice.pdf.exe' }))
    expect(String(out.path)).toMatch(/-invoice\.pdf$/)
    expect(get('crm_customers/C-D1').kyc[0].PAN.name).toBe('invoice.pdf')
    const jpg = await call(b.bookingSetKyc, upload({ name: 'photo.png', type: 'image/jpeg' }))
    expect(String(jpg.path)).toMatch(/-photo\.jpg$/)
  })
  it('size: exactly 10 MB is accepted and capped in the signed URL; 10 MB + 1, zero, negative and non-numbers are refused', async () => {
    const out = await call(b.bookingSetKyc, upload({ size: 10 * MB }))
    expect(out.ok).toBe(true)
    expect(fake.signed[0].opts.extensionHeaders['x-goog-content-length-range']).toBe(`0,${10 * MB}`)
    expect(fake.signed[0].opts).toMatchObject({ action: 'write', contentType: 'application/pdf', version: 'v4' })
    for (const size of [10 * MB + 1, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, 'big', null, undefined]) {
      await expect(call(b.bookingSetKyc, upload({ size }))).rejects.toMatchObject({ code: 'invalid-argument' })
    }
    expect(fake.signed).toHaveLength(1)
  })
  it('path traversal in the file name never escapes the customer KYC folder', async () => {
    for (const name of ['../../../etc/passwd', '..\\..\\windows\\system32\\a.pdf', '/abs/a.pdf', 'C:\\Users\\a.pdf', '..', 'a/../../b.pdf']) {
      const out = await call(b.bookingSetKyc, upload({ name }))
      const path = String(out.path)
      expect(path.startsWith('crm-customers/C-D1/kyc/0/PAN/')).toBe(true)
      expect(path.split('/')).toHaveLength(6)
      expect(path.split('/')).not.toContain('..')
      expect(path).not.toMatch(/\\|:/)
    }
  })
  it('a file name over 200 characters is refused, exactly 200 is accepted', async () => {
    expect((await call(b.bookingSetKyc, upload({ name: `${'a'.repeat(196)}.pdf` }))).ok).toBe(true)
    await expect(call(b.bookingSetKyc, upload({ name: `${'a'.repeat(197)}.pdf` }))).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('refuses an applicant index out of range or not an integer', async () => {
    for (const applicant of [-1, 1, 0.5, '0', null, undefined, Number.NaN]) {
      await expect(call(b.bookingSetKyc, upload({ applicant }))).rejects.toMatchObject({ code: 'invalid-argument' })
    }
  })
  it('refuses an unknown action and an unknown document', async () => {
    await expect(call(b.bookingSetKyc, upload({ action: 'delete' }))).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(b.bookingSetKyc, upload({ docId: '../PAN' }))).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('records the upload against the right applicant only', async () => {
    fake.put('crm_customers/C-D1', { ...get('crm_customers/C-D1'), applicants: [{ name: 'Asha' }, { name: 'Ravi' }] })
    await call(b.bookingSetKyc, upload({ applicant: 1 }))
    const kyc = get('crm_customers/C-D1').kyc
    expect(kyc['1'].PAN.status).toBe('uploaded')
    expect(kyc['0']).toBeUndefined()
  })
})

describe('bookingSetKyc verify and waive', () => {
  const verify = (extra: Row = {}) => call(b.bookingSetKyc, { bookingId: 'B-D1', action: 'verify', applicant: 0, docId: 'PAN', ...extra })
  const waive = (reason: unknown) => call(b.bookingSetKyc, { bookingId: 'B-D1', action: 'waive', applicant: 0, docId: 'Aadhaar', reason })
  it('verify without an upload is refused, also after a waiver and for another applicant', async () => {
    await expect(verify()).rejects.toMatchObject({ code: 'failed-precondition' })
    await waive('Not available')
    await expect(verify({ docId: 'Aadhaar' })).rejects.toMatchObject({ code: 'failed-precondition' })
    fake.put('crm_customers/C-D1', { ...get('crm_customers/C-D1'), applicants: [{ name: 'Asha' }, { name: 'Ravi' }] })
    await call(b.bookingSetKyc, upload({ applicant: 1 }))
    await expect(verify()).rejects.toMatchObject({ code: 'failed-precondition' })
    expect((await verify({ applicant: 1 })).ok).toBe(true)
  })
  it('waive refuses blank, whitespace-only, non-string and over-long reasons; 300 characters is accepted', async () => {
    for (const reason of ['', '   ', '\n\t ', null, undefined, 42, 'x'.repeat(301)]) await expect(waive(reason)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(get('crm_customers/C-D1').kyc).toEqual({})
    expect((await waive(` ${'x'.repeat(300)} `)).ok).toBe(true)
    expect(get('crm_customers/C-D1').kyc['0'].Aadhaar).toMatchObject({ status: 'waived', reason: 'x'.repeat(300), by: 'acc@x.com' })
  })
  it('KYC changes never refuse and are mirrored as kycComplete on every booking of the customer', async () => {
    fake.put('crm_customers/C-D1', { ...get('crm_customers/C-D1'), dealIds: ['D1', 'D2', 'D3'] })
    fake.put('crm_bookings/B-D2', { dealId: 'D2', customerId: 'C-D1', status: 'confirmed', kycComplete: false })
    for (const docId of ['PAN', 'Aadhaar', 'Address proof']) await call(b.bookingSetKyc, { bookingId: 'B-D1', action: 'waive', applicant: 0, docId, reason: 'Seen in person' })
    expect(get('crm_bookings/B-D1').kycComplete).toBe(true)
    expect(get('crm_bookings/B-D2').kycComplete).toBe(true)
    expect(fake.docs.has('crm_bookings/B-D3')).toBe(false)
  })
  // BUG bookings.ts:51 (kycWarning) and dealTriggers.ts (missingKyc(..., lists.kycDocs)): hidden kycDocs are still required because
  // kycLib.requiredDocs ignores `active`, so an admin who hides a document can never reach kycComplete. Fix: pass
  // lists.kycDocs.filter(doc => doc.active) at both call sites.
  it('a KYC document the admin has hidden is not required', async () => {
    settings({ lists: { kycDocs: [{ id: 'Address proof', label: 'Address proof', active: false, mandatory: true, buyerTypes: [] }] } })
    for (const docId of ['PAN', 'Aadhaar']) await call(b.bookingSetKyc, { bookingId: 'B-D1', action: 'waive', applicant: 0, docId, reason: 'Seen' })
    expect(get('crm_bookings/B-D1').kycComplete).toBe(true)
  })
})

describe('bookingConfirm', () => {
  it('is never refused on missing KYC', async () => {
    fake.put('crm_customers/C-D1', { ...get('crm_customers/C-D1'), applicants: [{ name: 'A', buyerType: 'NRI' }, { name: 'B', buyerType: 'Company' }] })
    const out = await call(b.bookingConfirm, { bookingId: 'B-D1' })
    expect(out).toMatchObject({ ok: true, kycComplete: false })
    expect(String(out.warning)).toContain('Booking can proceed')
  })
  it('works when the customer document is missing altogether', async () => {
    fake.docs.delete('crm_customers/C-D1')
    expect((await call(b.bookingConfirm, { bookingId: 'B-D1' })).ok).toBe(true)
  })
  it('confirming twice is refused and keeps the first confirmer', async () => {
    await call(b.bookingConfirm, { bookingId: 'B-D1' })
    fake.actor = ADMIN
    await expect(call(b.bookingConfirm, { bookingId: 'B-D1' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(get('crm_bookings/B-D1').confirmedBy).toBe('acc@x.com')
  })
  it('confirming an archived or a cancelled booking is refused', async () => {
    await call(b.bookingArchive, { bookingId: 'B-D1', reason: 'Withdrew' })
    await expect(call(b.bookingConfirm, { bookingId: 'B-D1' })).rejects.toMatchObject({ code: 'failed-precondition' })
    fake.put('crm_bookings/B-D1', { ...get('crm_bookings/B-D1'), archived: false })
    await expect(call(b.bookingConfirm, { bookingId: 'B-D1' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(get('crm_bookings/B-D1').status).toBe('cancelled')
  })
  it('a missing booking is not-found', async () => {
    await expect(call(b.bookingConfirm, { bookingId: 'B-NOPE' })).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('bookingArchive', () => {
  it('archiving twice is refused and keeps the first reason', async () => {
    await call(b.bookingArchive, { bookingId: 'B-D1', reason: 'First' })
    fake.actor = ADMIN
    await expect(call(b.bookingArchive, { bookingId: 'B-D1', reason: 'Second' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(get('crm_bookings/B-D1')).toMatchObject({ cancelReason: 'First', archivedBy: 'acc@x.com' })
  })
  it('needs a real reason: blank, whitespace-only and over 300 characters are refused', async () => {
    for (const reason of ['', '  \n ', undefined, 7, 'r'.repeat(301)]) await expect(call(b.bookingArchive, { bookingId: 'B-D1', reason })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(get('crm_bookings/B-D1').archived).toBe(false)
    await call(b.bookingArchive, { bookingId: 'B-D1', reason: 'r'.repeat(300) })
    expect(get('crm_bookings/B-D1').archived).toBe(true)
  })
  it('never deletes: the booking, customer and payments stay; a confirmed booking can be archived', async () => {
    fake.put('crm_payments/D1-m1', { bookingId: 'B-D1', amount: 100 })
    await call(b.bookingConfirm, { bookingId: 'B-D1' })
    await call(b.bookingArchive, { bookingId: 'B-D1', reason: 'Withdrew' })
    expect(get('crm_bookings/B-D1')).toMatchObject({ status: 'cancelled', archived: true, dealId: 'D1' })
    expect(fake.docs.has('crm_customers/C-D1')).toBe(true)
    expect(get('crm_payments/D1-m1')).toEqual({ bookingId: 'B-D1', amount: 100 })
  })
})

describe('bookingAgreementStep', () => {
  const step = (status: string, track = 'ats') => call(b.bookingAgreementStep, { bookingId: 'B-D1', track, status })
  it('refuses skipping a step and going backward', async () => {
    await expect(step('Signed')).rejects.toMatchObject({ code: 'failed-precondition' })
    await step('Drafted')
    await step('Signed')
    await expect(step('Drafted')).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(step('Not started')).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(get('crm_bookings/B-D1').ats).toEqual({ status: 'Signed', version: 0 })
  })
  it('a repeat is a re-issue: version bumps each time and every step is logged with from, to and reissue', async () => {
    await step('Drafted')
    await step('Drafted')
    await step('Drafted')
    await step('Signed')
    expect(get('crm_bookings/B-D1').ats).toEqual({ status: 'Signed', version: 2 })
    expect(logs().map(l => [l.from, l.to, l.version, l.reissue])).toEqual([
      ['Not started', 'Drafted', 0, false], ['Drafted', 'Drafted', 1, true], ['Drafted', 'Drafted', 2, true], ['Drafted', 'Signed', 2, false],
    ])
    expect(logs().every(l => l.track === 'ats' && l.by === 'acc@x.com')).toBe(true)
  })
  it('the two tracks are independent', async () => {
    await step('Drafted', 'atb')
    expect(get('crm_bookings/B-D1').ats.status).toBe('Not started')
    expect(get('crm_bookings/B-D1').atb.status).toBe('Drafted')
  })
  it('a status the admin hid is unknown; the next step follows the admin order without it', async () => {
    settings({ lists: { agreementStatuses: [{ id: 'Not started', label: 'Not started', active: true }, { id: 'Drafted', label: 'Drafted', active: false }, { id: 'Signed', label: 'Signed', active: true }] } })
    await expect(step('Drafted')).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(await step('Signed')).toMatchObject({ status: 'Signed', version: 0 })
  })
  it('follows an admin reordering of the list', async () => {
    settings({ lists: { agreementStatuses: [{ id: 'Not started', label: 'Not started' }, { id: 'c-review', label: 'Legal review' }, { id: 'Drafted', label: 'Drafted' }, { id: 'Signed', label: 'Signed' }] } })
    await expect(step('Drafted')).rejects.toMatchObject({ code: 'failed-precondition' })
    await step('c-review')
    expect((await step('Drafted')).status).toBe('Drafted')
  })
  // BUG bookings.ts:164-166: when the booking's current status has since been hidden, indexOf returns -1, so the only step allowed is the
  // first status (a step backward) and the real next step is refused. Fix: locate the current status in the full list (hidden included) and
  // allow the first active status after it; never allow a lower position.
  it('a booking parked on a now-hidden status can move on, not back', async () => {
    fake.put('crm_bookings/B-D1', { ...get('crm_bookings/B-D1'), ats: { status: 'Drafted', version: 3 } })
    settings({ lists: { agreementStatuses: [{ id: 'Not started', label: 'Not started', active: true }, { id: 'Drafted', label: 'Drafted', active: false }, { id: 'Signed', label: 'Signed', active: true }] } })
    await expect(step('Not started')).rejects.toMatchObject({ code: 'failed-precondition' })
    expect((await step('Signed')).status).toBe('Signed')
  })
  it('an old booking with no track yet starts at the first status', async () => {
    const { ats: _drop, ...rest } = get('crm_bookings/B-D1')
    fake.put('crm_bookings/B-D1', rest)
    expect(await step('Not started')).toMatchObject({ status: 'Not started', version: 0 })
  })
  it('concurrent bumps are serialised: no lost version and one log per call', async () => {
    await step('Drafted')
    const results = await Promise.all([step('Drafted'), step('Drafted'), step('Drafted')])
    expect(results.map(r => r.version).sort()).toEqual([1, 2, 3])
    expect(get('crm_bookings/B-D1').ats).toEqual({ status: 'Drafted', version: 3 })
    expect(logs()).toHaveLength(4)
  })
  it('two concurrent forward steps from the same place cannot both move forward', async () => {
    const results = await Promise.allSettled([step('Drafted'), step('Signed')])
    const ok = results.filter(r => r.status === 'fulfilled')
    expect(ok.length).toBeGreaterThanOrEqual(1)
    expect(['Drafted', 'Signed']).toContain(get('crm_bookings/B-D1').ats.status)
    expect(logs().every(l => l.to !== 'Signed' || l.from === 'Drafted')).toBe(true)
  })
  it('refuses an archived booking, a missing booking, a blank status and a bad track without writing a log', async () => {
    await expect(step('')).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(step('Drafted', 'loan')).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(b.bookingAgreementStep, { bookingId: 'B-NOPE', track: 'ats', status: 'Drafted' })).rejects.toMatchObject({ code: 'not-found' })
    fake.put('crm_bookings/B-D1', { ...get('crm_bookings/B-D1'), archived: true })
    await expect(step('Drafted')).rejects.toBeTruthy()
    expect(logs()).toHaveLength(0)
  })
})
