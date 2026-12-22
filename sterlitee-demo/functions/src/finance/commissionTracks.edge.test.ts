// ATS/ATB rates: rules without them must give the figures they always gave; with them the parts add up to whole paise.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../partners/occFirestore.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../partners/occFirestore.testutil')).firestoreMock)
vi.mock('../hr/pdf', () => ({ renderLetter: async () => new Uint8Array([1]) }))

const { accrue, sanitizeCommission } = await import('../crm/commissionLib')
const { syncBookingCommission } = await import('./commissions')
const { commissionPayoutRequest } = await import('./commissionPayouts')
const { TDS_MODE } = await import('../receipts')

type Row = Record<string, any>
const MAIN = 'crm_commissions/C-B1'
const row = (path = MAIN) => fake.docs.get(path) as Row
const sync = () => syncBookingCommission(fake.db, 'B1')
const settings = (rule: Row, extra: Row = {}) => fake.docs.set('shared_documents/crm_settings', { doc: { finance: { tax: { homeState: 'Telangana' } }, commission: { eligibility: { agreementSigned: false, kycValid: false, invoiceReceived: false }, rules: [{ id: 'r', kind: 'percent', ...rule }], ...extra } } })
const booking = (patch: Row = {}) => fake.docs.set('crm_bookings/B1', { status: 'confirmed', dealId: 'D1', projectId: 'regal', bookedOn: '2026-11-01', agreedValuePaise: 100_000_000, ...patch })
const payment = (id: string, track: string | undefined, amount: number, patch: Row = {}) => fake.docs.set(`crm_payments/${id}`, { bookingId: 'B1', ...(track ? { track } : {}), amount, ...patch })
const receipt = (id: string, amountPaise: number, trackSplit?: Row, patch: Row = {}) => fake.docs.set(`crm_receipts/${id}`, { bookingId: 'B1', status: 'active', mode: 'NEFT', amountPaise, ...(trackSplit ? { trackSplit } : {}), ...patch })
const schedule = () => { payment('a', 'ats', 6000); payment('b', 'atb', 4000) }

beforeEach(() => {
  fake.reset()
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('crm_deals/D1', { leadId: 'L1' })
  fake.docs.set('crm_leads/L1', { partner: 'c-aaa' })
  booking()
})

describe('rules without track rates', () => {
  // The single-rate formula as committed before track rates.
  const before = (base: number, rateBp: number) => Math.round((base * rateBp) / 10000)

  it('give the old figure for any value, rate and split', () => {
    for (const rateBp of [0, 1, 175, 9999, 10000]) {
      for (const base of [0, 1, 49, 50, 333_333_333, 98_765_432_101]) {
        const [rule] = sanitizeCommission({ rules: [{ id: 'r', kind: 'percent', rateBp, atsRateBp: null, atbRateBp: undefined }] }).rules
        expect(rule).toEqual({ id: 'r', kind: 'percent', basis: 'agreement', partnerId: '*', projectId: '*', active: true, rateBp })
        expect(accrue({ rule, agreementValuePaise: base, split: { atsPaise: base, atbPaise: 0 } })).toBe(before(base, rateBp))
      }
    }
  })

  it.each([[{ rateBp: 175 }, 1_750_000], [{ kind: 'flat', flatPaise: 777 }, 777], [{ kind: 'slab', slabs: [{ fromCount: 1, rateBp: 150 }] }, 1_500_000], [{ rateBp: 175, basis: 'receipts' }, 17_500]])('accrue as before with a schedule and receipts present: %j', async (rule, expected) => {
    settings(rule)
    schedule()
    receipt('R1', 900_000, { ats: 900_000, atb: 0, none: 0 })
    receipt('R2', 100_000, undefined, { mode: TDS_MODE })
    receipt('R3', 555_555, undefined, { status: 'cancelled' })
    receipt('R4', -555_555, undefined, { reversalOf: 'R3' })
    await sync()
    expect(row().accruedPaise).toBe(expected)
  })

  it('an entry accrued earlier keeps its rate and amount after track rates are added', async () => {
    settings({ rateBp: 200 })
    schedule()
    await sync()
    const first = structuredClone(row())
    settings({ rateBp: 200, atsRateBp: 900, atbRateBp: 900 })
    await sync()
    expect(row()).toEqual(first)
  })
})

