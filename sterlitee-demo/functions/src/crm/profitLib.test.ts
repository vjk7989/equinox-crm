import { describe, expect, it } from 'vitest'
import { profitability, type VillaInput } from './profitLib'

const V = (o: Partial<VillaInput>): VillaInput => ({ unitId: 'u', projectId: 'P1', entityId: 'E1', villaType: 'A', buaSqft: 1000, saleValuePaise: 1000000, agreementValuePaise: 900000, receiptsPaise: 500000, refundsPaise: 50000, directBillsPaise: 100000, commissionsPaise: 20000, ...o })
const villas = [V({ unitId: 'u1', buaSqft: 1000 }), V({ unitId: 'u2', buaSqft: 2000, villaType: 'B', saleValuePaise: 3000000 }), V({ unitId: 'u3', buaSqft: 3000, entityId: 'E2' })]

describe('profitability', () => {
  it('revenue basis agreement vs receipts minus refunds', () => {
    const a = profitability({ villas: [V({ unitId: 'u1' })], projectCosts: [], revenueBasis: 'agreement', allocation: 'none' })
    expect(a.villas[0]).toMatchObject({ revenuePaise: 900000, profitPaise: 900000 - 100000 - 20000 })
    const r = profitability({ villas: [V({ unitId: 'u1' })], projectCosts: [], revenueBasis: 'receipts', allocation: 'none' })
    expect(r.villas[0].revenuePaise).toBe(450000)
  })
  it('allocates shared costs by BUA exactly', () => {
    const r = profitability({ villas, projectCosts: [{ projectId: 'P1', sharedBillsPaise: 1000001 }], revenueBasis: 'agreement', allocation: 'bua' })
    const sh = r.villas.map(v => v.sharedPaise)
    expect(sh.reduce((a, b) => a + b, 0)).toBe(1000001)
    expect(sh[0]).toBeLessThan(sh[1]); expect(sh[1]).toBeLessThan(sh[2])
    expect(r.unallocated).toEqual([])
  })
  it('equal and sale value bases', () => {
    const eq = profitability({ villas, projectCosts: [{ projectId: 'P1', sharedBillsPaise: 100 }], revenueBasis: 'agreement', allocation: 'equal' })
    expect(eq.villas.map(v => v.sharedPaise).sort()).toEqual([33, 33, 34])
    const sv = profitability({ villas, projectCosts: [{ projectId: 'P1', sharedBillsPaise: 5000 }], revenueBasis: 'agreement', allocation: 'saleValue' })
    expect(sv.villas.map(v => v.sharedPaise)).toEqual([1000, 3000, 1000])
  })
  it('none keeps shared at project level; villas + unallocated = project total', () => {
    const r = profitability({ villas, projectCosts: [{ projectId: 'P1', sharedBillsPaise: 777 }], revenueBasis: 'agreement', allocation: 'none' })
    expect(r.villas.every(v => v.sharedPaise === 0)).toBe(true)
    expect(r.unallocated).toEqual([{ projectId: 'P1', paise: 777 }])
    expect(r.byProject[0].unallocatedPaise).toBe(777)
  })
  it('project with costs but no villas is fully unallocated; zero weights fall back to equal', () => {
    const r = profitability({ villas: [V({ unitId: 'z1', projectId: 'P2', buaSqft: 0 }), V({ unitId: 'z2', projectId: 'P2', buaSqft: 0 })], projectCosts: [{ projectId: 'P2', sharedBillsPaise: 11 }, { projectId: 'P3', sharedBillsPaise: 5 }], revenueBasis: 'agreement', allocation: 'bua' })
    expect(r.villas.map(v => v.sharedPaise)).toEqual([6, 5])
    expect(r.unallocated).toEqual([{ projectId: 'P3', paise: 5 }])
  })
  it('rollups reconcile with villa totals', () => {
    const r = profitability({ villas, projectCosts: [{ projectId: 'P1', sharedBillsPaise: 600000 }], revenueBasis: 'agreement', allocation: 'bua' })
    const total = r.villas.reduce((a, v) => a + v.profitPaise, 0)
    for (const roll of [r.byProject, r.byVillaType, r.byEntity]) expect(roll.reduce((a, x) => a + x.profitPaise, 0)).toBe(total)
    expect(r.byVillaType.map(x => x.key)).toEqual(['A', 'B'])
    expect(r.byEntity.map(x => x.key)).toEqual(['E1', 'E2'])
  })
  it('project rollup profit includes unallocated', () => {
    const r = profitability({ villas: [V({ unitId: 'u1' })], projectCosts: [{ projectId: 'P1', sharedBillsPaise: 1000 }], revenueBasis: 'agreement', allocation: 'none' })
    expect(r.byProject[0].profitPaise).toBe(r.villas[0].profitPaise - 1000)
  })
})
