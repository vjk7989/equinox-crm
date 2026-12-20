import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const ref = (path: string): Record<string, unknown> => ({
    path,
    get: async () => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }),
    update: async (patch: Data) => { docs.set(path, { ...(docs.get(path) as Data), ...structuredClone(patch) }) },
    collection: (name: string) => ({ doc: () => ref(`${path}/${name}/${docs.size}`) }),
  })
  const tx = {
    get: (r: { get: () => unknown }) => r.get(),
    update: (r: { path: string }, patch: Data) => docs.set(r.path, { ...(docs.get(r.path) as Data), ...patch }),
    create: (r: { path: string }, data: Data) => docs.set(r.path, data),
  }
  return { docs, actor: { email: 'a@x.com', isAdmin: false, isHr: false, role: 'accounts' } as Record<string, unknown>, signed: [] as unknown[], db: { doc: ref, runTransaction: async (run: (t: unknown) => unknown) => run(tx) } }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => ({ file: (path: string) => ({ getSignedUrl: async (opts: unknown) => { fake.signed.push({ path, opts }); return ['https://signed.example/' + path] } }) }) }) }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (handler: unknown) => handler,
  HttpsError: class extends Error { constructor(public code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => fake.actor }))

const b = await import('./bookings')
const call = (fn: unknown, data: unknown) => (fn as (r: unknown) => Promise<Record<string, unknown>>)({ data })
const get = (path: string) => fake.docs.get(path) as Record<string, any>

beforeEach(() => {
  fake.docs.clear(); fake.signed.length = 0
  fake.actor = { email: 'a@x.com', isAdmin: false, isHr: false, role: 'accounts' }
  fake.docs.set('shared_documents/crm_settings', { doc: {} })
  fake.docs.set('crm_customers/C-D1', { applicants: [{ role: 'primary', name: 'Asha', buyerType: 'Individual' }], dealIds: ['D1'], kyc: {} })
  fake.docs.set('crm_bookings/B-D1', { dealId: 'D1', customerId: 'C-D1', status: 'provisional', execEmail: 'e@x.com', kycComplete: false, ats: { status: 'Not started', version: 0 }, atb: { status: 'Not started', version: 0 } })
})

