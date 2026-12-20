// P4-18 edge cases: roles, versions, failed saves, KYC warn-only, template lifecycle, path safety, built-in placeholders.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_TEMPLATES } from './crm/bookingSettingsLib'
import { authed, createFake } from './phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('./phase4/testKit').createFake> }))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.current!.db }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => fake.current!.bucket }) }))
vi.mock('firebase-functions/v2/https', async () => (await import('./phase4/testKit')).httpsMock())
const letters = vi.hoisted(() => ({ paragraphs: [] as string[][] }))
vi.mock('./hr/pdf', async importOriginal => {
  const real = await importOriginal<typeof import('./hr/pdf')>()
  return { ...real, renderLetter: async (title: string, paragraphs: string[], entity: Parameters<typeof real.renderLetter>[2]) => { letters.paragraphs.push(paragraphs); return real.renderLetter(title, paragraphs, entity) } }
})
const mod = await import('./crmDocuments')

const BOOKING = { number: 'SDL/BKG/2026-27/0001', dealId: 'D1', unitId: 'u1', customerId: 'c1', projectId: 'palm', bookedOn: '2026-12-01', agreedValuePaise: 1_25_00_000_00, status: 'confirmed', archived: false }
const CUSTOMER = { applicants: [{ role: 'primary', name: 'Asha Rao', buyerType: 'individual' }], kyc: {} }
type Handler = (request: unknown) => Promise<Record<string, unknown>>
const call = (data: unknown, auth: unknown = authed('acc@x.com')) => (mod.issueCrmDocument as unknown as Handler)({ data, auth })
const rows = () => [...fake.current!.docs.entries()].filter(([path]) => path.startsWith('crm_documents/'))
const settings = (doc: Record<string, unknown>) => fake.current!.docs.set('shared_documents/crm_settings', { doc })

beforeEach(() => {
  letters.paragraphs = []
  fake.current = createFake()
  const { docs } = fake.current
  docs.set('allowlist/acc@x.com', { role: 'accounts' })
  docs.set('allowlist/exe@x.com', { role: 'executive' })
  docs.set('crm_bookings/B-D1', structuredClone(BOOKING))
  docs.set('crm_customers/c1', structuredClone(CUSTOMER))
  docs.set('crm_units/u1', { unitNo: 'V-7', project: 'palm' })
})

