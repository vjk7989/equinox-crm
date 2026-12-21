import { describe, expect, it } from 'vitest'
import type { VillaType } from '../../functions/src/crm/villaTypesLib'
import { allocationNote, buildInputs, computeProfit, hasProfitData, nameOf, rollupsOf, type ProfitInputs, type Row } from './profitClient'

const vt = (id: string, label: string, bua: number): VillaType => ({ id, label, config: '', bua, carpet: 0, specs: [], floorPlans: [], priceBasis: {}, active: true })
const booking = (id: string, unitId: string, over: Partial<Row> = {}): Row => ({ id, unitId, projectId: 'P1', entityId: 'E1', status: 'confirmed', agreedValuePaise: 1000000, ...over })
const base = (over: Partial<ProfitInputs> = {}): ProfitInputs => ({
  bookings: [booking('b1', 'u1'), booking('b2', 'u2'), booking('b3', 'u3', { status: 'cancelled' })],
  units: [{ id: 'u1', villaTypeId: 'A' }, { id: 'u2', villaTypeId: 'B' }, { id: 'u3', villaTypeId: 'A' }],
  receipts: [{ id: 'r1', bookingId: 'b1', status: 'active', amountPaise: 400000 }, { id: 'r2', bookingId: 'b1', status: 'cancelled', amountPaise: 999 }, { id: 'r3', bookingId: 'b1', status: 'active', reversalOf: 'r1', amountPaise: 1 }],
  refunds: [{ id: 'f1', bookingId: 'b1', status: 'paid', amountPaise: 50000 }, { id: 'f2', bookingId: 'b1', status: 'requested', amountPaise: 7 }],
  bills: [
    { id: 'x1', projectId: 'P1', taxablePaise: 90000, status: 'open' },
    { id: 'x2', projectId: 'P1', unitId: 'u1', taxablePaise: 30000, status: 'open' },
    { id: 'x3', projectId: 'P1', taxablePaise: 5000, status: 'cancelled' },
  ],
  commissions: [{ id: 'c1', bookingId: 'b1', kind: 'accrual', accruedPaise: 20000, status: 'eligible' }, { id: 'c2', bookingId: 'b1', kind: 'clawback', accruedPaise: 999, status: 'eligible' }],
  villaTypes: [vt('A', 'Type A', 3000), vt('B', 'Type B', 1000)],
  ...over,
})
const agreement = { revenueBasis: 'agreement', costAlloc: 'bua' } as const

describe('buildInputs', () => {
  it('makes one villa per confirmed booking with its own costs', () => {
    const { villas, projectCosts } = buildInputs(base())
    expect(villas.map(v => v.unitId)).toEqual(['u1', 'u2'])
    expect(villas[0]).toMatchObject({ villaType: 'Type A', buaSqft: 3000, receiptsPaise: 400000, refundsPaise: 50000, directBillsPaise: 30000, commissionsPaise: 20000 })
    expect(projectCosts).toEqual([{ projectId: 'P1', sharedBillsPaise: 90000 }])
  })
})

describe('computeProfit', () => {
  it('splits shared bills by area and adds up exactly', () => {
    const { result } = computeProfit(base(), agreement)
    expect(result.villas.map(v => v.sharedPaise)).toEqual([67500, 22500])
    const project = result.byProject[0]
    expect(project.sharedPaise + project.unallocatedPaise).toBe(90000)
    expect(project.profitPaise).toBe(2000000 - 30000 - 20000 - 90000)
  })
  it('keeps shared costs at project level when allocation is none', () => {
    const { result } = computeProfit(base(), { revenueBasis: 'agreement', costAlloc: 'none' })
    expect(result.villas.every(v => v.sharedPaise === 0)).toBe(true)
    expect(result.byProject[0].unallocatedPaise).toBe(90000)
  })
  it('uses receipts less refunds when asked', () => {
    const { result } = computeProfit(base(), { revenueBasis: 'receipts', costAlloc: 'equal' })
    expect(result.villas[0].revenuePaise).toBe(350000)
  })
  it('rolls up by villa type and entity', () => {
    const { result } = computeProfit(base(), agreement)
    expect(rollupsOf(result, 'villaType').map(r => r.key)).toEqual(['Type A', 'Type B'])
    expect(rollupsOf(result, 'entity')).toHaveLength(1)
  })
})

describe('empty and notes', () => {
  it('reports no data with nothing booked or billed', () => {
    const { result } = computeProfit(base({ bookings: [], bills: [], units: [], receipts: [], refunds: [], commissions: [] }), agreement)
    expect(hasProfitData(result)).toBe(false)
  })
  it('explains the basis, including the equal fall back', () => {
    const villa = (bua: number) => ({ unitId: 'u', projectId: 'P1', entityId: 'E', villaType: 't', buaSqft: bua, saleValuePaise: 0, agreementValuePaise: 0, receiptsPaise: 0, refundsPaise: 0, directBillsPaise: 0, commissionsPaise: 0 })
    expect(allocationNote('bua', [villa(100)], 500)).toMatch(/Built-up area/)
    expect(allocationNote('bua', [villa(0)], 500)).toMatch(/split equally/)
    expect(allocationNote('none', [villa(1)], 500)).toMatch(/project level/)
    expect(allocationNote('bua', [], 500)).toMatch(/unallocated/)
    expect(allocationNote('bua', [villa(1)], 0)).toMatch(/No shared/)
  })
  it('names ids, falling back to the id', () => {
    expect(nameOf('p', [{ id: 'p', label: 'Regal Park' }])).toBe('Regal Park')
    expect(nameOf('zz', [])).toBe('zz')
  })
})