describe('bookingConfirm (warn only)', () => {
  it('confirms with KYC missing and returns the missing list', async () => {
    const out = await call(b.bookingConfirm, { bookingId: 'B-D1' })
    expect(out.ok).toBe(true)
    expect(out.kycComplete).toBe(false)
    expect((out.missing as unknown[]).length).toBeGreaterThan(0)
    expect(get('crm_bookings/B-D1')).toMatchObject({ status: 'confirmed', kycComplete: false, confirmedBy: 'a@x.com' })
  })
  it('stores kycComplete true when every mandatory doc is verified', async () => {
    const kyc = { PAN: { status: 'verified' }, Aadhaar: { status: 'verified' }, 'Address proof': { status: 'verified' } }
    fake.docs.set('crm_customers/C-D1', { applicants: [{ name: 'Asha', buyerType: 'Individual' }], dealIds: ['D1'], kyc: { 0: kyc } })
    expect((await call(b.bookingConfirm, { bookingId: 'B-D1' })).kycComplete).toBe(true)
  })
  it('refuses a role without confirm and a non-provisional booking', async () => {
    fake.actor = { email: 'x@x.com', isAdmin: false, isHr: false, role: 'executive' }
    await expect(call(b.bookingConfirm, { bookingId: 'B-D1' })).rejects.toMatchObject({ code: 'permission-denied' })
    fake.actor = { email: 'x@x.com', isAdmin: true, isHr: true, role: 'admin' }
    await call(b.bookingConfirm, { bookingId: 'B-D1' })
    await expect(call(b.bookingConfirm, { bookingId: 'B-D1' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('roles come from settings', async () => {
    fake.actor = { email: 'x@x.com', isAdmin: false, isHr: false, role: 'executive' }
    fake.docs.set('shared_documents/crm_settings', { doc: { bookings: { roles: { confirm: ['executive'] } } } })
    expect((await call(b.bookingConfirm, { bookingId: 'B-D1' })).ok).toBe(true)
  })
})

describe('bookingUpdateApplicants', () => {
  it('replaces applicants, derives phone and PAN keys, refreshes kycComplete', async () => {
    const out = await call(b.bookingUpdateApplicants, { bookingId: 'B-D1', applicants: [{ name: ' Asha ', phone: '+91 98765 43210', pan: 'abcde1234f', buyerType: 'NRI' }, { name: 'Ravi' }] })
    expect(out.ok).toBe(true)
    expect(get('crm_customers/C-D1')).toMatchObject({ phones: ['9876543210'], pans: ['ABCDE1234F'] })
    expect(get('crm_customers/C-D1').applicants.map((a: Row) => a.role)).toEqual(['primary', 'co-applicant'])
  })
  it('rejects an unknown buyer type, empty names and too many applicants; the owning executive may edit', async () => {
    await expect(call(b.bookingUpdateApplicants, { bookingId: 'B-D1', applicants: [{ name: 'A', buyerType: 'Alien' }] })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(b.bookingUpdateApplicants, { bookingId: 'B-D1', applicants: [{ name: '' }] })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(b.bookingUpdateApplicants, { bookingId: 'B-D1', applicants: Array(5).fill({ name: 'A' }) })).rejects.toMatchObject({ code: 'invalid-argument' })
    fake.actor = { email: 'e@x.com', isAdmin: false, isHr: false, role: 'executive' }
    expect((await call(b.bookingUpdateApplicants, { bookingId: 'B-D1', applicants: [{ name: 'A' }] })).ok).toBe(true)
  })
})
type Row = Record<string, unknown>

describe('bookingSetKyc', () => {
  it('gives a signed upload URL under the customer path and records the file', async () => {
    fake.actor = { email: 'e@x.com', isAdmin: false, isHr: false, role: 'executive' }
    const out = await call(b.bookingSetKyc, { bookingId: 'B-D1', action: 'upload', applicant: 0, docId: 'PAN', name: 'pan card.pdf', type: 'application/pdf', size: 1000 })
    expect(String(out.path)).toMatch(/^crm-customers\/C-D1\/kyc\/0\/PAN\/.+-pan_card\.pdf$/)
    expect(out.url).toContain('https://signed.example/')
    expect(get('crm_customers/C-D1').kyc[0].PAN).toMatchObject({ status: 'uploaded', by: 'e@x.com' })
  })
  it('rejects bad files, unknown docs and unknown applicants', async () => {
    const base = { bookingId: 'B-D1', action: 'upload', applicant: 0, docId: 'PAN', name: 'a.pdf', type: 'application/pdf', size: 10 }
    await expect(call(b.bookingSetKyc, { ...base, type: 'text/html' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(b.bookingSetKyc, { ...base, size: 99_999_999 })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(b.bookingSetKyc, { ...base, docId: 'Nope' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(b.bookingSetKyc, { ...base, applicant: 3 })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('verify needs the KYC role and an uploaded file; waive needs a reason', async () => {
    await expect(call(b.bookingSetKyc, { bookingId: 'B-D1', action: 'verify', applicant: 0, docId: 'PAN' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await call(b.bookingSetKyc, { bookingId: 'B-D1', action: 'upload', applicant: 0, docId: 'PAN', name: 'a.pdf', type: 'application/pdf', size: 10 })
    expect((await call(b.bookingSetKyc, { bookingId: 'B-D1', action: 'verify', applicant: 0, docId: 'PAN' })).ok).toBe(true)
    expect(get('crm_customers/C-D1').kyc[0].PAN.status).toBe('verified')
    await expect(call(b.bookingSetKyc, { bookingId: 'B-D1', action: 'waive', applicant: 0, docId: 'Aadhaar', reason: ' ' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await call(b.bookingSetKyc, { bookingId: 'B-D1', action: 'waive', applicant: 0, docId: 'Aadhaar', reason: 'Not available' })
    expect(get('crm_customers/C-D1').kyc[0].Aadhaar.status).toBe('waived')
    fake.actor = { email: 'e@x.com', isAdmin: false, isHr: false, role: 'executive' }
    await expect(call(b.bookingSetKyc, { bookingId: 'B-D1', action: 'verify', applicant: 0, docId: 'PAN' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('bookingAgreementStep', () => {
  it('follows the admin order, logs each step and bumps the version on re-issue', async () => {
    await expect(call(b.bookingAgreementStep, { bookingId: 'B-D1', track: 'ats', status: 'Signed' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(await call(b.bookingAgreementStep, { bookingId: 'B-D1', track: 'ats', status: 'Drafted' })).toMatchObject({ status: 'Drafted', version: 0 })
    expect(await call(b.bookingAgreementStep, { bookingId: 'B-D1', track: 'ats', status: 'Drafted' })).toMatchObject({ version: 1 })
    expect(get('crm_bookings/B-D1').atb.status).toBe('Not started')
    expect([...fake.docs.keys()].filter(k => k.includes('/log/'))).toHaveLength(2)
  })
  it('refuses a cancelled booking, a bad track and a role without issueDocument', async () => {
    await expect(call(b.bookingAgreementStep, { bookingId: 'B-D1', track: 'x', status: 'Drafted' })).rejects.toMatchObject({ code: 'invalid-argument' })
    fake.docs.set('crm_bookings/B-D1', { ...get('crm_bookings/B-D1'), status: 'cancelled' })
    await expect(call(b.bookingAgreementStep, { bookingId: 'B-D1', track: 'ats', status: 'Drafted' })).rejects.toMatchObject({ code: 'failed-precondition' })
    fake.actor = { email: 'x@x.com', isAdmin: false, isHr: false, role: 'executive' }
    await expect(call(b.bookingAgreementStep, { bookingId: 'B-D1', track: 'ats', status: 'Drafted' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('bookingArchive', () => {
  it('cancels and archives, never deletes, and needs a reason', async () => {
    await expect(call(b.bookingArchive, { bookingId: 'B-D1', reason: '' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await call(b.bookingArchive, { bookingId: 'B-D1', reason: 'Buyer withdrew' })
    expect(get('crm_bookings/B-D1')).toMatchObject({ status: 'cancelled', archived: true, archivedBy: 'a@x.com', cancelReason: 'Buyer withdrew' })
    await expect(call(b.bookingArchive, { bookingId: 'B-D1', reason: 'again' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('rejects a malformed booking id', async () => {
    await expect(call(b.bookingArchive, { bookingId: '../x', reason: 'r' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})
