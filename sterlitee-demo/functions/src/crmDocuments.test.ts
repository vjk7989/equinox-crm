import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_TEMPLATES } from './crm/bookingSettingsLib'
import { DEFAULT_LISTS } from './crm/listsLib'
import { authed, createFake } from './phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('./phase4/testKit').createFake> }))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.current!.db }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => fake.current!.bucket }) }))
vi.mock('firebase-functions/v2/https', async () => (await import('./phase4/testKit')).httpsMock())
const mod = await import('./crmDocuments')

const BOOKING = { number: 'SDL/BKG/2026-27/0001', dealId: 'D1', unitId: 'u1', customerId: 'c1', projectId: 'palm', bookedOn: '2026-12-01', agreedValuePaise: 1_25_00_000_00, status: 'confirmed', archived: false }
const CUSTOMER = { applicants: [{ role: 'primary', name: 'Asha Rao', buyerType: 'individual' }], kyc: {} }
const call = (data: unknown, email = 'acc@x.com') => (mod.issueCrmDocument as unknown as (r: unknown) => Promise<Record<string, unknown>>)({ data, auth: authed(email) })

beforeEach(() => {
  fake.current = createFake()
  const { docs } = fake.current
  docs.set('allowlist/acc@x.com', { role: 'accounts' })
  docs.set('allowlist/exe@x.com', { role: 'executive' })
  docs.set('crm_bookings/B-D1', structuredClone(BOOKING))
  docs.set('crm_customers/c1', structuredClone(CUSTOMER))
  docs.set('crm_units/u1', { unitNo: 'V-7', project: 'palm' })
})

