import { describe, expect, it } from 'vitest'
import { DEALS_STORE, UNITS_STORE } from './records'

const unit = (extra: Record<string, unknown> = {}) => ({ id: 'u1', unitNo: 'V-1', project: 'Sterlitee Regal Park', status: 'Available', ...extra })
const deal = (extra: Record<string, unknown> = {}) => ({ id: 'd1', customer: 'Asha', stage: 'Enquiry', created: '2026-12-01', ...extra })
const readUnit = (extra: Record<string, unknown>) => UNITS_STORE.fromRemote({ added: [unit(extra)] }).added[0] as Record<string, unknown>
const readDeal = (extra: Record<string, unknown>) => DEALS_STORE.fromRemote({ added: [deal(extra)] }).added[0] as Record<string, unknown>

describe('phase 3 unit fields', () => {
  it('keeps the client-written fields', () => {
    const row = readUnit({ villaTypeId: 'c-typea', agreementStatus: 'Signed', registrationStatus: 'c-reg1', constructionStatus: 'In progress', baseRateOverride: { basis: 'sqft', value: 5200, junk: 1 }, constructionRateOverride: { basis: 'fixed', value: 100 }, premiumIds: ['c-park', 7, ''], chargeIds: ['c-club'], pricingReason: 'Corner' })
    expect(row).toMatchObject({ villaTypeId: 'c-typea', agreementStatus: 'Signed', registrationStatus: 'c-reg1', constructionStatus: 'In progress', baseRateOverride: { basis: 'sqft', value: 5200 }, constructionRateOverride: { basis: 'fixed', value: 100 }, premiumIds: ['c-park'], chargeIds: ['c-club'], pricingReason: 'Corner' })
    expect(row.baseRateOverride).not.toHaveProperty('junk')
  })
  it('keeps the server-written fields on read', () => {
    const row = readUnit({ block: { by: 'a@x.in', byName: 'Asha', at: 1, until: 2, extensions: 1, leadId: 'L1', x: 1 }, restriction: { typeId: 'Lien', reason: 'Bank', by: 'a@x.in', at: 3 }, ownerParty: 'Developer', ownerSharePct: 60 })
    expect(row.block).toEqual({ by: 'a@x.in', byName: 'Asha', at: 1, until: 2, extensions: 1, leadId: 'L1' })
    expect(row.restriction).toEqual({ typeId: 'Lien', reason: 'Bank', by: 'a@x.in', at: 3 })
    expect(row).toMatchObject({ ownerParty: 'Developer', ownerSharePct: 60 })
  })
  it('a unit without them has none, and bad shapes are dropped', () => {
    const row = readUnit({ block: 'x', premiumIds: 'x', baseRateOverride: [1] })
    for (const key of ['block', 'restriction', 'villaTypeId', 'premiumIds', 'ownerParty']) expect(row).not.toHaveProperty(key)
    expect(row).not.toHaveProperty('baseRateOverride')
  })
})

describe('phase 3 deal fields', () => {
  it('keeps the requested and approved discount', () => {
    expect(readDeal({ discountRequested: 50000, approvedDiscount: 40000, discountApprovedBy: 'b@x.in', discountApprovalId: 'ap1' })).toMatchObject({ discountRequested: 50000, approvedDiscount: 40000, discountApprovedBy: 'b@x.in', discountApprovalId: 'ap1' })
  })
  it('a deal without them has none', () => {
    expect(readDeal({})).not.toHaveProperty('approvedDiscount')
  })
})

describe('epoch-ms timestamps', () => {
  it('block and restriction times read back unchanged', () => {
    const until = Date.now() + 3_600_000
    const at = Date.now()
    const row = readUnit({ block: { by: 'a@x.in', byName: 'Asha', at, until, extensions: 0 }, restriction: { typeId: 'Lien', reason: '', by: 'a@x.in', at } })
    expect(row.block).toMatchObject({ at, until })
    expect(row.restriction).toMatchObject({ at })
  })
})

describe('clearing optional fields and numeric strings', () => {
  const doc = () => UNITS_STORE.fromRemote({ added: [unit({ dimension: '30x40', baseRateOverride: { basis: 'sqft', value: 5000 }, plc: 'East' })] })
  const row = (value: ReturnType<typeof doc>) => UNITS_STORE.merge(value)[0] as unknown as Record<string, unknown>
  it('clearing an override removes it', () => {
    const after = UNITS_STORE.patch(doc(), 'u1', { baseRateOverride: null })
    expect(row(after)).not.toHaveProperty('baseRateOverride')
    expect(row(after).dimension).toBe('30x40')
  })
  it('clearing dimension (undefined) removes it; a required field is never cleared', () => {
    const after = UNITS_STORE.patch(doc(), 'u1', { dimension: undefined, unitNo: null })
    expect(row(after)).not.toHaveProperty('dimension')
    expect(row(after).unitNo).toBe('V-1')
  })
  it('a clear on a record held as a patch keeps its marker', () => {
    const patched = UNITS_STORE.patch(UNITS_STORE.empty, 'seed1', { plc: null })
    expect(patched.updated.seed1).toEqual({ plc: null })
  })
  it('a numeric string plotArea reads as a number; junk is dropped', () => {
    expect(readUnit({ plotArea: '2400.5' }).plotArea).toBe(2400.5)
    expect(readUnit({ plotArea: ' 1200 ' }).plotArea).toBe(1200)
    expect(readUnit({ plotArea: 'abc' }).plotArea).toBe(0)
    expect(readUnit({ plotArea: '' }).plotArea).toBe(0)
  })
})
