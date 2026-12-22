// Commission accrual must not depend on how complete the partner registry is.
import { beforeEach, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)

const { syncBookingCommission } = await import('../finance/commissions')

beforeEach(() => {
  fake.reset()
  fake.docs.set('crm_deals/D1', { leadId: 'L1' })
  fake.docs.set('crm_leads/L1', { partner: 'c-old111' })
  fake.docs.set('crm_bookings/B-D1', { dealId: 'D1', status: 'confirmed', bookedOn: '2026-11-01', agreedValuePaise: 10000000, projectId: 'regal', unitId: 'U1', ats: { status: 'Signed' }, kycComplete: true })
  fake.docs.set('shared_documents/crm_settings', { doc: { finance: { tax: { homeState: 'Telangana' } }, commission: { rules: [{ id: 'r1', partnerId: '*', projectId: '*', kind: 'percent', rateBp: 200 }] } } })
})

it.each([
  ['no registry entry', null],
  ['an empty entry', {}],
  ['a migrated entry with no tax ids', { status: 'active', name: 'Old', pan: '', gstin: '', reraNo: '', kyc: [], agreements: [], version: 1 }],
  ['a pending entry', { status: 'pending', name: 'Old' }],
  ['an archived entry', { status: 'active', archived: true }],
  ['an expired registration', { status: 'active', reraExpiry: '2020-01-01' }],
])('accrues for a partner with %s', async (_label, entry) => {
  if (entry) fake.docs.set('crm_partners/c-old111', entry)
  await syncBookingCommission(fake.db, 'B-D1')
  expect(fake.docs.get('crm_commissions/C-B-D1')).toMatchObject({ partnerId: 'c-old111', kind: 'accrual' })
})