describe('issueCrmDocument: role check', () => {
  it('refuses a request with no auth, an unverified email and a caller not on the allowlist', async () => {
    await expect(call({ bookingId: 'B-D1', templateId: 'allotment' }, null)).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(call({ bookingId: 'B-D1', templateId: 'allotment' }, { token: { email: 'acc@x.com', email_verified: false } })).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(call({ bookingId: 'B-D1', templateId: 'allotment' }, authed('stranger@x.com'))).rejects.toMatchObject({ code: 'permission-denied' })
    expect(rows()).toHaveLength(0)
  })

  it('a portal customer (claim only, not on the allowlist) cannot issue', async () => {
    await expect(call({ bookingId: 'B-D1', templateId: 'allotment' }, authed('buyer@x.com', { portalCustomerId: 'c1' }))).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('the role check runs before any write, even for a bad template', async () => {
    await expect(call({ bookingId: 'B-D1', templateId: 'nope' }, authed('exe@x.com'))).rejects.toMatchObject({ code: 'permission-denied' })
    expect(fake.current!.files.size).toBe(0)
  })
})

describe('issueCrmDocument: versions', () => {
  it('re-issuing keeps the number and bumps the version, each with its own token and file', async () => {
    const results = []
    for (let i = 0; i < 3; i++) results.push(await call({ bookingId: 'B-D1', templateId: 'allotment' }))
    expect(results.map(r => r.version)).toEqual([1, 2, 3])
    expect(new Set(results.map(r => r.number)).size).toBe(1)
    const tokens = rows().map(([, data]) => data.pdfToken)
    expect(new Set(tokens).size).toBe(3)
    expect(fake.current!.files.size).toBe(3)
    expect(String(results[2].url)).toContain(`token=${(fake.current!.docs.get('crm_documents/B-D1_allotment_v3') as Record<string, unknown>).pdfToken}`)
  })

  it('a version number survives a gap: the highest version is followed, not the count of rows', async () => {
    await call({ bookingId: 'B-D1', templateId: 'allotment' })
    const v1 = fake.current!.docs.get('crm_documents/B-D1_allotment_v1') as Record<string, unknown>
    fake.current!.docs.set('crm_documents/B-D1_allotment_v5', { ...v1, version: 5 })
    expect(await call({ bookingId: 'B-D1', templateId: 'allotment' })).toMatchObject({ version: 6, number: v1.number })
  })

  it('versions are per booking and per template: another booking starts at v1 with a new number', async () => {
    fake.current!.docs.set('crm_bookings/B-D2', { ...BOOKING, dealId: 'D2' })
    const a = await call({ bookingId: 'B-D1', templateId: 'allotment' })
    const b = await call({ bookingId: 'B-D2', templateId: 'allotment' })
    expect(b).toMatchObject({ version: 1 })
    expect(b.number).not.toBe(a.number)
  })

  it('concurrent re-issues never leave two rows with the same version, and every row has its file', async () => {
    await call({ bookingId: 'B-D1', templateId: 'allotment' })
    const settled = await Promise.allSettled([call({ bookingId: 'B-D1', templateId: 'allotment' }), call({ bookingId: 'B-D1', templateId: 'allotment' })])
    const versions = rows().map(([, data]) => data.version)
    expect(new Set(versions).size).toBe(versions.length)
    for (const [, data] of rows()) expect(fake.current!.files.has(String(data.pdfPath))).toBe(true)
    // The fake has no transaction retry, so a loser surfaces the raw ALREADY_EXISTS; real Firestore retries on contention.
    expect(settled.some(result => result.status === 'fulfilled')).toBe(true)
  })
})

describe('issueCrmDocument: failed save', () => {
  it('removes only the new row; older versions and their files stay; the next issue reuses the version slot and number', async () => {
    const v1 = await call({ bookingId: 'B-D1', templateId: 'allotment' })
    await call({ bookingId: 'B-D1', templateId: 'allotment' })
    const before = structuredClone(fake.current!.docs.get('crm_documents/B-D1_allotment_v2'))
    fake.current!.failSave.on = true
    await expect(call({ bookingId: 'B-D1', templateId: 'allotment' })).rejects.toMatchObject({ code: 'internal' })
    expect(fake.current!.docs.has('crm_documents/B-D1_allotment_v3')).toBe(false)
    expect(fake.current!.docs.get('crm_documents/B-D1_allotment_v2')).toEqual(before)
    expect(fake.current!.files.size).toBe(2)
    fake.current!.failSave.on = false
    expect(await call({ bookingId: 'B-D1', templateId: 'allotment' })).toMatchObject({ version: 3, number: v1.number })
  })

  it('a failed first issue leaves no row at all', async () => {
    fake.current!.failSave.on = true
    await expect(call({ bookingId: 'B-D1', templateId: 'booking-confirmation' })).rejects.toMatchObject({ code: 'internal' })
    expect(rows()).toHaveLength(0)
  })
})

describe('issueCrmDocument: KYC warns, never refuses', () => {
  it('issues when the customer document is missing', async () => {
    fake.current!.docs.delete('crm_customers/c1')
    const result = await call({ bookingId: 'B-D1', templateId: 'allotment' })
    expect(result.version).toBe(1)
    expect(typeof result.kycWarning).toBe('boolean')
  })

  it('issues when the booking has no customer at all', async () => {
    fake.current!.docs.set('crm_bookings/B-D1', { ...BOOKING, customerId: '' })
    const result = await call({ bookingId: 'B-D1', templateId: 'allotment' })
    expect(result.version).toBe(1)
    expect((fake.current!.docs.get(`crm_documents/${result.id}`) as Record<string, unknown>).customerId).toBe('')
  })

  it('lists every missing mandatory document on the row', async () => {
    settings({ lists: { kycDocs: [{ id: 'pan', label: 'PAN', mandatory: true, buyerTypes: [] }] } })
    const result = await call({ bookingId: 'B-D1', templateId: 'possession' })
    expect(result.kycWarning).toBe(true)
    const row = fake.current!.docs.get(`crm_documents/${result.id}`) as { kycMissing: string[] }
    expect(row.kycMissing.some(item => item.includes('PAN'))).toBe(true)
  })
})

describe('issueCrmDocument: template lifecycle', () => {
  it('a built-in template the admin hid cannot be issued', async () => {
    settings({ bookings: { templates: [{ id: 'allotment', hidden: true }] } })
    await expect(call({ bookingId: 'B-D1', templateId: 'allotment' })).rejects.toMatchObject({ code: 'not-found' })
    expect(rows()).toHaveLength(0)
  })

  it('an admin template can be issued, and once deleted or hidden it is refused while earlier rows stay', async () => {
    const custom = { id: 'welcome-note', label: 'Welcome', title: 'Welcome', body: 'Dear {{customer.name}}', series: 'WEL', portalVisible: true }
    settings({ bookings: { templates: [custom] } })
    const first = await call({ bookingId: 'B-D1', templateId: 'welcome-note' })
    expect(first).toMatchObject({ version: 1, portalVisible: true })
    settings({ bookings: { templates: [] } })
    await expect(call({ bookingId: 'B-D1', templateId: 'welcome-note' })).rejects.toMatchObject({ code: 'not-found' })
    settings({ bookings: { templates: [{ ...custom, hidden: true }] } })
    await expect(call({ bookingId: 'B-D1', templateId: 'welcome-note' })).rejects.toMatchObject({ code: 'not-found' })
    expect(fake.current!.docs.has(`crm_documents/${first.id}`)).toBe(true)
    expect(fake.current!.files.has(String(first.path))).toBe(true)
  })

  it('an admin template whose id is not a safe slug is dropped by the settings and cannot be issued', async () => {
    settings({ bookings: { templates: [{ id: 'Bad Id', label: 'Bad', body: 'x', series: 'BAD' }] } })
    await expect(call({ bookingId: 'B-D1', templateId: 'Bad Id' })).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('issueCrmDocument: ids and storage paths', () => {
  it.each(['..', '.', '../B-D1', 'B-D1/..', 'a/b', '/B-D1', '__x__', '', '   '])('refuses booking id %j', async bookingId => {
    await expect(call({ bookingId, templateId: 'allotment' })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(fake.current!.files.size).toBe(0)
  })

  it.each(['..', '../allotment', 'allotment/../../x', 'a/b', '__x__'])('refuses template id %j', async templateId => {
    await expect(call({ bookingId: 'B-D1', templateId })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('refuses non-string ids', async () => {
    await expect(call({ bookingId: 42, templateId: 'allotment' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call({ bookingId: 'B-D1', templateId: ['allotment'] })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(null)).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('takes a 200 character id and refuses 201', async () => {
    await expect(call({ bookingId: 'b'.repeat(200), templateId: 'allotment' })).rejects.toMatchObject({ code: 'not-found' })
    await expect(call({ bookingId: 'b'.repeat(201), templateId: 'allotment' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('a Windows-style id with backslashes stays one path segment under crm-documents/', async () => {
    const id = 'B-..\\..\\x'
    fake.current!.docs.set(`crm_bookings/${id}`, structuredClone(BOOKING))
    const result = await call({ bookingId: id, templateId: 'allotment' })
    expect(String(result.path).startsWith('crm-documents/')).toBe(true)
    expect(String(result.path).split('/')).toHaveLength(3)
    expect(String(result.url)).not.toContain('/../')
  })

  it('a demand/receipt/design change id from another booking is refused', async () => {
    fake.current!.docs.set('crm_demands/dm1', { bookingId: 'B-OTHER', number: 'X', amountPaise: 1, dueOn: '2026-12-30' })
    await expect(call({ bookingId: 'B-D1', templateId: 'demand', demandId: 'dm1' })).rejects.toMatchObject({ code: 'not-found' })
    await expect(call({ bookingId: 'B-D1', templateId: 'demand', demandId: '../dm1' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call({ bookingId: 'B-D1', templateId: 'receipt', receiptId: 'missing' })).rejects.toMatchObject({ code: 'not-found' })
    expect(rows()).toHaveLength(0)
  })
})

describe('built-in templates leave no placeholder', () => {
  const SPARSE = { entity: { name: 'E', address: '' }, project: { name: '' }, customer: { applicants: [] }, unit: { no: '' }, booking: {}, now: new Date('2026-12-20T05:00:00Z') }
  // BUG crmDocuments.ts:53 (renderBody) -> documentLib.ts:86 skips empty values, so `{{customer.name}}`, `{{unit.no}}`, `{{amount}}`...
  // survive into the letter when a fact is missing. Fix: in renderBody strip what is left, e.g.
  // `return fillDocument(body, values).replace(/\{\{\s*[\w.-]+\s*\}\}/g, '')` (or print a dash), so no `{{` reaches the PDF.
  it.each(BUILTIN_TEMPLATES.map(item => [item.id, item] as const))('%s renders without {{ even with an almost empty context', (_id, template) => {
    expect(mod.renderBody(template.id as never, template.body, SPARSE as never)).not.toContain('{{')
  })

  it.each(BUILTIN_TEMPLATES.filter(item => !['demand', 'receipt'].includes(item.id)).map(item => [item.id] as const))('%s issues end to end without a demand, receipt or design change', async templateId => {
    const result = await call({ bookingId: 'B-D1', templateId })
    expect(fake.current!.files.get(String(result.path))!.data.subarray(0, 4).toString()).toBe('%PDF')
  })

  it('a fully known booking renders its confirmation letter with no {{', async () => {
    await call({ bookingId: 'B-D1', templateId: 'booking-confirmation' })
    expect(letters.paragraphs.flat().join('\n')).not.toContain('{{')
  })

  // BUG crmDocuments.ts:156-161: the callable lets staff issue the demand (or receipt) template with no demandId, and the letter
  // then prints `{{amount}}`. Fix as above in renderBody, and/or refuse kind demand/receipt without its record (failed-precondition).
  it('the demand and receipt templates are refused without their record, and nothing is stored', async () => {
    await expect(call({ bookingId: 'B-D1', templateId: 'demand' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(call({ bookingId: 'B-D1', templateId: 'receipt' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(rows()).toHaveLength(0)
  })

  // Same bug, reached through the warn-only KYC path: a booking whose customer doc is gone prints `Dear {{customer.name}}`.
  it('a booking whose customer record is missing prints no {{ in the letter', async () => {
    fake.current!.docs.delete('crm_customers/c1')
    await call({ bookingId: 'B-D1', templateId: 'allotment' })
    expect(letters.paragraphs.flat().join('\n')).not.toContain('{{')
  })
})
