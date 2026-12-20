import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './collection.testutil'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('./collection.testutil')).storageMock)
vi.mock('./hr/pdf', () => ({ renderLetter: async () => new Uint8Array([1, 2, 3]) }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { runDemandDaily } = await import('./demands')
type Fn = (r: unknown) => Promise<any>
const as = (email: string, data: unknown) => ({ auth: { token: { email, email_verified: true } }, data })
const at = (day: string) => Date.parse(`${day}T05:00:00Z`)
const demands = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_demands/'))
const mails = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('mail_outbox/')).map(([, data]) => data)

beforeEach(() => {
  fake.reset()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('crm_bookings/B1', { execEmail: 'exe@x.com', number: 'B-1', customerId: 'C1', unitId: 'U1', status: 'confirmed' })
  fake.docs.set('crm_customers/C1', { applicants: [{ name: 'Ravi', email: 'r@x.com' }] })
  fake.docs.set('crm_units/U1', { project: 'Regal Park', unitNo: '12' })
  const base = { bookingId: 'B1', customerId: 'C1', projectId: 'regal', amount: 100000, paid: 0, status: 'Due' }
  fake.docs.set('crm_payments/P1', { ...base, milestone: 'Booking', due: '2026-12-25', track: 'atb' })
  fake.docs.set('crm_payments/P2', { ...base, milestone: 'Slab', due: '2026-12-25', rowKey: 'slab', needsCertification: true })
  fake.docs.set('crm_payments/P3', { ...base, milestone: 'Later', due: '2027-03-01' })
})

describe('demand tax snapshot and tags', () => {
  it('stamps the unit and GST added on top for the construction track', async () => {
    await runDemandDaily(fake.db, at('2026-12-20'))
    const [, demand] = demands()[0]
    expect(demand).toMatchObject({ unitId: 'U1', amountPaise: 10500000, tax: { taxable: 10000000, cgst: 250000, sgst: 250000, igst: 0, grossPaise: 10500000 } })
    expect(demand.tax.byRow).toHaveLength(1)
  })
  it('a later rate change never alters the stored tax', async () => {
    await runDemandDaily(fake.db, at('2026-12-20'))
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: { tax: { trackDefault: { atb: { mode: 'exclusive', rateBp: 1800 } } } } } })
    expect(demands()[0][1].tax.cgst).toBe(250000)
    await runDemandDaily(fake.db, at('2026-12-21'))
    expect(demands()[0][1].tax.cgst).toBe(250000)
  })
  it('land rows are exempt', async () => {
    fake.docs.set('crm_payments/P1', { ...fake.docs.get('crm_payments/P1'), track: 'ats' })
    await runDemandDaily(fake.db, at('2026-12-20'))
    expect(demands()[0][1].tax).toMatchObject({ taxable: 10000000, cgst: 0, sgst: 0, igst: 0 })
  })
})
