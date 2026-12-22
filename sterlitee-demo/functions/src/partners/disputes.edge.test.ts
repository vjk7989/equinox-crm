// A disputed commission must not be paid by any path, and lifting the dispute must leave the row as it was.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './occFirestore.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./occFirestore.testutil')).firestoreMock)
vi.mock('../hr/pdf', () => ({ renderLetter: async () => new Uint8Array([1]) }))

const { commissionDispute } = await import('./disputes')
const { commissionPayoutCancel, commissionPayoutRecord, commissionPayoutRequest } = await import('../finance/commissionPayouts')
const { syncBookingCommission } = await import('../finance/commissions')
const { crmApprovalDecide } = await import('../crmApprovals')

type Row = Record<string, any>
const MAIN = 'crm_commissions/C-B1'
const RULE = { id: 'r', kind: 'percent', basis: 'agreement', rateBp: 200, partnerId: '*', projectId: '*', active: true }
const call = (fn: unknown, data: unknown, email = 'acc@x.com') => (fn as { run: (value: object) => Promise<any> }).run({ data, auth: { uid: email, token: { email, email_verified: true } } })
const row = (path = MAIN) => fake.docs.get(path) as Row
const entry = (id: string, patch: Row = {}) => fake.docs.set(`crm_commissions/${id}`, { bookingId: id.split('-')[1], partnerId: 'c-aaa', entityId: 'E1', projectId: 'regal', kind: 'accrual', accruedPaise: 1_000_000, basePaise: 50_000_000, ruleSnapshot: RULE, status: 'eligible', eligibility: { missing: [] }, payoutId: '', fy: '2026-27', accruedOn: '2026-11-01', archived: false, ...patch })
const booking = (patch: Row = {}) => fake.docs.set('crm_bookings/B1', { status: 'confirmed', projectId: 'regal', agreedValuePaise: 50_000_000, ...patch })
const dispute = (disputed = true, patch: Row = {}) => call(commissionDispute, { bookingId: 'B1', disputed, reason: 'Two partners claim it', ...patch })
const request = (patch: Row = {}) => call(commissionPayoutRequest, { partnerId: 'c-aaa', ...patch })
const record = (payoutId: string) => call(commissionPayoutRecord, { payoutId, paidOn: '2026-04-02', mode: 'NEFT' })
const approved = async () => {
  const payout = await request()
  for (let step = 0; step < 5 && row(`crm_commission_payouts/${payout.id}`).status !== 'approved'; step++) await call(crmApprovalDecide, { id: payout.approvalId, decision: 'approve' }, 'boss@x.com')
  return payout
}
const undisputed = (value: Row) => Object.fromEntries(Object.entries(value).filter(([key]) => !key.startsWith('dispute')))
const payouts = () => [...fake.docs.keys()].filter(path => path.startsWith('crm_commission_payouts/'))

beforeEach(() => {
  fake.reset()
  // Every eligibility condition off, so a sync leaves entries payable.
  fake.docs.set('shared_documents/crm_settings', { doc: { commission: { rules: [RULE], eligibility: { agreementSigned: false, kycValid: false, invoiceReceived: false } }, finance: { tax: { homeState: 'Telangana' } } } })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/boss@x.com', { role: 'admin' })
  entry('C-B1')
})

describe('keeping a disputed row out of a payout', () => {
  it('leaves it out while the other bookings are paid, even when it is asked for by id', async () => {
    entry('C-B2', { accruedPaise: 300_000 })
    await dispute()
    await expect(request({ entryIds: ['C-B1'] })).rejects.toMatchObject({ code: 'failed-precondition' })
    const payout = await request({ entryIds: ['C-B1', 'C-B2'] })
    expect(payout.grossPaise).toBe(300_000)
    expect(row(`crm_commission_payouts/${payout.id}`).entryIds).toEqual(['C-B2'])
    expect(row()).toMatchObject({ status: 'eligible', payoutId: '' })
  })

  it('refuses the payout when the dispute lands during the request', async () => {
    fake.hooks.beforeCommit = () => Object.assign(row(), { disputed: true })
    await expect(request()).rejects.toMatchObject({ code: 'aborted' })
    expect(payouts()).toHaveLength(0)
    expect(row()).toMatchObject({ status: 'eligible', payoutId: '' })
  })

  it('reports the payout when the payout wins the race', async () => {
    fake.hooks.beforeCommit = () => Object.assign(row(), { status: 'in-payout', payoutId: 'P1' })
    await expect(dispute()).resolves.toMatchObject({ disputed: true, payoutIds: ['P1'] })
    expect(row()).toMatchObject({ status: 'in-payout', payoutId: 'P1', disputed: true })
  })

  it('freezes the adjustments of the booking too, not its clawback or another booking', async () => {
    entry('C-B1-A1', { kind: 'adjustment' })
    entry('C-B1-CB', { kind: 'clawback' })
    entry('C-B2')
    await expect(dispute()).resolves.toMatchObject({ rows: 2 })
    expect(row('crm_commissions/C-B1-A1').disputed).toBe(true)
    expect(row('crm_commissions/C-B1-CB').disputed).toBeUndefined()
    expect(row('crm_commissions/C-B2').disputed).toBeUndefined()
  })
})