describe('track rates', () => {
  it.each([[10001], [-1], [1.5], ['100'], [NaN], ['']])('refuses a rate of %j', rate => {
    for (const key of ['atsRateBp', 'atbRateBp']) expect(() => sanitizeCommission({ rules: [{ id: 'x', kind: 'percent', rateBp: 1, [key]: rate }] })).toThrow(/basis points/)
  })

  it.each([[0, 0, 0, 0], [10000, 10000, 10000, 100_000_000], [0, 300, 0, 1_800_000], [100, 0, 0, 0], [100, 300, undefined, 2_200_000]])('main %i, ATS %j, ATB %j', async (rateBp, atsRateBp, atbRateBp, expected) => {
    settings({ rateBp, atsRateBp, ...(atbRateBp === undefined ? {} : { atbRateBp }) })
    schedule()
    await sync()
    expect(row().accruedPaise).toBe(expected)
  })

  it('equal rates on every track give exactly the single-rate figure, whatever the proportions', async () => {
    for (const [ats, atb, none] of [[1, 1, 1], [1, 2, 0], [3333.33, 6666.67, 0], [0, 1, 0], [7, 11, 13]]) {
      for (const agreedValuePaise of [1, 99, 100_000_001, 98_765_432_101]) {
        fake.docs.delete(MAIN)
        settings({ rateBp: 175, atsRateBp: 175, atbRateBp: 175 })
        booking({ agreedValuePaise })
        payment('a', 'ats', ats)
        payment('b', 'atb', atb)
        payment('c', undefined, none)
        await sync()
        expect(row().accruedPaise).toBe(Math.round((agreedValuePaise * 175) / 10000))
      }
    }
  })

  it('the land and construction parts together leave nothing over', async () => {
    // Main rate 100% shows any paisa that falls between the two parts.
    for (const agreedValuePaise of [1, 3, 101, 100_000_001, 33_333_333_333]) {
      for (const [ats, atb] of [[1, 1], [1, 2], [2, 1], [3333.33, 6666.67], [1, 999_999]]) {
        fake.docs.delete(MAIN)
        settings({ rateBp: 10000, atsRateBp: 0, atbRateBp: 0 })
        booking({ agreedValuePaise })
        payment('a', 'ats', ats)
        payment('b', 'atb', atb)
        await sync()
        expect(row().accruedPaise).toBe(0)
      }
    }
  })

  it('uses the main rate without a schedule and leaves out archived rows', async () => {
    settings({ rateBp: 100, atsRateBp: 300, atbRateBp: 200 })
    payment('x', 'ats', 5000, { archived: true })
    await sync()
    expect(row().accruedPaise).toBe(1_000_000)
  })

  it('counts receipts by track, buyer TDS included and cancelled ones left out', async () => {
    settings({ basis: 'receipts', rateBp: 100, atsRateBp: 300, atbRateBp: 200 })
    receipt('R1', 1_000_000, { ats: 1_000_000, atb: 0, none: 0 })
    receipt('R2', 10_000, { ats: 0, atb: 10_000, none: 0 }, { mode: TDS_MODE })
    receipt('R3', 500_000, { ats: 500_000, atb: 0, none: 0 }, { status: 'cancelled' })
    receipt('R4', -500_000, { ats: 500_000, atb: 0, none: 0 }, { reversalOf: 'R3' })
    await sync()
    expect(row()).toMatchObject({ basePaise: 1_010_000, accruedPaise: 30_000 + 200 })
  })

  it('an advance applied later to land installments earns the land rate', async () => {
    settings({ basis: 'receipts', rateBp: 100, atsRateBp: 300, atbRateBp: 200 })
    payment('a', 'ats', 10_000)
    // What recording an advance and then applyAdvance store.
    receipt('R1', 1_000_000, { ats: 0, atb: 0, none: 0 }, { allocations: [], advancePaise: 1_000_000, advanceLeftPaise: 0 })
    fake.docs.set('crm_receipts/R1/applications/x', { status: 'active', amountPaise: 1_000_000, allocations: [{ rowId: 'a', amountPaise: 1_000_000 }] })
    await sync()
    expect(row().accruedPaise).toBe(30_000)
  })

  it('syncing again changes nothing', async () => {
    settings({ rateBp: 100, atsRateBp: 333, atbRateBp: 77 })
    booking({ agreedValuePaise: 100_000_001 })
    schedule()
    await sync()
    const first = JSON.stringify([...fake.docs])
    for (let run = 0; run < 3; run++) await sync()
    expect(JSON.stringify([...fake.docs])).toBe(first)
  })

  it('after payment a change becomes one adjustment for the exact difference', async () => {
    settings({ rateBp: 100, atsRateBp: 300, atbRateBp: 200 })
    schedule()
    await sync()
    Object.assign(row(), { status: 'paid', payoutId: 'P1' })
    booking({ agreedValuePaise: 100_000_333 })
    await sync()
    await sync()
    const target = Math.round((60_000_200 * 300 + 40_000_133 * 200) / 10000)
    expect(row().accruedPaise).toBe(2_600_000)
    expect(row(`${MAIN}-A1`).accruedPaise).toBe(target - 2_600_000)
    expect(fake.docs.has(`${MAIN}-A2`)).toBe(false)
  })
})

