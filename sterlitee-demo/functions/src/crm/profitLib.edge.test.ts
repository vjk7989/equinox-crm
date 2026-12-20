import { describe, expect, it } from 'vitest'
import { profitability, type AllocationBasis, type ProjectCost, type VillaInput } from './profitLib'

const V = (o: Partial<VillaInput>): VillaInput => ({ unitId: 'u', projectId: 'P1', entityId: 'E1', villaType: 'A', buaSqft: 1000, saleValuePaise: 1000000, agreementValuePaise: 900000, receiptsPaise: 500000, refundsPaise: 0, directBillsPaise: 0, commissionsPaise: 0, ...o })
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

const villas = [
  V({ unitId: 'a1', projectId: 'P1', buaSqft: 1234, saleValuePaise: 7_77_77_777, villaType: 'A', entityId: 'E1' }),
  V({ unitId: 'a2', projectId: 'P1', buaSqft: 2345, saleValuePaise: 3_33_33_333, villaType: 'B', entityId: 'E2' }),
  V({ unitId: 'a3', projectId: 'P1', buaSqft: 3456, saleValuePaise: 1_11_11_111, villaType: 'A', entityId: 'E2' }),
  V({ unitId: 'b1', projectId: 'P2', buaSqft: 999, saleValuePaise: 1, villaType: 'B', entityId: 'E1' }),
  V({ unitId: 'b2', projectId: 'P2', buaSqft: 1, saleValuePaise: 2, villaType: 'C', entityId: 'E1' }),
]
const costs: ProjectCost[] = [{ projectId: 'P1', sharedBillsPaise: 10_00_001 }, { projectId: 'P1', sharedBillsPaise: 2 }, { projectId: 'P2', sharedBillsPaise: 7 }, { projectId: 'P9', sharedBillsPaise: 13 }]

describe('profitability exact-sum invariants', () => {
  for (const allocation of ['bua', 'equal', 'saleValue', 'none'] as AllocationBasis[]) {
    it(`villas + unallocated = project total exactly (${allocation})`, () => {
      const r = profitability({ villas, projectCosts: costs, revenueBasis: 'agreement', allocation })
      const totalByProject = new Map<string, number>()
      for (const c of costs) totalByProject.set(c.projectId, (totalByProject.get(c.projectId) ?? 0) + c.sharedBillsPaise)
      for (const [p, total] of totalByProject) {
        const villaShare = sum(r.villas.filter(v => v.projectId === p).map(v => v.sharedPaise))
        const un = sum(r.unallocated.filter(u => u.projectId === p).map(u => u.paise))
        expect(villaShare + un).toBe(total)
        const row = r.byProject.find(x => x.key === p)!
        expect(row.sharedPaise + row.unallocatedPaise).toBe(total)
      }
      expect(r.villas.every(v => Number.isInteger(v.sharedPaise) && v.sharedPaise >= 0)).toBe(true)
    })
    it(`rollup totals reconcile (${allocation})`, () => {
      const r = profitability({ villas, projectCosts: costs, revenueBasis: 'receipts', allocation })
      const villaProfit = sum(r.villas.map(v => v.profitPaise))
      const un = sum(r.unallocated.map(u => u.paise))
      expect(sum(r.byProject.map(x => x.profitPaise))).toBe(villaProfit - un)
      expect(sum(r.byVillaType.map(x => x.profitPaise))).toBe(villaProfit)
      expect(sum(r.byEntity.map(x => x.profitPaise))).toBe(villaProfit)
      for (const roll of [r.byProject, r.byVillaType, r.byEntity]) {
        expect(sum(roll.map(x => x.revenuePaise))).toBe(sum(r.villas.map(v => v.revenuePaise)))
        expect(sum(roll.map(x => x.sharedPaise))).toBe(sum(r.villas.map(v => v.sharedPaise)))
      }
      for (const v of r.villas) expect(v.profitPaise).toBe(v.revenuePaise - v.directPaise - v.commissionPaise - v.sharedPaise)
    })
  }
})

