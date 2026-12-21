import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

const handlers: Record<string, (e: unknown) => Promise<void>> = {}
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('../collection.testutil')).storageMock)
vi.mock('../hr/pdf', () => ({ renderLetter: async () => new Uint8Array([1]) }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (path: string, h: (e: unknown) => Promise<void>) => (handlers[path] = h) }))

const { syncBookingCommission } = await import('./commissions')
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const db = fake.db
const sync = () => syncBookingCommission(db, 'B-D1')
const booking = (patch: Record<string, unknown> = {}) => fake.docs.set('crm_bookings/B-D1', { ...(row('crm_bookings/B-D1') ?? {}), ...patch })
const commissions = () => [...fake.docs.keys()].filter(k => k.startsWith('crm_commissions/')).sort()

beforeEach(() => {
  fake.reset()
  fake.docs.set('crm_deals/D1', { leadId: 'L1' })
  fake.docs.set('crm_leads/L1', { partner: 'cp1' })
  fake.docs.set('crm_bookings/B-D1', { dealId: 'D1', status: 'confirmed', bookedOn: '2026-11-01', agreedValuePaise: 10000000, projectId: 'regal', unitId: 'U1', ats: { status: 'Not started' }, kycComplete: false })
  fake.docs.set('shared_documents/crm_settings', { doc: { commission: { rules: [{ id: 'r1', partnerId: '*', projectId: '*', kind: 'percent', rateBp: 200 }], clawback: { enabled: true, mode: 'percent', rateBp: 5000 } } } })
})

describe('commission accruals', () => {
  it('accrues 2% of the agreement value when confirmed, with a rule snapshot and tags', async () => {
    await sync()
    const entry = row('crm_commissions/C-B-D1')
    expect(entry).toMatchObject({ kind: 'accrual', partnerId: 'cp1', basePaise: 10000000, accruedPaise: 200000, status: 'accrued', projectId: 'regal', fy: '2026-27' })
    expect(entry.ruleSnapshot.id).toBe('r1')
    expect(entry.eligibility.missing).toEqual(['agreementSigned', 'kycValid', 'invoiceReceived'])
    expect(entry.entityId).toBeTruthy()
  })
  it('follows the admin eligibility switches: with the invoice condition off, a signed and KYC-valid booking is eligible without an invoice', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { commission: { rules: [{ id: 'r1', kind: 'percent', rateBp: 200 }], eligibility: { invoiceReceived: false } } } })
    booking({ ats: { status: 'Signed' }, kycComplete: true })
    await sync()
    expect(row('crm_commissions/C-B-D1')).toMatchObject({ status: 'eligible', eligibility: { missing: [] } })
    booking({ kycComplete: false })
    await sync()
    expect(row('crm_commissions/C-B-D1')).toMatchObject({ status: 'accrued', eligibility: { missing: ['kycValid'] } })
  })
  it('does nothing for a provisional booking or a deal without a partner', async () => {
    booking({ status: 'provisional' })
    await sync()
    expect(commissions()).toEqual([])
    booking({ status: 'confirmed' })
    fake.docs.set('crm_leads/L1', {})
    await sync()
    expect(commissions()).toEqual([])
  })
  it('is idempotent', async () => {
    await sync()
    const first = structuredClone(row('crm_commissions/C-B-D1'))
    await sync(); await sync()
    expect(commissions()).toEqual(['crm_commissions/C-B-D1'])
    expect(row('crm_commissions/C-B-D1')).toEqual(first)
  })
  it('becomes eligible only with agreement signed, valid KYC and the partner invoice; falls back if one goes', async () => {
    await sync()
    booking({ ats: { status: 'Signed' }, kycComplete: true })
    await sync()
    expect(row('crm_commissions/C-B-D1').status).toBe('accrued')
    expect(row('crm_commissions/C-B-D1').eligibility.missing).toEqual(['invoiceReceived'])
    fake.docs.set('crm_commissions/C-B-D1', { ...row('crm_commissions/C-B-D1'), invoiceReceivedOn: '2026-12-01' })
    await sync()
    expect(row('crm_commissions/C-B-D1').status).toBe('eligible')
    booking({ kycComplete: false })
    await sync()
    expect(row('crm_commissions/C-B-D1').status).toBe('accrued')
  })
  it('follows an agreement value change before payout, then writes an adjustment after payout', async () => {
    await sync()
    booking({ agreedValuePaise: 11000000 })
    await sync()
    expect(row('crm_commissions/C-B-D1').accruedPaise).toBe(220000)
    fake.docs.set('crm_commissions/C-B-D1', { ...row('crm_commissions/C-B-D1'), status: 'paid', payoutId: 'P1' })
    booking({ agreedValuePaise: 12000000 })
    await sync()
    expect(row('crm_commissions/C-B-D1').accruedPaise).toBe(220000)
    expect(row('crm_commissions/C-B-D1-A1')).toMatchObject({ kind: 'adjustment', accruedPaise: 20000 })
    await sync()
    expect(commissions()).toHaveLength(2)
  })
  it('receipts-basis rule follows receipts including TDS 26QB, ignoring cancelled ones', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { commission: { rules: [{ id: 'r2', kind: 'percent', rateBp: 1000, basis: 'receipts' }] } } })
    fake.docs.set('crm_receipts/R1', { bookingId: 'B-D1', status: 'active', amountPaise: 1000000, mode: 'NEFT' })
    fake.docs.set('crm_receipts/R2', { bookingId: 'B-D1', status: 'active', amountPaise: 100000, mode: 'TDS (26QB)' })
    fake.docs.set('crm_receipts/R3', { bookingId: 'B-D1', status: 'cancelled', amountPaise: 999, mode: 'NEFT' })
    await sync()
    expect(row('crm_commissions/C-B-D1').accruedPaise).toBe(110000)
  })
  it('cancel before payout reverses the accrual with no clawback; repeat adds nothing', async () => {
    await sync()
    booking({ status: 'cancelled' })
    await sync(); await sync()
    expect(row('crm_commissions/C-B-D1').status).toBe('reversed')
    expect(row('crm_commissions/C-B-D1-CB')).toMatchObject({ kind: 'clawback', accruedPaise: 0, status: 'reversed' })
    expect(commissions()).toHaveLength(2)
  })
  it('cancel after payout creates an open clawback per policy', async () => {
    await sync()
    fake.docs.set('crm_commissions/C-B-D1', { ...row('crm_commissions/C-B-D1'), status: 'paid', payoutId: 'P1' })
    booking({ status: 'cancelled' })
    await sync()
    expect(row('crm_commissions/C-B-D1').status).toBe('paid')
    expect(row('crm_commissions/C-B-D1-CB')).toMatchObject({ kind: 'clawback', accruedPaise: 100000, status: 'eligible', partnerId: 'cp1' })
  })
  it('triggers call the sync for bookings and receipts', async () => {
    await handlers['crm_bookings/{bookingId}']({ params: { bookingId: 'B-D1' }, data: { after: { exists: true } } })
    expect(row('crm_commissions/C-B-D1')).toBeTruthy()
    fake.docs.delete('crm_commissions/C-B-D1')
    await handlers['crm_receipts/{receiptId}']({ params: { receiptId: 'R1' }, data: { after: { data: () => ({ bookingId: 'B-D1' }) } } })
    expect(row('crm_commissions/C-B-D1')).toBeTruthy()
  })
})