describe('cancellation, clawback and tax', () => {
  it.each([['full', undefined, 2_600_000], ['percent', 3333, 866_580]])('claws back %s of a paid track-rated commission', async (mode, rateBp, expected) => {
    settings({ rateBp: 100, atsRateBp: 300, atbRateBp: 200 }, { clawback: { enabled: true, mode, rateBp } })
    schedule()
    await sync()
    Object.assign(row(), { status: 'paid', payoutId: 'P1' })
    booking({ status: 'cancelled' })
    await sync()
    await sync()
    expect(row(`${MAIN}-CB`)).toMatchObject({ accruedPaise: expected, status: 'eligible' })
    expect(row().accruedPaise).toBe(2_600_000)
  })

  it('reverses an unpaid one without a clawback', async () => {
    settings({ rateBp: 100, atsRateBp: 300, atbRateBp: 200 })
    schedule()
    await sync()
    booking({ status: 'cancelled' })
    await sync()
    expect(row().status).toBe('reversed')
    expect(row(`${MAIN}-CB`)).toMatchObject({ accruedPaise: 0, status: 'reversed' })
  })

  it('TDS and GST come out the same as for a single rate of the same amount', async () => {
    const pay = async (rule: Row) => {
      fake.docs.delete(MAIN)
      for (const path of [...fake.docs.keys()]) if (path.startsWith('crm_commission_payouts/')) fake.docs.delete(path)
      settings(rule)
      await sync()
      const { id, approvalId, ...figures } = await (commissionPayoutRequest as any).run({ data: { partnerId: 'c-aaa' }, auth: { uid: 'a', token: { email: 'acc@x.com', email_verified: true } } })
      return figures
    }
    schedule()
    fake.docs.set('crm_commission_partners/c-aaa', { name: 'Acme', payeeKind: 'company', gstin: '36ABCDE1234F1Z5', state: 'Telangana', gstRateBp: 1800 })
    const byTrack = await pay({ rateBp: 100, atsRateBp: 300, atbRateBp: 200 })
    expect(byTrack).toEqual({ grossPaise: 2_600_000, clawbackAppliedPaise: 0, tdsPaise: 52_000, gstPaise: 468_000, netPaise: 3_016_000 })
    expect(await pay({ rateBp: 260 })).toEqual(byTrack)
  })
})