describe('profitability allocation edges', () => {
  it('several cost rows for one project are summed before splitting', () => {
    const r = profitability({ villas: [V({ unitId: 'x' }), V({ unitId: 'y' })], projectCosts: [{ projectId: 'P1', sharedBillsPaise: 1 }, { projectId: 'P1', sharedBillsPaise: 2 }], revenueBasis: 'agreement', allocation: 'equal' })
    expect(sum(r.villas.map(v => v.sharedPaise))).toBe(3)
  })
  it('1 paisa across 3 villas: exact, nothing lost', () => {
    const r = profitability({ villas: [V({ unitId: 'x' }), V({ unitId: 'y' }), V({ unitId: 'z' })], projectCosts: [{ projectId: 'P1', sharedBillsPaise: 1 }], revenueBasis: 'agreement', allocation: 'equal' })
    expect(sum(r.villas.map(v => v.sharedPaise))).toBe(1)
    expect(r.unallocated).toEqual([])
  })
  it('a zero-BUA villa among others gets nothing; the rest is exact', () => {
    const r = profitability({ villas: [V({ unitId: 'x', buaSqft: 0 }), V({ unitId: 'y', buaSqft: 1 }), V({ unitId: 'z', buaSqft: 2 })], projectCosts: [{ projectId: 'P1', sharedBillsPaise: 300 }], revenueBasis: 'agreement', allocation: 'bua' })
    expect(r.villas.map(v => v.sharedPaise)).toEqual([0, 100, 200])
  })
  it('all-zero sale values fall back to equal split', () => {
    const r = profitability({ villas: [V({ unitId: 'x', saleValuePaise: 0 }), V({ unitId: 'y', saleValuePaise: 0 })], projectCosts: [{ projectId: 'P1', sharedBillsPaise: 10 }], revenueBasis: 'agreement', allocation: 'saleValue' })
    expect(r.villas.map(v => v.sharedPaise)).toEqual([5, 5])
  })
  it('a villa with a missing (NaN) BUA does not crash the report and keeps the sum exact', () => {
    const r = profitability({ villas: [V({ unitId: 'x', buaSqft: NaN }), V({ unitId: 'y', buaSqft: 1000 })], projectCosts: [{ projectId: 'P1', sharedBillsPaise: 100 }], revenueBasis: 'agreement', allocation: 'bua' })
    expect(sum(r.villas.map(v => v.sharedPaise)) + sum(r.unallocated.map(u => u.paise))).toBe(100)
  })
  it('zero shared cost produces no unallocated row; none with no costs is empty', () => {
    expect(profitability({ villas, projectCosts: [{ projectId: 'P1', sharedBillsPaise: 0 }], revenueBasis: 'agreement', allocation: 'bua' }).unallocated).toEqual([])
    expect(profitability({ villas, projectCosts: [], revenueBasis: 'agreement', allocation: 'none' }).unallocated).toEqual([])
  })
  it('a project with costs but no villas appears in byProject with only unallocated', () => {
    const r = profitability({ villas: [], projectCosts: [{ projectId: 'P9', sharedBillsPaise: 13 }], revenueBasis: 'agreement', allocation: 'bua' })
    expect(r.villas).toEqual([])
    expect(r.byProject).toEqual([{ key: 'P9', revenuePaise: 0, directPaise: 0, commissionPaise: 0, sharedPaise: 0, unallocatedPaise: 13, profitPaise: -13 }])
    expect(r.byVillaType).toEqual([])
    expect(r.byEntity).toEqual([])
  })
  it('empty input', () => {
    expect(profitability({ villas: [], projectCosts: [], revenueBasis: 'agreement', allocation: 'bua' })).toEqual({ villas: [], unallocated: [], byProject: [], byVillaType: [], byEntity: [] })
  })
  it('shared cost of one project never leaks into another', () => {
    const r = profitability({ villas: [V({ unitId: 'x', projectId: 'P1' }), V({ unitId: 'y', projectId: 'P2' })], projectCosts: [{ projectId: 'P1', sharedBillsPaise: 500 }], revenueBasis: 'agreement', allocation: 'equal' })
    expect(r.villas.map(v => v.sharedPaise)).toEqual([500, 0])
  })
})

describe('profitability revenue edges', () => {
  it('refunds above receipts give negative revenue and negative profit', () => {
    const r = profitability({ villas: [V({ unitId: 'x', receiptsPaise: 100, refundsPaise: 300 })], projectCosts: [], revenueBasis: 'receipts', allocation: 'none' })
    expect(r.villas[0]).toMatchObject({ revenuePaise: -200, profitPaise: -200 })
  })
  it('agreement basis ignores receipts and refunds; zero values stay zero', () => {
    const r = profitability({ villas: [V({ unitId: 'x', agreementValuePaise: 0, receiptsPaise: 999, refundsPaise: 1 })], projectCosts: [], revenueBasis: 'agreement', allocation: 'none' })
    expect(r.villas[0]).toMatchObject({ revenuePaise: 0, profitPaise: 0 })
  })
  it('direct bills and commissions subtract exactly', () => {
    const r = profitability({ villas: [V({ unitId: 'x', agreementValuePaise: 1_00_00_000_00, directBillsPaise: 12_345_67, commissionsPaise: 2_00_000_00 })], projectCosts: [], revenueBasis: 'agreement', allocation: 'none' })
    expect(r.villas[0].profitPaise).toBe(1_00_00_000_00 - 12_345_67 - 2_00_000_00)
  })
  it('rollups are sorted by key', () => {
    const r = profitability({ villas: [V({ unitId: '1', villaType: 'Z', entityId: 'E9', projectId: 'P3' }), V({ unitId: '2', villaType: 'A', entityId: 'E1', projectId: 'P1' })], projectCosts: [], revenueBasis: 'agreement', allocation: 'none' })
    expect(r.byVillaType.map(x => x.key)).toEqual(['A', 'Z'])
    expect(r.byEntity.map(x => x.key)).toEqual(['E1', 'E9'])
    expect(r.byProject.map(x => x.key)).toEqual(['P1', 'P3'])
  })
})