describe('issueCrmDocument', () => {
  it('numbers, versions and stores the PDF with a token; portalVisible comes from the template', async () => {
    const first = await call({ bookingId: 'B-D1', templateId: 'booking-confirmation' })
    expect(first).toMatchObject({ id: 'B-D1_booking-confirmation_v1', version: 1, portalVisible: true, path: 'crm-documents/B-D1/booking-confirmation_v1.pdf' })
    expect(String(first.number)).toMatch(/^SDL\/BKG\/\d{4}-\d{2}\/0001$/)
    expect(String(first.url)).toContain('/crm-documents%2FB-D1%2Fbooking-confirmation_v1.pdf?alt=media&token=')
    const file = fake.current!.files.get('crm-documents/B-D1/booking-confirmation_v1.pdf')!
    expect(file.data.subarray(0, 4).toString()).toBe('%PDF')
    const row = fake.current!.docs.get('crm_documents/B-D1_booking-confirmation_v1') as Record<string, unknown>
    expect(row).toMatchObject({ kind: 'booking-confirmation', bookingId: 'B-D1', customerId: 'c1', issuedBy: 'acc@x.com', portalVisible: true, entityId: 'sterlitee-developers-llp', archived: false })
    expect(row.pdfToken).toBeTruthy()

    const second = await call({ bookingId: 'B-D1', templateId: 'booking-confirmation' })
    expect(second).toMatchObject({ version: 2, number: first.number })
    expect(fake.current!.docs.has('crm_documents/B-D1_booking-confirmation_v1')).toBe(true)
    const other = await call({ bookingId: 'B-D1', templateId: 'allotment' })
    expect(other.number).toMatch(/^SDL\/ALT\/\d{4}-\d{2}\/0001$/)
  })

  it('the design-change quote is not portal visible', async () => {
    expect(await call({ bookingId: 'B-D1', templateId: 'design-change-quote' })).toMatchObject({ portalVisible: false })
  })

  it('refuses a caller without the issueDocument role, and settings can change the roles', async () => {
    await expect(call({ bookingId: 'B-D1', templateId: 'allotment' }, 'exe@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    fake.current!.docs.set('shared_documents/crm_settings', { doc: { bookings: { roles: { issueDocument: ['executive'] } } } })
    await expect(call({ bookingId: 'B-D1', templateId: 'allotment' }, 'exe@x.com')).resolves.toMatchObject({ version: 1 })
  })

  it('missing KYC only sets kycWarning; the document is still issued', async () => {
    fake.current!.docs.set('shared_documents/crm_settings', { doc: { lists: { kycDocs: [{ id: 'pan', label: 'PAN', mandatory: true, buyerTypes: [] }] } } })
    const result = await call({ bookingId: 'B-D1', templateId: 'allotment' })
    expect(result.kycWarning).toBe(true)
    expect(fake.current!.docs.get(`crm_documents/${result.id}`)).toMatchObject({ kycWarning: true })
    fake.current!.docs.set('crm_customers/c1', { ...CUSTOMER, kyc: { 0: Object.fromEntries([...DEFAULT_LISTS.kycDocs.map(item => item.id), 'pan'].map(id => [id, { status: 'verified' }])) } })
    expect((await call({ bookingId: 'B-D1', templateId: 'allotment' })).kycWarning).toBe(false)
  })

  it('removes the new row when the PDF cannot be saved, and keeps earlier versions', async () => {
    await call({ bookingId: 'B-D1', templateId: 'allotment' })
    fake.current!.failSave.on = true
    await expect(call({ bookingId: 'B-D1', templateId: 'allotment' })).rejects.toMatchObject({ code: 'internal' })
    expect(fake.current!.docs.has('crm_documents/B-D1_allotment_v1')).toBe(true)
    expect(fake.current!.docs.has('crm_documents/B-D1_allotment_v2')).toBe(false)
  })

  it('refuses unknown or archived bookings, hidden templates and bad ids', async () => {
    await expect(call({ bookingId: 'nope', templateId: 'allotment' })).rejects.toMatchObject({ code: 'not-found' })
    await expect(call({ bookingId: 'B-D1', templateId: 'nope' })).rejects.toMatchObject({ code: 'not-found' })
    await expect(call({ bookingId: 'a/b', templateId: 'allotment' })).rejects.toMatchObject({ code: 'invalid-argument' })
    fake.current!.docs.set('crm_bookings/B-D1', { ...BOOKING, archived: true })
    await expect(call({ bookingId: 'B-D1', templateId: 'allotment' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('issueDocumentInternal takes context overrides and needs no role', async () => {
    const result = await mod.issueDocumentInternal(fake.current!.db as never, { bookingId: 'B-D1', templateId: 'possession', issuedBy: 'system', booking: { possessionOn: '2027-01-05', dlpEndsOn: '2028-01-05' } })
    expect(result).toMatchObject({ version: 1, portalVisible: true })
    expect(fake.current!.docs.get(`crm_documents/${result.id}`)).toMatchObject({ kind: 'possession', issuedBy: 'system' })
  })
})

describe('renderBody', () => {
  const FULL = {
    entity: { name: 'Sterlitee Developers LLP', address: 'Bengaluru' }, project: { name: 'Palm Grove' }, customer: { applicants: [{ name: 'Asha Rao' }] }, unit: { no: 'V-7' },
    booking: { number: 'N1', bookedOn: '2026-12-01', agreedValuePaise: 12_500_000_00, possessionOn: '2027-01-05', dlpEndsOn: '2028-01-05' },
    demand: { number: 'D1', amountPaise: 500_000_00, dueOn: '2026-12-30' }, receipt: { number: 'R1', amountPaise: 500_000_00, mode: 'UPI', reference: 'abc', receivedOn: '2026-12-20' },
    designChange: { request: 'Move wall', quotePaise: 150_000_00 }, now: new Date('2026-12-20T05:00:00Z'),
  }
  it.each(BUILTIN_TEMPLATES.map(item => [item.id, item] as const))('leaves no {{token}} in the built-in %s template', (_id, template) => {
    const out = mod.renderBody(template.id as never, template.body, FULL)
    expect(out).not.toContain('{{')
    expect(out).toContain('Asha Rao')
  })
  it('prints the agreed value and booking date in the confirmation', () => {
    const out = mod.renderBody('booking-confirmation', BUILTIN_TEMPLATES[0].body, FULL)
    expect(out).toContain('Rs. 1,25,00,000')
    expect(out).toContain('1 Dec 2026')
  })
  it('gives a quote a 15 day validity', () => {
    expect(mod.renderBody('design-change-quote', BUILTIN_TEMPLATES[5].body, FULL)).toContain('valid until 4 Jan 2027')
  })
})

describe('execEmail stamping', () => {
  it('copies the booking exec email (lowercased) onto the document, falling back to the customer', async () => {
    fake.current!.docs.set('crm_bookings/B-D1', { ...BOOKING, execEmail: 'Exec@X.com' })
    const first = await call({ bookingId: 'B-D1', templateId: 'allotment' })
    expect(fake.current!.docs.get(`crm_documents/${first.id}`)).toMatchObject({ execEmail: 'exec@x.com' })
    fake.current!.docs.set('crm_bookings/B-D1', { ...BOOKING })
    fake.current!.docs.set('crm_customers/c1', { ...CUSTOMER, execEmail: 'Cust@x.com' })
    const second = await call({ bookingId: 'B-D1', templateId: 'booking-confirmation' })
    expect(fake.current!.docs.get(`crm_documents/${second.id}`)).toMatchObject({ execEmail: 'cust@x.com' })
  })
  it('is an empty string, not missing, when nobody owns the booking', async () => {
    const result = await call({ bookingId: 'B-D1', templateId: 'allotment' })
    expect(fake.current!.docs.get(`crm_documents/${result.id}`)).toMatchObject({ execEmail: '' })
  })
})
