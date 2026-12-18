import { beforeEach, describe, expect, it, vi } from 'vitest'

// Legacy rows from the migrations (m3 deals, m5 visits) must not fire payment creation or lead status changes.
const fake = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown) => Promise<void>>(),
  getFirestore: vi.fn(() => { throw new Error('db touched') }),
}))

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: fake.getFirestore, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (path: string, handler: (event: unknown) => Promise<void>) => { fake.handlers.set(path, handler); return handler } }))

await import('./dealTriggers')
await import('./leadTriggers')

const event = (before: unknown, after: unknown, params: Record<string, string>) => ({
  time: '2026-12-18T10:00:00.000Z', params, data: { before: { data: () => before ?? undefined }, after: { data: () => after ?? undefined } },
})
const deals = (before: unknown, after: unknown) => fake.handlers.get('crm_deals/{dealId}')!(event(before, after, { dealId: 'D-7-unknown' }))
const visits = (before: unknown, after: unknown) => fake.handlers.get('crm_visits/{visitId}')!(event(before, after, { visitId: 'legacy-visit-L1' }))

beforeEach(() => { fake.getFirestore.mockClear(); fake.getFirestore.mockImplementation(() => { throw new Error('db touched') }) })

describe('dealBookingPayments skips legacy deals', () => {
  it('new legacy deal in a booking stage: nothing read or written', async () => {
    await deals(null, { stage: 'Token Paid', value: 9_000_000, legacy: true, needsVerification: true })
    expect(fake.getFirestore).not.toHaveBeenCalled()
  })

  it('legacy deal moved into another booking stage: still skipped', async () => {
    await deals({ stage: 'Negotiation', legacy: true }, { stage: 'Agreement', legacy: true })
    expect(fake.getFirestore).not.toHaveBeenCalled()
  })

  it('deleted deal: skipped', async () => {
    await deals({ stage: 'Token Paid' }, null)
    expect(fake.getFirestore).not.toHaveBeenCalled()
  })

  it('legacy flag must be strictly true: "true" text is a normal deal (control)', async () => {
    await expect(deals(null, { stage: 'Token Paid', legacy: 'true' })).rejects.toThrow('db touched')
  })

  it('non-legacy deal reaches the database (control)', async () => {
    await expect(deals(null, { stage: 'Token Paid', legacy: false })).rejects.toThrow('db touched')
  })
})

describe('visitDoneTrigger skips legacy visits', () => {
  it('new legacy Completed visit: nothing read or written', async () => {
    await visits(null, { leadId: 'L1', status: 'Completed', legacy: true })
    expect(fake.getFirestore).not.toHaveBeenCalled()
  })

  it('legacy visit edited from Scheduled to Completed: skipped', async () => {
    await visits({ leadId: 'L1', status: 'Scheduled', legacy: true }, { leadId: 'L1', status: 'Completed', legacy: true })
    expect(fake.getFirestore).not.toHaveBeenCalled()
  })

  it('visit without a leadId: skipped', async () => {
    await visits(null, { status: 'Completed' })
    expect(fake.getFirestore).not.toHaveBeenCalled()
  })

  it('non-legacy visit reaches the database (control)', async () => {
    await expect(visits(null, { leadId: 'L1', status: 'Completed' })).rejects.toThrow('db touched')
  })
})