describe('a payout already approved', () => {
  it('cannot be recorded while disputed, and uses up no payout number', async () => {
    const payout = await approved()
    await dispute()
    const before = JSON.stringify([...fake.docs])
    await expect(record(payout.id)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(JSON.stringify([...fake.docs])).toBe(before)
    await dispute(false)
    await expect(record(payout.id)).resolves.toMatchObject({ id: payout.id })
    expect(row()).toMatchObject({ status: 'paid', paidOn: '2026-04-02', accruedPaise: 1_000_000 })
  })

  it('is refused when the dispute lands while it is being recorded', async () => {
    const payout = await approved()
    fake.hooks.beforeCommit = () => Object.assign(row(), { disputed: true })
    await expect(record(payout.id)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row().status).toBe('in-payout')
    expect(row(`crm_commission_payouts/${payout.id}`).status).toBe('approved')
  })

  it('is refused when only one of its rows is disputed', async () => {
    entry('C-B2')
    const payout = await approved()
    await dispute()
    await expect(record(payout.id)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_commissions/C-B2').status).toBe('in-payout')
  })

  it('can be cancelled; the row comes back still frozen', async () => {
    booking()
    const payout = await approved()
    await dispute()
    await call(commissionPayoutCancel, { payoutId: payout.id })
    expect(row()).toMatchObject({ status: 'eligible', payoutId: '', disputed: true, accruedPaise: 1_000_000 })
    await expect(request()).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

describe('lifting and repeating', () => {
  it.each([['accrued', ''], ['eligible', ''], ['in-payout', 'P1'], ['paid', 'P1'], ['reversed', '']])('gives a(n) %s row back exactly as it was', async (status, payoutId) => {
    entry('C-B1', { status, payoutId, invoiceReceivedOn: '2026-11-05' })
    const before = structuredClone(row())
    await dispute()
    expect(undisputed(row())).toEqual(before)
    await dispute()
    await dispute(false)
    await dispute(false)
    expect(undisputed(row())).toEqual(before)
    expect(row().disputed).toBe(false)
    expect(row().disputeHistory.map((item: Row) => item.disputed)).toEqual([true, true, false, false])
    expect(row().disputeHistory[0]).toMatchObject({ reason: 'Two partners claim it', by: 'acc@x.com', at: expect.any(String) })
  })

  it('lifting a dispute that never was leaves the row payable', async () => {
    await dispute(false)
    await expect(request()).resolves.toMatchObject({ grossPaise: 1_000_000 })
  })

  it('a dispute and a lift at the same moment both reach the history', async () => {
    await Promise.all([dispute(), dispute(false)])
    expect(row().disputeHistory).toHaveLength(2)
    expect(row().disputed).toBe(row().disputeHistory[1].disputed)
  })

  it.each(['', '  ', undefined, 'x'.repeat(301)])('needs a reason, not %j, for both', async reason => {
    for (const disputed of [true, false]) await expect(dispute(disputed, { reason })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(row().disputed).toBeUndefined()
  })

  it.each([undefined, null, 'false', 0])('disputed: %j freezes, never lifts', async disputed => {
    await dispute()
    await call(commissionDispute, { bookingId: 'B1', reason: 'r', disputed })
    expect(row().disputed).toBe(true)
  })

  it('refuses a booking without commission, or with only a clawback', async () => {
    await expect(dispute(true, { bookingId: 'B9' })).rejects.toMatchObject({ code: 'not-found' })
    entry('C-B8-CB', { kind: 'clawback' })
    await expect(dispute(true, { bookingId: 'B8' })).rejects.toMatchObject({ code: 'not-found' })
    await expect(dispute(true, { bookingId: '' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('a disputed booking that changes', () => {
  it('keeps the rate agreed at accrual when the admin changes the rule', async () => {
    booking()
    await dispute()
    row('shared_documents/crm_settings').doc.commission.rules = [{ ...RULE, rateBp: 900, atsRateBp: 1000 }]
    await syncBookingCommission(fake.db, 'B1')
    expect(row()).toMatchObject({ accruedPaise: 1_000_000, ruleSnapshot: RULE, disputed: true })
  })

  it('an adjustment made after payment is frozen, and released with the rest', async () => {
    booking({ agreedValuePaise: 60_000_000 })
    entry('C-B1', { status: 'paid', payoutId: 'P1' })
    await dispute()
    await syncBookingCommission(fake.db, 'B1')
    expect(row('crm_commissions/C-B1-A1')).toMatchObject({ accruedPaise: 200_000, disputed: true })
    await expect(request()).rejects.toMatchObject({ code: 'failed-precondition' })
    await dispute(false)
    await expect(request()).resolves.toMatchObject({ grossPaise: 200_000 })
  })

  it('a cancelled booking still reverses its unpaid row', async () => {
    booking({ status: 'cancelled' })
    await dispute()
    await syncBookingCommission(fake.db, 'B1')
    expect(row()).toMatchObject({ status: 'reversed', disputed: true })
    expect(row('crm_commissions/C-B1-CB')).toMatchObject({ accruedPaise: 0, status: 'reversed' })
  })
})
